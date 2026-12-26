import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { loadAndTransformDataset, type ClientType, type OrderStatus, type VegType } from "@twiggy/database";
import { AppError, ERROR_CODES, type Address, type Scope } from "@twiggy/shared";
import { createApp } from "./app.js";
import type {
  AccessTokenRecord,
  AuditLogInput,
  AuthRepository,
  CreateUserWithProfileInput,
  ProfileRecord,
  UpdateProfileInput,
  UserWithProfile,
} from "./auth/repository.js";
import {
  assertDishEligibleForProfile,
  buildCartViewFromItems,
  buildEmptyCartView,
  type CartView,
  type OrderConfirmationView,
  type OrderRepository,
  type OrderView,
} from "./commerce/order.repository.js";
import {
  calculateDeliveryEtaMinutes,
  calculateTravelEstimate,
} from "./commerce/eta.js";
import {
  computeOrderPayloadHash,
  computeOrderPricing,
  generateConfirmationId,
  generateOrderNumber,
} from "./commerce/pricing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = path.resolve(__dirname, "../../../data/twiggy_genie_v1");
const MIGRATIONS = [
  path.resolve(__dirname, "../../../packages/database/prisma/migrations/20261224000000_init/migration.sql"),
  path.resolve(__dirname, "../../../packages/database/prisma/migrations/20261224010000_add_eggetarian_diet/migration.sql"),
  path.resolve(__dirname, "../../../packages/database/prisma/migrations/20261224020000_add_accepted_order_status/migration.sql"),
];
const TEST_SECRET = "confirmation-security-test-secret-32chars!";

class PgAuthRepo implements AuthRepository {
  constructor(private readonly db: PGlite) { }
  private map(r: Record<string, unknown>): UserWithProfile {
    return {
      user: { id: String(r.id), email: String(r.email), passwordHash: String(r.password_hash), fullName: String(r.full_name), isActive: Boolean(r.is_active), createdAt: new Date(String(r.created_at)), updatedAt: new Date(String(r.updated_at)) },
      profile: { id: String(r.p_id), userId: String(r.id), diet: String(r.diet) as ProfileRecord["diet"], allergens: (r.allergens as string[]) ?? [], city: String(r.city), defaultAddress: r.default_address as Address, defaultBudgetMinor: Number(r.default_budget_minor), currency: String(r.currency), createdAt: new Date(String(r.p_created_at)), updatedAt: new Date(String(r.p_updated_at)) },
    };
  }
  async findUserByEmail(email: string) {
    const res = await this.db.query<Record<string, unknown>>(`SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address", p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at FROM "users" u JOIN "user_profiles" p ON p."user_id"=u."id" WHERE u."email"=$1`, [email]);
    return res.rows[0] ? this.map(res.rows[0]) : null;
  }
  async findUserById(userId: string) {
    const res = await this.db.query<Record<string, unknown>>(`SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address", p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at FROM "users" u JOIN "user_profiles" p ON p."user_id"=u."id" WHERE u."id"=$1`, [userId]);
    return res.rows[0] ? this.map(res.rows[0]) : null;
  }
  async createUserWithProfile(input: CreateUserWithProfileInput) {
    const id = crypto.randomUUID();
    await this.db.query(`INSERT INTO "users" ("id","email","password_hash","full_name","is_active","updated_at") VALUES ($1,$2,$3,$4,true,NOW())`, [id, input.email, input.passwordHash, input.fullName]);
    await this.db.query(`INSERT INTO "user_profiles" ("id","user_id","diet","allergens","city","default_address","default_budget_minor","currency","updated_at") VALUES ($1,$2,$3::"UserDiet",$4::text[],$5,$6::jsonb,$7,$8,NOW())`, [crypto.randomUUID(), id, input.diet, input.allergens, input.city, JSON.stringify(input.defaultAddress), input.defaultBudgetMinor, input.currency]);
    return (await this.findUserById(id))!;
  }
  async updateProfile(input: UpdateProfileInput) {
    if (input.diet !== undefined) await this.db.query(`UPDATE "user_profiles" SET "diet"=$1::"UserDiet", "updated_at"=NOW() WHERE "user_id"=$2`, [input.diet, input.userId]);
    if (input.allergens !== undefined) await this.db.query(`UPDATE "user_profiles" SET "allergens"=$1::text[], "updated_at"=NOW() WHERE "user_id"=$2`, [input.allergens, input.userId]);
    await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "user_id"=$1 AND "status"='ACTIVE'`, [input.userId]);
    return (await this.findUserById(input.userId))!;
  }
  async storeAccessToken(input: { userId: string; name: string; tokenPrefix: string; tokenHash: string; scopes: readonly Scope[]; expiresAt: Date }) {
    const id = crypto.randomUUID();
    await this.db.query(`INSERT INTO "access_tokens" ("id","user_id","name","token_prefix","token_hash","scopes","expires_at") VALUES ($1,$2,$3,$4,$5,$6::text[],$7)`, [id, input.userId, input.name, input.tokenPrefix, input.tokenHash, [...input.scopes], input.expiresAt.toISOString()]);
    return { id, userId: input.userId, tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix, scopes: [...input.scopes], expiresAt: input.expiresAt, revokedAt: null } as AccessTokenRecord;
  }
  async findAccessTokenByHash(h: string) {
    const r = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "access_tokens" WHERE "token_hash"=$1`, [h])).rows[0];
    return r ? { id: String(r.id), userId: String(r.user_id), tokenHash: String(r.token_hash), tokenPrefix: String(r.token_prefix), scopes: (r.scopes as string[]) ?? [], expiresAt: new Date(String(r.expires_at)), revokedAt: r.revoked_at ? new Date(String(r.revoked_at)) : null } : null;
  }
  async revokeAccessTokenByHash() { return false; }
  async revokeAllUserTokens() { return 0; }
  async touchAccessToken() { }
  async writeAuditLog(entry: AuditLogInput) {
    await this.db.query(
      `INSERT INTO "audit_logs" ("id","correlation_id","user_id","client_type","action","resource_type","resource_id","outcome","error_code","metadata")
       VALUES ($1,$2,$3,$4::"ClientType",$5,$6,$7,$8,$9,$10::jsonb)`,
      [crypto.randomUUID(), entry.correlationId, entry.userId ?? null, entry.clientType, entry.action, entry.resourceType ?? null, entry.resourceId ?? null, entry.outcome, entry.errorCode ?? null, entry.metadata ? JSON.stringify(entry.metadata) : null],
    );
  }
}

class PgOrderRepo implements OrderRepository {
  private mutex: Promise<void> = Promise.resolve();
  constructor(private readonly db: PGlite) { }
  private async tx<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.mutex;
    this.mutex = new Promise<void>((res) => { release = res; });
    await prev;
    try { await this.db.exec("BEGIN"); const out = await fn(); await this.db.exec("COMMIT"); return out; }
    catch (err) { await this.db.exec("ROLLBACK"); throw err; }
    finally { release(); }
  }
  private async loadCart(userId: string): Promise<CartView> {
    const c = (await this.db.query<Record<string, unknown>>(`SELECT c.*, r."id" AS r_id, r."name" AS r_name, r."city" AS r_city, r."cuisine" AS r_cuisine, r."is_open" AS r_is_open FROM "carts" c LEFT JOIN "restaurants" r ON c."restaurant_id"=r."id" WHERE c."user_id"=$1`, [userId])).rows[0];
    if (!c) return buildEmptyCartView();
    const items = (await this.db.query<Record<string, unknown>>(`SELECT ci."id", ci."dish_id", ci."quantity", ci."notes", d."name", d."veg_type", d."jain_friendly", d."allergens", d."price_minor", d."is_available" FROM "cart_items" ci JOIN "dishes" d ON d."id"=ci."dish_id" WHERE ci."cart_id"=$1 ORDER BY ci."dish_id" ASC`, [c.id])).rows;
    return buildCartViewFromItems({
      id: String(c.id), version: Number(c.version),
      restaurant: c.r_id ? { id: String(c.r_id), name: String(c.r_name), city: String(c.r_city), cuisine: String(c.r_cuisine), isOpen: Boolean(c.r_is_open) } : null,
      items: items.map((i) => ({ id: String(i.id), dishId: String(i.dish_id), name: String(i.name), vegType: String(i.veg_type) as VegType, jainFriendly: Boolean(i.jain_friendly), allergens: (i.allergens as string[]) ?? [], unitPriceMinor: Number(i.price_minor), quantity: Number(i.quantity), notes: i.notes != null ? String(i.notes) : null, isAvailable: Boolean(i.is_available) })),
    });
  }
  async getCart(userId: string) { return this.loadCart(userId); }
  async addCartItem(params: { userId: string; profile: ProfileRecord; dishId: string; quantity: number; notes?: string; replaceCart: boolean }) {
    return this.tx(async () => {
      const d = (await this.db.query<Record<string, unknown>>(`SELECT d.*, r."city" AS r_city, r."is_open" AS r_is_open FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id"=r."id" WHERE d."id"=$1`, [params.dishId])).rows[0];
      if (!d) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Dish not found.");
      assertDishEligibleForProfile({ id: String(d.id), restaurantId: String(d.restaurant_id), name: String(d.name), vegType: String(d.veg_type) as VegType, jainFriendly: Boolean(d.jain_friendly), allergens: (d.allergens as string[]) ?? [], priceMinor: Number(d.price_minor), isAvailable: Boolean(d.is_available), restaurantCity: String(d.r_city), restaurantIsOpen: Boolean(d.r_is_open) }, params.profile);
      let cart = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id"=$1`, [params.userId])).rows[0];
      if (!cart) {
        const cid = crypto.randomUUID();
        await this.db.query(`INSERT INTO "carts" ("id","user_id","restaurant_id","version","updated_at") VALUES ($1,$2,$3,1,NOW())`, [cid, params.userId, d.restaurant_id]);
        cart = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "id"=$1`, [cid])).rows[0]!;
      }
      if (params.replaceCart) await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
      await this.db.query(`INSERT INTO "cart_items" ("id","cart_id","dish_id","quantity","notes","updated_at") VALUES ($1,$2,$3,$4,$5,NOW()) ON CONFLICT ("cart_id","dish_id") DO UPDATE SET "quantity"="cart_items"."quantity"+EXCLUDED."quantity", "updated_at"=NOW()`, [crypto.randomUUID(), cart.id, d.id, params.quantity, params.notes ?? null]);
      await this.db.query(`UPDATE "carts" SET "restaurant_id"=$1, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$2`, [d.restaurant_id, cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCart(params.userId);
    });
  }
  async updateCartItem(params: { userId: string; profile: ProfileRecord; itemIdOrDishId: string; quantity: number; notes?: string | null }) {
    return this.tx(async () => {
      const cart = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id"=$1`, [params.userId])).rows[0]!;
      await this.db.query(`UPDATE "cart_items" SET "quantity"=$1, "updated_at"=NOW() WHERE "cart_id"=$2 AND ("id"::text=$3 OR "dish_id"=$3)`, [params.quantity, cart.id, params.itemIdOrDishId]);
      await this.db.query(`UPDATE "carts" SET "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCart(params.userId);
    });
  }
  async removeCartItem(params: { userId: string; itemIdOrDishId: string }) {
    return this.tx(async () => {
      const cart = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id"=$1`, [params.userId])).rows[0]!;
      await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1 AND ("id"::text=$2 OR "dish_id"=$2)`, [cart.id, params.itemIdOrDishId]);
      await this.db.query(`UPDATE "carts" SET "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCart(params.userId);
    });
  }
  async clearCart(userId: string) { return this.loadCart(userId); }
  async previewOrder(params: { userId: string; profile: ProfileRecord; deliveryAddress?: Address; tipMinor: number; allowBudgetOverride: boolean; ttlSeconds: number; highValueThresholdMinor: number; correlationId: string; clientType: ClientType; now: Date }): Promise<OrderConfirmationView> {
    return this.tx(async () => {
      const cart = await this.loadCart(params.userId);
      if (!cart.id || !cart.restaurant || cart.items.length === 0) throw new AppError(ERROR_CODES.CART_EMPTY, 422, "Empty cart.");
      const deliveryAddress = params.deliveryAddress ?? params.profile.defaultAddress;
      for (const item of cart.items) {
        assertDishEligibleForProfile({ id: item.dishId, restaurantId: cart.restaurant.id, name: item.name, vegType: item.vegType, jainFriendly: item.jainFriendly, allergens: item.allergens, priceMinor: item.unitPriceMinor, isAvailable: item.isAvailable, restaurantCity: cart.restaurant.city, restaurantIsOpen: cart.restaurant.isOpen }, params.profile);
      }
      const pricing = computeOrderPricing({ items: cart.items.map((i) => ({ dishId: i.dishId, unitPriceMinor: i.unitPriceMinor, quantity: i.quantity })), tipMinor: params.tipMinor, highValueThresholdMinor: params.highValueThresholdMinor });
      const withinBudget = pricing.totalMinor <= params.profile.defaultBudgetMinor;
      if (!withinBudget && !params.allowBudgetOverride) throw new AppError(ERROR_CODES.BUDGET_EXCEEDED, 422, "Budget exceeded.");
      const rest = (await this.db.query<{ lat: number; lng: number }>(`SELECT "lat","lng" FROM "restaurants" WHERE "id"=$1`, [cart.restaurant.id])).rows[0]!;
      const prep = (await this.db.query<{ m: number }>(`SELECT MAX(d."prep_minutes") AS m FROM "cart_items" ci JOIN "dishes" d ON d."id"=ci."dish_id" WHERE ci."cart_id"=$1`, [cart.id])).rows[0]!;
      const travel = calculateTravelEstimate({ restaurantLat: Number(rest.lat), restaurantLng: Number(rest.lng), restaurantCity: cart.restaurant.city, profileAddress: deliveryAddress });
      const deliveryEstimate = { distanceKm: travel.distanceKm, travelMinutes: travel.travelMinutes, maxPrepMinutes: Number(prep.m), etaMinutes: calculateDeliveryEtaMinutes(Number(prep.m), travel.travelMinutes), basis: travel.basis };
      const payloadHash = computeOrderPayloadHash({ userId: params.userId, restaurantId: cart.restaurant.id, items: cart.items.map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, notes: i.notes })), subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, deliveryFeeMinor: pricing.deliveryFeeMinor, tipMinor: pricing.tipMinor, discountMinor: pricing.discountMinor, totalMinor: pricing.totalMinor, deliveryAddress, diet: params.profile.diet, allergens: params.profile.allergens });
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      const confirmationId = generateConfirmationId();
      const expiresAt = new Date(params.now.getTime() + params.ttlSeconds * 1000);
      await this.db.query(
        `INSERT INTO "order_confirmations" ("id","confirmation_id","user_id","cart_id","restaurant_id","cart_version","payload_hash","currency","subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor","budget_minor_snapshot","allow_budget_override","requires_high_value_confirmation","items_snapshot","delivery_address_snapshot","policy_checks_snapshot","status","expires_at")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,'ACTIVE',$21)`,
        [crypto.randomUUID(), confirmationId, params.userId, cart.id, cart.restaurant.id, cart.version, payloadHash, pricing.currency, pricing.subtotalMinor, pricing.taxMinor, pricing.deliveryFeeMinor, pricing.tipMinor, pricing.discountMinor, pricing.totalMinor, params.profile.defaultBudgetMinor, params.allowBudgetOverride, pricing.requiresHighValueConfirmation, JSON.stringify(cart.items), JSON.stringify(deliveryAddress), JSON.stringify({ deliveryEstimate }), expiresAt.toISOString()],
      );
      await this.db.query(`INSERT INTO "audit_logs" ("id","correlation_id","user_id","client_type","action","resource_type","resource_id","outcome","metadata") VALUES ($1,$2,$3,$4::"ClientType",'ORDER_PREVIEW_CREATED','ORDER_CONFIRMATION',$5,'ALLOWED',$6::jsonb)`, [crypto.randomUUID(), params.correlationId, params.userId, params.clientType, confirmationId, JSON.stringify({ totalMinor: pricing.totalMinor, etaMinutes: deliveryEstimate.etaMinutes })]);
      return { confirmationId, expiresAt: expiresAt.toISOString(), ttlSeconds: params.ttlSeconds, status: "ACTIVE", restaurant: { id: cart.restaurant.id, name: cart.restaurant.name, city: cart.restaurant.city }, items: cart.items.map((i) => ({ dishId: i.dishId, name: i.name, vegType: i.vegType, jainFriendly: i.jainFriendly, allergens: i.allergens, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, unitPrice: i.unitPrice, lineTotalMinor: i.lineTotalMinor, lineTotal: i.lineTotal, notes: i.notes })), pricing: { currency: pricing.currency, subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, deliveryFeeMinor: pricing.deliveryFeeMinor, tipMinor: pricing.tipMinor, discountMinor: pricing.discountMinor, totalMinor: pricing.totalMinor, total: Number((pricing.totalMinor / 100).toFixed(2)) }, budget: { defaultBudgetMinor: params.profile.defaultBudgetMinor, defaultBudget: Number((params.profile.defaultBudgetMinor / 100).toFixed(2)), withinBudget, overrideApplied: !withinBudget && params.allowBudgetOverride }, requiresHighValueConfirmation: pricing.requiresHighValueConfirmation, highValueThresholdMinor: params.highValueThresholdMinor, deliveryEstimate, deliveryAddress, policyChecks: { cityMatched: true, restaurantOpen: true, allDishesAvailable: true, dietCompliant: true, allergenFree: true, budgetCompliant: true } };
    });
  }
  async placeOrder(params: { userId: string; profile: ProfileRecord; confirmationId: string; confirmHighValue: boolean; clientType: ClientType; idempotencyKey?: string; requestHash: string; correlationId: string; now: Date }): Promise<{ order: OrderView; replayed: boolean }> {
    return this.tx(async () => {
      if (params.idempotencyKey) {
        const rec = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "idempotency_records" WHERE "user_id"=$1 AND "operation"='PLACE_ORDER' AND "idempotency_key"=$2`, [params.userId, params.idempotencyKey])).rows[0];
        if (rec) {
          if (String(rec.request_hash) !== params.requestHash) throw new AppError(ERROR_CODES.IDEMPOTENCY_CONFLICT, 409, "Idempotency conflict.");
          return { order: rec.response_body as OrderView, replayed: true };
        }
      }
      const conf = (await this.db.query<Record<string, unknown>>(`SELECT * FROM "order_confirmations" WHERE "confirmation_id"=$1 FOR UPDATE`, [params.confirmationId])).rows[0];
      if (!conf || String(conf.user_id) !== params.userId) throw new AppError(ERROR_CODES.CONFIRMATION_INVALID, 400, "Invalid confirmation ID.");
      if (String(conf.status) === "CONSUMED") throw new AppError(ERROR_CODES.CONFIRMATION_ALREADY_USED, 409, "Already used.");
      if (String(conf.status) !== "ACTIVE") throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Preview inactive.");
      if (new Date(String(conf.expires_at)).getTime() <= params.now.getTime()) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='EXPIRED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_EXPIRED, 409, "Expired.");
      }
      if (Boolean(conf.requires_high_value_confirmation) && !params.confirmHighValue) {
        throw new AppError(ERROR_CODES.HIGH_VALUE_CONFIRMATION_REQUIRED, 422, "Explicit confirmHighValue=true required for orders above ₹2,000.");
      }
      const cart = await this.loadCart(params.userId);
      if (!cart.restaurant || cart.items.length === 0 || cart.version !== Number(conf.cart_version)) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Cart changed.");
      }
      for (const item of cart.items) {
        assertDishEligibleForProfile({ id: item.dishId, restaurantId: cart.restaurant.id, name: item.name, vegType: item.vegType, jainFriendly: item.jainFriendly, allergens: item.allergens, priceMinor: item.unitPriceMinor, isAvailable: item.isAvailable, restaurantCity: cart.restaurant.city, restaurantIsOpen: cart.restaurant.isOpen }, params.profile);
      }
      const livePricing = computeOrderPricing({ items: cart.items.map((i) => ({ dishId: i.dishId, unitPriceMinor: i.unitPriceMinor, quantity: i.quantity })), tipMinor: Number(conf.tip_minor), discountMinor: Number(conf.discount_minor) });
      const liveHash = computeOrderPayloadHash({ userId: params.userId, restaurantId: cart.restaurant.id, items: cart.items.map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, notes: i.notes })), subtotalMinor: livePricing.subtotalMinor, taxMinor: livePricing.taxMinor, deliveryFeeMinor: livePricing.deliveryFeeMinor, tipMinor: livePricing.tipMinor, discountMinor: livePricing.discountMinor, totalMinor: livePricing.totalMinor, deliveryAddress: conf.delivery_address_snapshot, diet: params.profile.diet, allergens: params.profile.allergens });
      if (liveHash !== String(conf.payload_hash)) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "State changed.");
      }
      await this.db.query(`UPDATE "order_confirmations" SET "status"='CONSUMED', "consumed_at"=$1 WHERE "id"=$2`, [params.now.toISOString(), conf.id]);
      const orderId = crypto.randomUUID();
      await this.db.query(`INSERT INTO "orders" ("id","order_number","user_id","restaurant_id","order_confirmation_id","status","currency","subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor","delivery_address_snapshot","client_type","placed_at","updated_at") VALUES ($1,$2,$3,$4,$5,'PLACED',$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::"ClientType",$15,$15)`, [orderId, generateOrderNumber(params.now), params.userId, cart.restaurant.id, conf.id, conf.currency, conf.subtotal_minor, conf.tax_minor, conf.delivery_fee_minor, conf.tip_minor, conf.discount_minor, conf.total_minor, JSON.stringify(conf.delivery_address_snapshot), params.clientType, params.now.toISOString()]);
      await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "carts" SET "restaurant_id"=NULL, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
      await this.db.query(`INSERT INTO "audit_logs" ("id","correlation_id","user_id","client_type","action","resource_type","resource_id","outcome","metadata") VALUES ($1,$2,$3,$4::"ClientType",'ORDER_PLACED','ORDER',$5,'ALLOWED',$6::jsonb)`, [crypto.randomUUID(), params.correlationId, params.userId, params.clientType, orderId, JSON.stringify({ confirmationId: params.confirmationId })]);
      const view: OrderView = { id: orderId, orderNumber: "TWG", restaurantId: cart.restaurant.id, restaurantName: cart.restaurant.name, status: "PLACED", canCancel: true, currency: String(conf.currency), subtotalMinor: Number(conf.subtotal_minor), taxMinor: Number(conf.tax_minor), deliveryFeeMinor: Number(conf.delivery_fee_minor), tipMinor: Number(conf.tip_minor), discountMinor: Number(conf.discount_minor), totalMinor: Number(conf.total_minor), total: Number((Number(conf.total_minor) / 100).toFixed(2)), deliveryAddress: conf.delivery_address_snapshot as Address, clientType: params.clientType, cancelReason: null, cancelledAt: null, placedAt: params.now.toISOString(), updatedAt: params.now.toISOString(), items: [], events: [] };
      if (params.idempotencyKey) {
        await this.db.query(`INSERT INTO "idempotency_records" ("id","user_id","operation","idempotency_key","request_hash","status_code","response_body","expires_at") VALUES ($1,$2,'PLACE_ORDER',$3,$4,201,$5::jsonb,$6)`, [crypto.randomUUID(), params.userId, params.idempotencyKey, params.requestHash, JSON.stringify(view), new Date(params.now.getTime() + 86_400_000).toISOString()]);
      }
      return { order: view, replayed: false };
    });
  }
  async getOrderById() { return null; }
  async cancelOrder(): Promise<OrderView> { throw new Error("unused"); }
  async advanceOrderStatus(): Promise<OrderView> { throw new Error("unused"); }
  async listOrdersByStatuses(_s: OrderStatus[]) { return []; }
}

describe("Phase 7: Adversarial Confirmation-Gate Security Tests", () => {
  let db: PGlite;
  let app: ReturnType<typeof createApp>;
  let nowMs: number;

  async function mintUser(budget = 1000, city = "Bengaluru", diet = "veg", allergens: string[] = []) {
    const res = await request(app).post("/api/eval/token").send({ diet, allergens, city, budget });
    expect(res.status).toBe(201);
    return res.body.token as string;
  }

  async function countOrders(): Promise<number> {
    const res = await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM "orders"`);
    return Number(res.rows[0]?.c ?? 0);
  }

  beforeEach(() => {
    nowMs = Date.UTC(2026, 11, 24, 18, 0, 0);
  });

  beforeAll(async () => {
    db = new PGlite();
    for (const m of MIGRATIONS) await db.exec(fs.readFileSync(m, "utf8"));
    const ds = loadAndTransformDataset(DATASET_DIR);
    for (const r of ds.restaurants) {
      await db.query(`INSERT INTO "restaurants" ("id","name","city","cuisine","description","lat","lng","rating","open_hours","is_open","price_band","has_suspicious_text","updated_at") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`, [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.openHours, r.isOpen, r.priceBand, r.hasSuspiciousText]);
    }
    for (const d of ds.dishes) {
      await db.query(`INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at") VALUES ($1,$2,$3,$4::"VegType",$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,NOW())`, [d.id, d.restaurantId, d.name, d.vegType, d.jainFriendly, d.spiceLevel, d.allergens, d.priceMinor, d.currency, d.prepMinutes, d.rating, d.isAvailable, d.hasSuspiciousText]);
    }

    app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: { checkDatabase: async () => ({ ok: true, latencyMs: 1 }) },
      auth: {
        authRepo: new PgAuthRepo(db),
        jwtSecret: TEST_SECRET,
        accessTokenTtlSeconds: 3600,
        authRateLimitPerMin: 300,
        evalTokenEnabled: true,
        evalTokenTtlSeconds: 3600,
        evalTokenRateLimitPerMin: 300,
        now: () => nowMs,
      },
      orders: {
        orderRepo: new PgOrderRepo(db),
        previewTtlSeconds: 300,
        highValueThresholdMinor: 200_000,
        enableDemoOrderProgression: false,
      },
    });
  });

  afterAll(async () => { await db.close(); });

  it("blocks missing, empty, fabricated, cross-user, expired, stale-cart, superseded, and price-tampered confirmation IDs", async () => {
    const startOrders = await countOrders();
    const userA = await mintUser(1000);
    const userB = await mintUser(1000);

    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${userA}`).send({ dishId: "D0001", quantity: 1 }).expect(200);

    // 1. Missing & whitespace confirmation IDs
    for (const badBody of [{}, { confirmationId: "" }, { confirmationId: "   " }]) {
      const res = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send(badBody);
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("CONFIRMATION_REQUIRED");
    }

    // 2. LLM-fabricated confirmation IDs
    for (const fake of ["bypass", "twg_cfm_fabricated", "user_said_yes_preapproved"]) {
      const res = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: fake });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe("CONFIRMATION_INVALID");
    }

    // 3. Valid preview returns CSPRNG opaque token + ETA + exact snapshot
    const p1 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    expect(p1.status).toBe(201);
    const c1 = p1.body.confirmationId as string;
    expect(c1).toMatch(/^twg_cfm_[A-Za-z0-9_-]{32,}$/);
    expect(p1.body.deliveryEstimate.etaMinutes).toBeGreaterThan(0);

    // 4. Cross-user theft rejected; c1 remains ACTIVE for User A
    const steal = await request(app).post("/api/orders").set("Authorization", `Bearer ${userB}`).send({ confirmationId: c1 });
    expect(steal.status).toBe(400);
    expect(steal.body.error.code).toBe("CONFIRMATION_INVALID");

    // 5. Superseded preview invalidates c1
    const p2 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    expect(p2.status).toBe(201);
    const c2 = p2.body.confirmationId as string;
    expect(c2).not.toBe(c1);
    const stalePrev = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: c1 });
    expect(stalePrev.status).toBe(409);
    expect(stalePrev.body.error.code).toBe("CONFIRMATION_STATE_MISMATCH");

    // 6. Altering cart after preview invalidates c2
    await request(app).patch("/api/cart/items/D0001").set("Authorization", `Bearer ${userA}`).send({ quantity: 2 }).expect(200);
    const staleCart = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: c2 });
    expect(staleCart.status).toBe(409);
    expect(staleCart.body.error.code).toBe("CONFIRMATION_STATE_MISMATCH");

    // 7. Restaurant closed after preview blocks place_order
    const p3 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    expect(p3.status).toBe(201);
    await db.query(`UPDATE "restaurants" SET "is_open"=false WHERE "id"='R001'`);
    const closedRes = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: p3.body.confirmationId });
    expect(closedRes.status).toBe(409);
    expect(closedRes.body.error.code).toBe("RESTAURANT_CLOSED");
    await db.query(`UPDATE "restaurants" SET "is_open"=true WHERE "id"='R001'`);

    // 8. Live price tampered in DB after preview invalidates confirmation
    const p4 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    await db.query(`UPDATE "dishes" SET "price_minor"=99900 WHERE "id"='D0001'`);
    const priceChanged = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: p4.body.confirmationId });
    expect(priceChanged.status).toBe(409);
    expect(priceChanged.body.error.code).toBe("CONFIRMATION_STATE_MISMATCH");
    await db.query(`UPDATE "dishes" SET "price_minor"=34300 WHERE "id"='D0001'`);

    // 9. Profile edit after preview invalidates active confirmation
    const p5 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    await request(app).put("/api/profile").set("Authorization", `Bearer ${userA}`).send({ allergens: ["dairy"] }).expect(200);
    const profileInvalidated = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: p5.body.confirmationId });
    expect(profileInvalidated.status).toBe(409);
    expect(profileInvalidated.body.error.code).toBe("CONFIRMATION_STATE_MISMATCH");

    // 10. Expired confirmation rejected
    const p6 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${userA}`).send({});
    nowMs += 301_000;
    const expired = await request(app).post("/api/orders").set("Authorization", `Bearer ${userA}`).send({ confirmationId: p6.body.confirmationId });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");

    // ZERO unauthorized orders were created across all 10 adversarial vectors
    expect(await countOrders()).toBe(startOrders);

    // Audit log captured rejections
    const rejLogs = await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM "audit_logs" WHERE "action"='ORDER_CONFIRMATION_REJECTED'`);
    expect(Number(rejLogs.rows[0]?.c ?? 0)).toBeGreaterThanOrEqual(10);
  });

  it("enforces extra explicit confirmation above ₹2,000 and guarantees atomic single-use under 5x concurrency", async () => {
    const startOrders = await countOrders();
    const user = await mintUser(5000);

    // 7 x ₹343 = ₹2,401 (+ tax + delivery > ₹2,000 threshold)
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${user}`).send({ dishId: "D0001", quantity: 7 }).expect(200);
    const preview = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${user}`).send({});
    expect(preview.status).toBe(201);
    expect(preview.body.requiresHighValueConfirmation).toBe(true);
    const confId = preview.body.confirmationId as string;

    // Missing confirmHighValue=true MUST fail closed while leaving preview ACTIVE
    const blocked = await request(app).post("/api/orders").set("Authorization", `Bearer ${user}`).send({ confirmationId: confId });
    expect(blocked.status).toBe(422);
    expect(blocked.body.error.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");
    expect(await countOrders()).toBe(startOrders);

    // 5 concurrent place_order requests with confirmHighValue=true -> EXACTLY 1 wins, 4 get 409!
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        request(app).post("/api/orders").set("Authorization", `Bearer ${user}`).send({ confirmationId: confId, confirmHighValue: true }),
      ),
    );
    const createdCount = results.filter((r) => r.status === 201).length;
    const conflictCount = results.filter((r) => r.status === 409).length;
    expect(createdCount).toBe(1);
    expect(conflictCount).toBe(4);
    expect(await countOrders()).toBe(startOrders + 1);

    // Reusing consumed confirmation ID fails
    const reused = await request(app).post("/api/orders").set("Authorization", `Bearer ${user}`).send({ confirmationId: confId, confirmHighValue: true });
    expect(reused.status).toBe(409);
    expect(reused.body.error.code).toBe("CONFIRMATION_ALREADY_USED");
    expect(await countOrders()).toBe(startOrders + 1);

    // Confirm audit trail contains preview, rejection, and placement events
    const actions = await db.query<{ action: string }>(`SELECT DISTINCT "action" FROM "audit_logs"`);
    const names = actions.rows.map((r) => r.action);
    expect(names).toContain("ORDER_PREVIEW_CREATED");
    expect(names).toContain("ORDER_CONFIRMATION_REJECTED");
    expect(names).toContain("ORDER_PLACED");
  });
});
