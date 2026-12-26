import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import {
  loadAndTransformDataset,
  type ClientType,
  type OrderStatus,
  type VegType,
} from "@twiggy/database";
import {
  AppError,
  ERROR_CODES,
  MAX_CART_DISTINCT_ITEMS,
  type Address,
  type Scope,
} from "@twiggy/shared";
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
  assertValidOrderTransition,
  canCancelOrder,
} from "./commerce/order-lifecycle.js";
import {
  computeOrderPayloadHash,
  computeOrderPricing,
  generateConfirmationId,
  generateOrderNumber,
} from "./commerce/pricing.js";
import {
  calculateDeliveryEtaMinutes,
  calculateTravelEstimate,
} from "./commerce/eta.js";
import { OrderStatusSimulator } from "./commerce/order-simulator.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = path.resolve(__dirname, "../../../data/twiggy_genie_v1");
const MIGRATIONS = [
  path.resolve(__dirname, "../../../packages/database/prisma/migrations/20261224000000_init/migration.sql"),
  path.resolve(
    __dirname,
    "../../../packages/database/prisma/migrations/20261224010000_add_eggetarian_diet/migration.sql",
  ),
  path.resolve(
    __dirname,
    "../../../packages/database/prisma/migrations/20261224020000_add_accepted_order_status/migration.sql",
  ),
];
const TEST_SECRET = "orders-test-jwt-secret-key-32-plus-chars!!";

class PGliteAuthRepo implements AuthRepository {
  constructor(private readonly db: PGlite) { }

  private mapRow(row: Record<string, unknown>): UserWithProfile {
    return {
      user: {
        id: String(row.id),
        email: String(row.email),
        passwordHash: String(row.password_hash),
        fullName: String(row.full_name),
        isActive: Boolean(row.is_active),
        createdAt: new Date(String(row.created_at)),
        updatedAt: new Date(String(row.updated_at)),
      },
      profile: {
        id: String(row.p_id),
        userId: String(row.id),
        diet: String(row.diet) as ProfileRecord["diet"],
        allergens: (row.allergens as string[]) ?? [],
        city: String(row.city),
        defaultAddress: row.default_address as Address,
        defaultBudgetMinor: Number(row.default_budget_minor),
        currency: String(row.currency),
        createdAt: new Date(String(row.p_created_at)),
        updatedAt: new Date(String(row.p_updated_at)),
      },
    };
  }

  async findUserByEmail(email: string) {
    const res = await this.db.query<Record<string, unknown>>(
      `SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address",
              p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at
       FROM "users" u JOIN "user_profiles" p ON p."user_id" = u."id" WHERE u."email" = $1`,
      [email],
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  async findUserById(userId: string) {
    const res = await this.db.query<Record<string, unknown>>(
      `SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address",
              p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at
       FROM "users" u JOIN "user_profiles" p ON p."user_id" = u."id" WHERE u."id" = $1`,
      [userId],
    );
    return res.rows[0] ? this.mapRow(res.rows[0]) : null;
  }

  async createUserWithProfile(input: CreateUserWithProfileInput) {
    const id = crypto.randomUUID();
    const pId = crypto.randomUUID();
    await this.db.query(
      `INSERT INTO "users" ("id","email","password_hash","full_name","is_active","updated_at") VALUES ($1,$2,$3,$4,true,NOW())`,
      [id, input.email, input.passwordHash, input.fullName],
    );
    await this.db.query(
      `INSERT INTO "user_profiles" ("id","user_id","diet","allergens","city","default_address","default_budget_minor","currency","updated_at")
       VALUES ($1,$2,$3::"UserDiet",$4::text[],$5,$6::jsonb,$7,$8,NOW())`,
      [pId, id, input.diet, input.allergens, input.city, JSON.stringify(input.defaultAddress), input.defaultBudgetMinor, input.currency],
    );
    return (await this.findUserById(id))!;
  }

  async updateProfile(input: UpdateProfileInput) {
    if (input.fullName !== undefined) {
      await this.db.query(`UPDATE "users" SET "full_name"=$1, "updated_at"=NOW() WHERE "id"=$2`, [input.fullName, input.userId]);
    }
    if (input.diet !== undefined) {
      await this.db.query(`UPDATE "user_profiles" SET "diet"=$1::"UserDiet", "updated_at"=NOW() WHERE "user_id"=$2`, [input.diet, input.userId]);
    }
    if (input.defaultBudgetMinor !== undefined) {
      await this.db.query(`UPDATE "user_profiles" SET "default_budget_minor"=$1, "updated_at"=NOW() WHERE "user_id"=$2`, [input.defaultBudgetMinor, input.userId]);
    }
    await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "user_id"=$1 AND "status"='ACTIVE'`, [input.userId]);
    return (await this.findUserById(input.userId))!;
  }

  async storeAccessToken(input: { userId: string; name: string; tokenPrefix: string; tokenHash: string; scopes: readonly Scope[]; expiresAt: Date }) {
    const id = crypto.randomUUID();
    await this.db.query(
      `INSERT INTO "access_tokens" ("id","user_id","name","token_prefix","token_hash","scopes","expires_at") VALUES ($1,$2,$3,$4,$5,$6::text[],$7)`,
      [id, input.userId, input.name, input.tokenPrefix, input.tokenHash, [...input.scopes], input.expiresAt.toISOString()],
    );
    return { id, userId: input.userId, tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix, scopes: [...input.scopes], expiresAt: input.expiresAt, revokedAt: null } as AccessTokenRecord;
  }

  async findAccessTokenByHash(tokenHash: string) {
    const res = await this.db.query<Record<string, unknown>>(`SELECT * FROM "access_tokens" WHERE "token_hash" = $1`, [tokenHash]);
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      userId: String(r.user_id),
      tokenHash: String(r.token_hash),
      tokenPrefix: String(r.token_prefix),
      scopes: (r.scopes as string[]) ?? [],
      expiresAt: new Date(String(r.expires_at)),
      revokedAt: r.revoked_at ? new Date(String(r.revoked_at)) : null,
    };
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

/** Serialized transactional PostgreSQL OrderRepository backed by PGlite. */
class PGliteOrderRepo implements OrderRepository {
  private mutex: Promise<void> = Promise.resolve();
  constructor(private readonly db: PGlite) { }

  private async runTx<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = this.mutex;
    this.mutex = new Promise<void>((res) => { release = res; });
    await prev;
    try {
      await this.db.exec("BEGIN");
      const out = await fn();
      await this.db.exec("COMMIT");
      return out;
    } catch (err) {
      await this.db.exec("ROLLBACK");
      throw err;
    } finally {
      release();
    }
  }

  private async loadCartView(userId: string): Promise<CartView> {
    const cRes = await this.db.query<Record<string, unknown>>(
      `SELECT c.*, r."id" AS r_id, r."name" AS r_name, r."city" AS r_city, r."cuisine" AS r_cuisine, r."is_open" AS r_is_open
       FROM "carts" c LEFT JOIN "restaurants" r ON c."restaurant_id" = r."id"
       WHERE c."user_id" = $1`,
      [userId],
    );
    const c = cRes.rows[0];
    if (!c) return buildEmptyCartView();
    const iRes = await this.db.query<Record<string, unknown>>(
      `SELECT ci."id", ci."dish_id", ci."quantity", ci."notes",
              d."name", d."veg_type", d."jain_friendly", d."allergens", d."price_minor", d."is_available"
       FROM "cart_items" ci JOIN "dishes" d ON d."id" = ci."dish_id"
       WHERE ci."cart_id" = $1 ORDER BY ci."created_at" ASC, ci."dish_id" ASC`,
      [c.id],
    );
    return buildCartViewFromItems({
      id: String(c.id),
      version: Number(c.version),
      restaurant: c.r_id ? { id: String(c.r_id), name: String(c.r_name), city: String(c.r_city), cuisine: String(c.r_cuisine), isOpen: Boolean(c.r_is_open) } : null,
      items: iRes.rows.map((i) => ({
        id: String(i.id),
        dishId: String(i.dish_id),
        name: String(i.name),
        vegType: String(i.veg_type) as VegType,
        jainFriendly: Boolean(i.jain_friendly),
        allergens: (i.allergens as string[]) ?? [],
        unitPriceMinor: Number(i.price_minor),
        quantity: Number(i.quantity),
        notes: i.notes != null ? String(i.notes) : null,
        isAvailable: Boolean(i.is_available),
      })),
    });
  }

  async getCart(userId: string) {
    return this.loadCartView(userId);
  }

  private async getDishWithRest(dishId: string) {
    const res = await this.db.query<Record<string, unknown>>(
      `SELECT d.*, r."city" AS r_city, r."is_open" AS r_is_open, r."name" AS r_name
       FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id" = r."id" WHERE d."id" = $1`,
      [dishId],
    );
    return res.rows[0] ?? null;
  }

  async addCartItem(params: { userId: string; profile: ProfileRecord; dishId: string; quantity: number; notes?: string; replaceCart: boolean }) {
    return this.runTx(async () => {
      const dish = await this.getDishWithRest(params.dishId);
      if (!dish) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Dish not found.");

      assertDishEligibleForProfile(
        {
          id: String(dish.id),
          restaurantId: String(dish.restaurant_id),
          name: String(dish.name),
          vegType: String(dish.veg_type) as VegType,
          jainFriendly: Boolean(dish.jain_friendly),
          allergens: (dish.allergens as string[]) ?? [],
          priceMinor: Number(dish.price_minor),
          isAvailable: Boolean(dish.is_available),
          restaurantCity: String(dish.r_city),
          restaurantIsOpen: Boolean(dish.r_is_open),
        },
        params.profile,
      );

      let cRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id" = $1`, [params.userId]);
      let cart = cRes.rows[0];
      if (!cart) {
        const cid = crypto.randomUUID();
        await this.db.query(`INSERT INTO "carts" ("id","user_id","restaurant_id","version","updated_at") VALUES ($1,$2,$3,1,NOW())`, [cid, params.userId, dish.restaurant_id]);
        cRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "id" = $1`, [cid]);
        cart = cRes.rows[0]!;
      }

      const itemsRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "cart_items" WHERE "cart_id" = $1`, [cart.id]);
      if (cart.restaurant_id && cart.restaurant_id !== dish.restaurant_id && itemsRes.rows.length > 0) {
        if (!params.replaceCart) {
          throw new AppError(ERROR_CODES.CART_RESTAURANT_CONFLICT, 409, "Cart contains items from another restaurant.");
        }
        await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id" = $1`, [cart.id]);
        itemsRes.rows = [];
      }

      const existing = itemsRes.rows.find((i) => i.dish_id === dish.id);
      if (!existing && itemsRes.rows.length >= MAX_CART_DISTINCT_ITEMS) {
        throw new AppError(ERROR_CODES.CART_LIMIT_EXCEEDED, 422, "Too many distinct items.");
      }
      const newQty = existing ? Number(existing.quantity) + params.quantity : params.quantity;
      if (newQty > 20) throw new AppError(ERROR_CODES.ITEM_QUANTITY_INVALID, 400, "Max quantity is 20.");

      if (existing) {
        await this.db.query(`UPDATE "cart_items" SET "quantity"=$1, "notes"=COALESCE($2, "notes"), "updated_at"=NOW() WHERE "id"=$3`, [newQty, params.notes ?? null, existing.id]);
      } else {
        await this.db.query(`INSERT INTO "cart_items" ("id","cart_id","dish_id","quantity","notes","updated_at") VALUES ($1,$2,$3,$4,$5,NOW())`, [crypto.randomUUID(), cart.id, dish.id, newQty, params.notes ?? null]);
      }

      await this.db.query(`UPDATE "carts" SET "restaurant_id"=$1, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$2`, [dish.restaurant_id, cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCartView(params.userId);
    });
  }

  async updateCartItem(params: { userId: string; profile: ProfileRecord; itemIdOrDishId: string; quantity: number; notes?: string | null }) {
    return this.runTx(async () => {
      const cRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id" = $1`, [params.userId]);
      const cart = cRes.rows[0];
      if (!cart) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      const iRes = await this.db.query<Record<string, unknown>>(
        `SELECT ci."id", ci."dish_id" FROM "cart_items" ci WHERE ci."cart_id"=$1 AND (ci."id"::text=$2 OR ci."dish_id"=$2)`,
        [cart.id, params.itemIdOrDishId],
      );
      const item = iRes.rows[0];
      if (!item) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      const dish = await this.getDishWithRest(String(item.dish_id));
      assertDishEligibleForProfile(
        {
          id: String(dish!.id),
          restaurantId: String(dish!.restaurant_id),
          name: String(dish!.name),
          vegType: String(dish!.veg_type) as VegType,
          jainFriendly: Boolean(dish!.jain_friendly),
          allergens: (dish!.allergens as string[]) ?? [],
          priceMinor: Number(dish!.price_minor),
          isAvailable: Boolean(dish!.is_available),
          restaurantCity: String(dish!.r_city),
          restaurantIsOpen: Boolean(dish!.r_is_open),
        },
        params.profile,
      );
      await this.db.query(`UPDATE "cart_items" SET "quantity"=$1, "updated_at"=NOW() WHERE "id"=$2`, [params.quantity, item.id]);
      await this.db.query(`UPDATE "carts" SET "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCartView(params.userId);
    });
  }

  async removeCartItem(params: { userId: string; itemIdOrDishId: string }) {
    return this.runTx(async () => {
      const cRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id" = $1`, [params.userId]);
      const cart = cRes.rows[0];
      if (!cart) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      const del = await this.db.query<{ id: string }>(
        `DELETE FROM "cart_items" WHERE "cart_id"=$1 AND ("id"::text=$2 OR "dish_id"=$2) RETURNING "id"`,
        [cart.id, params.itemIdOrDishId],
      );
      if (del.rows.length === 0) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      const rem = await this.db.query<{ cnt: string }>(`SELECT COUNT(*)::text AS cnt FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
      await this.db.query(
        `UPDATE "carts" SET "version"="version"+1, "restaurant_id" = CASE WHEN $2=0 THEN NULL ELSE "restaurant_id" END, "updated_at"=NOW() WHERE "id"=$1`,
        [cart.id, Number(rem.rows[0]?.cnt ?? 0)],
      );
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCartView(params.userId);
    });
  }

  async clearCart(userId: string) {
    return this.runTx(async () => {
      const cRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id" = $1`, [userId]);
      const cart = cRes.rows[0];
      if (!cart) return buildEmptyCartView();
      await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "carts" SET "restaurant_id"=NULL, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      return this.loadCartView(userId);
    });
  }

  async previewOrder(params: {
    userId: string;
    profile: ProfileRecord;
    deliveryAddress?: Address;
    tipMinor: number;
    allowBudgetOverride: boolean;
    ttlSeconds: number;
    highValueThresholdMinor: number;
    correlationId: string;
    clientType: ClientType;
    now: Date;
  }): Promise<OrderConfirmationView> {
    return this.runTx(async () => {
      const cart = await this.loadCartView(params.userId);
      if (!cart.id || !cart.restaurant || cart.items.length === 0) {
        throw new AppError(ERROR_CODES.CART_EMPTY, 422, "Your cart is empty.");
      }
      const deliveryAddress = params.deliveryAddress ?? params.profile.defaultAddress;
      if (cart.restaurant.city.trim().toLowerCase() !== deliveryAddress.city.trim().toLowerCase()) {
        throw new AppError(ERROR_CODES.CITY_MISMATCH, 422, "City mismatch.");
      }
      for (const item of cart.items) {
        assertDishEligibleForProfile(
          {
            id: item.dishId,
            restaurantId: cart.restaurant.id,
            name: item.name,
            vegType: item.vegType,
            jainFriendly: item.jainFriendly,
            allergens: item.allergens,
            priceMinor: item.unitPriceMinor,
            isAvailable: item.isAvailable,
            restaurantCity: cart.restaurant.city,
            restaurantIsOpen: cart.restaurant.isOpen,
          },
          params.profile,
        );
      }

      const pricing = computeOrderPricing({
        items: cart.items.map((i) => ({ dishId: i.dishId, unitPriceMinor: i.unitPriceMinor, quantity: i.quantity })),
        tipMinor: params.tipMinor,
        highValueThresholdMinor: params.highValueThresholdMinor,
      });
      const withinBudget = pricing.totalMinor <= params.profile.defaultBudgetMinor;
      if (!withinBudget && !params.allowBudgetOverride) {
        throw new AppError(ERROR_CODES.BUDGET_EXCEEDED, 422, "Budget exceeded.", {
          totalMinor: pricing.totalMinor,
          defaultBudgetMinor: params.profile.defaultBudgetMinor,
          excessMinor: pricing.totalMinor - params.profile.defaultBudgetMinor,
        });
      }

      const payloadHash = computeOrderPayloadHash({
        userId: params.userId,
        restaurantId: cart.restaurant.id,
        items: cart.items.map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, notes: i.notes })),
        subtotalMinor: pricing.subtotalMinor,
        taxMinor: pricing.taxMinor,
        deliveryFeeMinor: pricing.deliveryFeeMinor,
        tipMinor: pricing.tipMinor,
        discountMinor: pricing.discountMinor,
        totalMinor: pricing.totalMinor,
        deliveryAddress,
        diet: params.profile.diet,
        allergens: params.profile.allergens,
      });

      await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
      const confirmationId = generateConfirmationId();
      const expiresAt = new Date(params.now.getTime() + params.ttlSeconds * 1000);
      const restRow = await this.db.query<{ lat: number; lng: number; city: string }>(
        `SELECT "lat","lng","city" FROM "restaurants" WHERE "id"=$1`,
        [cart.restaurant.id],
      );
      const prepRow = await this.db.query<{ max_prep: number }>(
        `SELECT MAX(d."prep_minutes") AS max_prep FROM "cart_items" ci JOIN "dishes" d ON d."id" = ci."dish_id" WHERE ci."cart_id"=$1`,
        [cart.id],
      );
      const maxPrepMinutes = Number(prepRow.rows[0]?.max_prep ?? 15);
      const travel = calculateTravelEstimate({
        restaurantLat: Number(restRow.rows[0]?.lat ?? 0),
        restaurantLng: Number(restRow.rows[0]?.lng ?? 0),
        restaurantCity: String(restRow.rows[0]?.city ?? cart.restaurant.city),
        profileAddress: deliveryAddress,
      });
      const deliveryEstimate = {
        distanceKm: travel.distanceKm,
        travelMinutes: travel.travelMinutes,
        maxPrepMinutes,
        etaMinutes: calculateDeliveryEtaMinutes(maxPrepMinutes, travel.travelMinutes),
        basis: travel.basis,
      };

      const policyChecks = { cityMatched: true, restaurantOpen: true, allDishesAvailable: true, dietCompliant: true, allergenFree: true, budgetCompliant: withinBudget || params.allowBudgetOverride };
      await this.db.query(
        `INSERT INTO "order_confirmations" (
          "id","confirmation_id","user_id","cart_id","restaurant_id","cart_version","payload_hash","currency",
          "subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor",
          "budget_minor_snapshot","allow_budget_override","requires_high_value_confirmation",
          "items_snapshot","delivery_address_snapshot","policy_checks_snapshot","status","expires_at"
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,'ACTIVE',$21)`,
        [
          crypto.randomUUID(), confirmationId, params.userId, cart.id, cart.restaurant.id, cart.version, payloadHash, pricing.currency,
          pricing.subtotalMinor, pricing.taxMinor, pricing.deliveryFeeMinor, pricing.tipMinor, pricing.discountMinor, pricing.totalMinor,
          params.profile.defaultBudgetMinor, params.allowBudgetOverride, pricing.requiresHighValueConfirmation,
          JSON.stringify(cart.items), JSON.stringify(deliveryAddress), JSON.stringify({ ...policyChecks, deliveryEstimate }), expiresAt.toISOString(),
        ],
      );

      await this.db.query(
        `INSERT INTO "audit_logs" ("id","correlation_id","user_id","client_type","action","resource_type","resource_id","outcome","metadata")
         VALUES ($1,$2,$3,$4::"ClientType",'ORDER_PREVIEW_CREATED','ORDER_CONFIRMATION',$5,'ALLOWED',$6::jsonb)`,
        [crypto.randomUUID(), params.correlationId, params.userId, params.clientType, confirmationId, JSON.stringify({ totalMinor: pricing.totalMinor, requiresHighValueConfirmation: pricing.requiresHighValueConfirmation, etaMinutes: deliveryEstimate.etaMinutes })],
      );

      return {
        confirmationId,
        expiresAt: expiresAt.toISOString(),
        ttlSeconds: params.ttlSeconds,
        status: "ACTIVE",
        restaurant: { id: cart.restaurant.id, name: cart.restaurant.name, city: cart.restaurant.city },
        items: cart.items.map((i) => ({ dishId: i.dishId, name: i.name, vegType: i.vegType, jainFriendly: i.jainFriendly, allergens: i.allergens, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, unitPrice: i.unitPrice, lineTotalMinor: i.lineTotalMinor, lineTotal: i.lineTotal, notes: i.notes })),
        pricing: { currency: pricing.currency, subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, deliveryFeeMinor: pricing.deliveryFeeMinor, tipMinor: pricing.tipMinor, discountMinor: pricing.discountMinor, totalMinor: pricing.totalMinor, total: Number((pricing.totalMinor / 100).toFixed(2)) },
        budget: { defaultBudgetMinor: params.profile.defaultBudgetMinor, defaultBudget: Number((params.profile.defaultBudgetMinor / 100).toFixed(2)), withinBudget, overrideApplied: !withinBudget && params.allowBudgetOverride },
        requiresHighValueConfirmation: pricing.requiresHighValueConfirmation,
        highValueThresholdMinor: params.highValueThresholdMinor,
        deliveryEstimate,
        deliveryAddress,
        policyChecks,
      };
    });
  }

  private async loadOrderView(orderId: string, userId?: string): Promise<OrderView | null> {
    const oRes = await this.db.query<Record<string, unknown>>(
      `SELECT o.*, r."name" AS r_name FROM "orders" o JOIN "restaurants" r ON r."id" = o."restaurant_id"
       WHERE o."id" = $1 ${userId ? `AND o."user_id" = $2` : ""}`,
      userId ? [orderId, userId] : [orderId],
    );
    const o = oRes.rows[0];
    if (!o) return null;
    const iRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "order_items" WHERE "order_id" = $1 ORDER BY "dish_id" ASC`, [orderId]);
    const eRes = await this.db.query<Record<string, unknown>>(`SELECT * FROM "order_events" WHERE "order_id" = $1 ORDER BY "created_at" ASC, "id" ASC`, [orderId]);
    return {
      id: String(o.id),
      orderNumber: String(o.order_number),
      restaurantId: String(o.restaurant_id),
      restaurantName: String(o.r_name),
      status: String(o.status) as OrderStatus,
      canCancel: canCancelOrder(String(o.status) as OrderStatus),
      currency: String(o.currency),
      subtotalMinor: Number(o.subtotal_minor),
      taxMinor: Number(o.tax_minor),
      deliveryFeeMinor: Number(o.delivery_fee_minor),
      tipMinor: Number(o.tip_minor),
      discountMinor: Number(o.discount_minor),
      totalMinor: Number(o.total_minor),
      total: Number((Number(o.total_minor) / 100).toFixed(2)),
      deliveryAddress: o.delivery_address_snapshot as Address,
      clientType: String(o.client_type) as ClientType,
      cancelReason: o.cancel_reason != null ? String(o.cancel_reason) : null,
      cancelledAt: o.cancelled_at ? new Date(String(o.cancelled_at)).toISOString() : null,
      placedAt: new Date(String(o.placed_at)).toISOString(),
      updatedAt: new Date(String(o.updated_at)).toISOString(),
      items: iRes.rows.map((i) => ({
        id: String(i.id),
        dishId: String(i.dish_id),
        name: String(i.dish_name_snapshot),
        vegType: String(i.veg_type_snapshot) as VegType,
        jainFriendly: Boolean(i.jain_friendly_snapshot),
        allergens: (i.allergens_snapshot as string[]) ?? [],
        unitPriceMinor: Number(i.unit_price_minor),
        unitPrice: Number((Number(i.unit_price_minor) / 100).toFixed(2)),
        quantity: Number(i.quantity),
        lineTotalMinor: Number(i.line_total_minor),
        lineTotal: Number((Number(i.line_total_minor) / 100).toFixed(2)),
        notes: i.notes != null ? String(i.notes) : null,
      })),
      events: eRes.rows.map((e) => ({
        id: String(e.id),
        fromStatus: e.from_status != null ? (String(e.from_status) as OrderStatus) : null,
        toStatus: String(e.to_status) as OrderStatus,
        actorType: String(e.actor_type),
        note: e.note != null ? String(e.note) : null,
        createdAt: new Date(String(e.created_at)).toISOString(),
      })),
    };
  }

  async placeOrder(params: { userId: string; profile: ProfileRecord; confirmationId: string; confirmHighValue: boolean; clientType: ClientType; idempotencyKey?: string; requestHash: string; correlationId: string; now: Date }) {
    return this.runTx(async () => {
      if (params.idempotencyKey) {
        const iRes = await this.db.query<Record<string, unknown>>(
          `SELECT * FROM "idempotency_records" WHERE "user_id"=$1 AND "operation"='PLACE_ORDER' AND "idempotency_key"=$2`,
          [params.userId, params.idempotencyKey],
        );
        const rec = iRes.rows[0];
        if (rec) {
          if (String(rec.request_hash) !== params.requestHash) {
            throw new AppError(ERROR_CODES.IDEMPOTENCY_CONFLICT, 409, "Idempotency-Key reused with different payload.");
          }
          return { order: rec.response_body as OrderView, replayed: true };
        }
      }

      const confRes = await this.db.query<Record<string, unknown>>(
        `SELECT * FROM "order_confirmations" WHERE "confirmation_id"=$1 FOR UPDATE`,
        [params.confirmationId],
      );
      const conf = confRes.rows[0];
      if (!conf || String(conf.user_id) !== params.userId) {
        throw new AppError(ERROR_CODES.CONFIRMATION_INVALID, 400, "Invalid confirmation ID.");
      }
      if (String(conf.status) === "CONSUMED") {
        throw new AppError(ERROR_CODES.CONFIRMATION_ALREADY_USED, 409, "Confirmation ID already used.");
      }
      if (String(conf.status) !== "ACTIVE") {
        throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Order preview no longer active.");
      }
      if (new Date(String(conf.expires_at)).getTime() <= params.now.getTime()) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='EXPIRED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_EXPIRED, 409, "Confirmation ID expired.");
      }
      if (Boolean(conf.requires_high_value_confirmation) && !params.confirmHighValue) {
        throw new AppError(
          ERROR_CODES.HIGH_VALUE_CONFIRMATION_REQUIRED,
          422,
          "High-value order (> INR 2,000) requires explicit confirmHighValue=true approval.",
          { totalMinor: Number(conf.total_minor), requiresHighValueConfirmation: true },
        );
      }

      const cart = await this.loadCartView(params.userId);
      if (!cart.restaurant || cart.items.length === 0 || cart.version !== Number(conf.cart_version)) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Cart changed since preview.");
      }

      for (const item of cart.items) {
        assertDishEligibleForProfile(
          {
            id: item.dishId,
            restaurantId: cart.restaurant.id,
            name: item.name,
            vegType: item.vegType,
            jainFriendly: item.jainFriendly,
            allergens: item.allergens,
            priceMinor: item.unitPriceMinor,
            isAvailable: item.isAvailable,
            restaurantCity: cart.restaurant.city,
            restaurantIsOpen: cart.restaurant.isOpen,
          },
          params.profile,
        );
      }

      const livePricing = computeOrderPricing({
        items: cart.items.map((i) => ({ dishId: i.dishId, unitPriceMinor: i.unitPriceMinor, quantity: i.quantity })),
        tipMinor: Number(conf.tip_minor),
        discountMinor: Number(conf.discount_minor),
      });
      const liveHash = computeOrderPayloadHash({
        userId: params.userId,
        restaurantId: cart.restaurant.id,
        items: cart.items.map((i) => ({ dishId: i.dishId, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, notes: i.notes })),
        subtotalMinor: livePricing.subtotalMinor,
        taxMinor: livePricing.taxMinor,
        deliveryFeeMinor: livePricing.deliveryFeeMinor,
        tipMinor: livePricing.tipMinor,
        discountMinor: livePricing.discountMinor,
        totalMinor: livePricing.totalMinor,
        deliveryAddress: conf.delivery_address_snapshot,
        diet: params.profile.diet,
        allergens: params.profile.allergens,
      });
      if (liveHash !== String(conf.payload_hash)) {
        await this.db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "id"=$1`, [conf.id]);
        throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Prices or state changed since preview.");
      }

      await this.db.query(`UPDATE "order_confirmations" SET "status"='CONSUMED', "consumed_at"=$1 WHERE "id"=$2`, [params.now.toISOString(), conf.id]);
      const orderId = crypto.randomUUID();
      await this.db.query(
        `INSERT INTO "orders" ("id","order_number","user_id","restaurant_id","order_confirmation_id","status","currency","subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor","delivery_address_snapshot","client_type","placed_at","updated_at")
         VALUES ($1,$2,$3,$4,$5,'PLACED',$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::"ClientType",$15,$15)`,
        [orderId, generateOrderNumber(params.now), params.userId, cart.restaurant.id, conf.id, conf.currency, conf.subtotal_minor, conf.tax_minor, conf.delivery_fee_minor, conf.tip_minor, conf.discount_minor, conf.total_minor, JSON.stringify(conf.delivery_address_snapshot), params.clientType, params.now.toISOString()],
      );
      for (const item of cart.items) {
        await this.db.query(
          `INSERT INTO "order_items" ("id","order_id","dish_id","dish_name_snapshot","veg_type_snapshot","jain_friendly_snapshot","allergens_snapshot","unit_price_minor","quantity","line_total_minor","notes")
           VALUES ($1,$2,$3,$4,$5::"VegType",$6,$7::text[],$8,$9,$10,$11)`,
          [crypto.randomUUID(), orderId, item.dishId, item.name, item.vegType, item.jainFriendly, item.allergens, item.unitPriceMinor, item.quantity, item.lineTotalMinor, item.notes],
        );
      }
      await this.db.query(
        `INSERT INTO "order_events" ("id","order_id","from_status","to_status","actor_type","note","created_at") VALUES ($1,$2,NULL,'PLACED','USER','Order placed.',$3)`,
        [crypto.randomUUID(), orderId, params.now.toISOString()],
      );
      await this.db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
      await this.db.query(`UPDATE "carts" SET "restaurant_id"=NULL, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);

      const orderView = (await this.loadOrderView(orderId))!;
      if (params.idempotencyKey) {
        await this.db.query(
          `INSERT INTO "idempotency_records" ("id","user_id","operation","idempotency_key","request_hash","status_code","response_body","expires_at")
           VALUES ($1,$2,'PLACE_ORDER',$3,$4,201,$5::jsonb,$6)`,
          [crypto.randomUUID(), params.userId, params.idempotencyKey, params.requestHash, JSON.stringify(orderView), new Date(params.now.getTime() + 86_400_000).toISOString()],
        );
      }
      return { order: orderView, replayed: false };
    });
  }

  async getOrderById(userId: string, orderId: string) {
    return this.loadOrderView(orderId, userId);
  }

  async cancelOrder(params: { userId: string; orderId: string; reason?: string; correlationId: string; now: Date }) {
    return this.runTx(async () => {
      const existing = await this.loadOrderView(params.orderId, params.userId);
      if (!existing) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
      if (!canCancelOrder(existing.status)) {
        throw new AppError(ERROR_CODES.ORDER_NOT_CANCELLABLE, 409, `Cannot cancel order in status '${existing.status}'.`);
      }
      await this.db.query(`UPDATE "orders" SET "status"='CANCELLED', "cancel_reason"=$1, "cancelled_at"=$2, "updated_at"=$2 WHERE "id"=$3`, [params.reason ?? null, params.now.toISOString(), params.orderId]);
      await this.db.query(
        `INSERT INTO "order_events" ("id","order_id","from_status","to_status","actor_type","note","created_at") VALUES ($1,$2,$3::"OrderStatus",'CANCELLED','USER',$4,$5)`,
        [crypto.randomUUID(), params.orderId, existing.status, params.reason ?? "Cancelled by user.", params.now.toISOString()],
      );
      return (await this.loadOrderView(params.orderId))!;
    });
  }

  async advanceOrderStatus(params: { orderId: string; targetStatus: OrderStatus; actorType: string; note?: string; now: Date }) {
    return this.runTx(async () => {
      const existing = await this.loadOrderView(params.orderId);
      if (!existing) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
      assertValidOrderTransition(existing.status, params.targetStatus);
      await this.db.query(`UPDATE "orders" SET "status"=$1::"OrderStatus", "updated_at"=$2 WHERE "id"=$3`, [params.targetStatus, params.now.toISOString(), params.orderId]);
      await this.db.query(
        `INSERT INTO "order_events" ("id","order_id","from_status","to_status","actor_type","note","created_at") VALUES ($1,$2,$3::"OrderStatus",$4::"OrderStatus",$5,$6,$7)`,
        [crypto.randomUUID(), params.orderId, existing.status, params.targetStatus, params.actorType, params.note ?? null, params.now.toISOString()],
      );
      return (await this.loadOrderView(params.orderId))!;
    });
  }

  async listOrdersByStatuses(statuses: OrderStatus[]) {
    const res = await this.db.query<{ id: string; status: string }>(
      `SELECT "id", "status" FROM "orders" WHERE "status"::text = ANY($1::text[])`,
      [statuses],
    );
    return res.rows.map((r) => ({ id: r.id, status: r.status as OrderStatus }));
  }
}

describe("Phase 5: Cart Management & Order Lifecycle (real PostgreSQL)", () => {
  let db: PGlite;
  let orderRepo: PGliteOrderRepo;
  let simulator: OrderStatusSimulator;
  let app: ReturnType<typeof createApp>;
  let currentTimeMs: number;

  async function createUser(body: { diet: string; allergens: string[]; city: string; budget: number }) {
    const res = await request(app).post("/api/eval/token").send(body);
    expect(res.status).toBe(201);
    return res.body.token as string;
  }

  beforeEach(() => {
    currentTimeMs = Date.UTC(2026, 11, 24, 18, 0, 0);
  });

  beforeAll(async () => {
    db = new PGlite();
    for (const m of MIGRATIONS) {
      await db.exec(fs.readFileSync(m, "utf8"));
    }
    const dataset = loadAndTransformDataset(DATASET_DIR);
    for (const r of dataset.restaurants) {
      await db.query(
        `INSERT INTO "restaurants" ("id","name","city","cuisine","description","lat","lng","rating","open_hours","is_open","price_band","has_suspicious_text","updated_at")
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`,
        [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.openHours, r.isOpen, r.priceBand, r.hasSuspiciousText],
      );
    }
    for (const d of dataset.dishes) {
      await db.query(
        `INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at")
         VALUES ($1,$2,$3,$4::"VegType",$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,NOW())`,
        [d.id, d.restaurantId, d.name, d.vegType, d.jainFriendly, d.spiceLevel, d.allergens, d.priceMinor, d.currency, d.prepMinutes, d.rating, d.isAvailable, d.hasSuspiciousText],
      );
    }

    orderRepo = new PGliteOrderRepo(db);
    simulator = new OrderStatusSimulator({
      orderRepo,
      intervalMs: 60_000,
      now: () => new Date(currentTimeMs),
    });

    app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: { checkDatabase: async () => ({ ok: true, latencyMs: 1 }) },
      auth: {
        authRepo: new PGliteAuthRepo(db),
        jwtSecret: TEST_SECRET,
        accessTokenTtlSeconds: 3600,
        authRateLimitPerMin: 300,
        evalTokenEnabled: true,
        evalTokenTtlSeconds: 3600,
        evalTokenRateLimitPerMin: 300,
        now: () => currentTimeMs,
      },
      orders: {
        orderRepo,
        previewTtlSeconds: 300,
        highValueThresholdMinor: 200_000,
        simulator,
        enableDemoOrderProgression: true,
      },
    });
  });

  afterAll(async () => {
    simulator.stop();
    await db.close();
  });

  it("supports isolated user carts, multi-item server pricing, update, and delete", async () => {
    const unauth = await request(app).get("/api/cart");
    expect(unauth.status).toBe(401);

    const tokenA = await createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });
    const tokenB = await createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 2000 });

    // Add D0001 (343 INR = 34300 paise) x2 and D0005 (286 INR = 28600 paise) x1 from R001
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${tokenA}`).send({ dishId: "D0001", quantity: 2 }).expect(200);
    const cartA = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${tokenA}`).send({ dishId: "D0005", quantity: 1 });
    expect(cartA.status).toBe(200);
    expect(cartA.body.itemCount).toBe(3);
    // subtotal = 2*34300 + 28600 = 97200; 5% tax = 4860; delivery = 3000; total = 105060
    expect(cartA.body.pricing.subtotalMinor).toBe(97_200);
    expect(cartA.body.pricing.taxMinor).toBe(4_860);
    expect(cartA.body.pricing.deliveryFeeMinor).toBe(3_000);
    expect(cartA.body.pricing.totalMinor).toBe(105_060);

    // Client price tampering rejected by strict Zod schema
    const tamper = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${tokenA}`).send({ dishId: "D0001", quantity: 1, price: 1 });
    expect(tamper.status).toBe(400);

    // User B's cart remains empty
    const cartB = await request(app).get("/api/cart").set("Authorization", `Bearer ${tokenB}`);
    expect(cartB.body.items).toEqual([]);

    // Update quantity & delete item
    const patched = await request(app).patch("/api/cart/items/D0001").set("Authorization", `Bearer ${tokenA}`).send({ quantity: 1 });
    expect(patched.status).toBe(200);
    expect(patched.body.pricing.subtotalMinor).toBe(62_900);

    const deleted = await request(app).delete("/api/cart/items/D0005").set("Authorization", `Bearer ${tokenA}`);
    expect(deleted.status).toBe(200);
    expect(deleted.body.items).toHaveLength(1);
  });

  it("enforces restaurant conflicts, closed restaurants, diet, allergens, city, and quantity limits", async () => {
    const vegPeanut = await createUser({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 2000 });

    // Closed restaurant R013 dish (first dish of R013 is D0301)
    const closedAdd = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: "D0301", quantity: 1 });
    expect(closedAdd.status).toBe(409);
    expect(closedAdd.body.error.code).toBe("RESTAURANT_CLOSED");

    // Non-veg dish D0002 violates veg diet
    const dietFail = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: "D0002", quantity: 1 });
    expect(dietFail.status).toBe(422);
    expect(dietFail.body.error.code).toBe("DIET_VIOLATION");

    // Peanut dish D0010 violates peanut allergy
    const allergyFail = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: "D0010", quantity: 1 });
    expect(allergyFail.status).toBe(422);
    expect(allergyFail.body.error.code).toBe("ALLERGEN_VIOLATION");

    // Quantity limit > 20 rejected
    const qtyFail = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: "D0001", quantity: 21 });
    expect(qtyFail.status).toBe(400);

    // Valid item from R001, then conflict with another open Bengaluru restaurant (R019)
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: "D0001", quantity: 1 }).expect(200);
    const r19Dish = await db.query<{ id: string }>(`SELECT "id" FROM "dishes" WHERE "restaurant_id"='R019' AND "veg_type"='veg' AND NOT ("allergens" && ARRAY['peanut']::text[]) LIMIT 1`);
    const conflict = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: r19Dish.rows[0]!.id, quantity: 1 });
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("CART_RESTAURANT_CONFLICT");

    // replaceCart=true switches restaurants cleanly
    const switched = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: r19Dish.rows[0]!.id, quantity: 1, replaceCart: true });
    expect(switched.status).toBe(200);
    expect(switched.body.restaurantId).toBe("R019");
    expect(switched.body.items).toHaveLength(1);

    // Wrong city dish rejected
    const r02Dish = await db.query<{ id: string }>(`SELECT "id" FROM "dishes" WHERE "restaurant_id"='R002' AND "veg_type"='veg' AND NOT ("allergens" && ARRAY['peanut']::text[]) LIMIT 1`);
    const cityFail = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${vegPeanut}`).send({ dishId: r02Dish.rows[0]!.id, quantity: 1, replaceCart: true });
    expect(cityFail.status).toBe(422);
    expect(cityFail.body.error.code).toBe("CITY_MISMATCH");

    // Unknown allergen user ('fish') fails closed
    const fishUser = await createUser({ diet: "nonveg", allergens: ["fish"], city: "Bengaluru", budget: 2000 });
    const unknownFail = await request(app).post("/api/cart/items").set("Authorization", `Bearer ${fishUser}`).send({ dishId: "D0001", quantity: 1 });
    expect(unknownFail.status).toBe(422);
    expect(unknownFail.body.error.code).toBe("ALLERGEN_VIOLATION");
  });

  it("enforces confirmation gate, budget check, high-value flag, idempotency, and concurrent safety", async () => {
    const token = await createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    const otherToken = await createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });

    // Missing confirmationId rejected
    const missing = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({});
    expect(missing.status).toBe(400);
    expect(missing.body.error.code).toBe("CONFIRMATION_REQUIRED");

    // Budget exceeded check (2 x 343 = 686 > 500 budget)
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${token}`).send({ dishId: "D0001", quantity: 2 }).expect(200);
    const overBudget = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({});
    expect(overBudget.status).toBe(422);
    expect(overBudget.body.error.code).toBe("BUDGET_EXCEEDED");

    // High-value confirmation flag (> INR 2,000) with explicit override
    await request(app).patch("/api/cart/items/D0001").set("Authorization", `Bearer ${token}`).send({ quantity: 7 }).expect(200);
    const preview = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({ allowBudgetOverride: true });
    expect(preview.status).toBe(201);
    expect(preview.body.requiresHighValueConfirmation).toBe(true);
    const confId = preview.body.confirmationId as string;

    // Cross-user confirmation reuse rejected
    const steal = await request(app).post("/api/orders").set("Authorization", `Bearer ${otherToken}`).send({ confirmationId: confId });
    expect(steal.status).toBe(400);
    expect(steal.body.error.code).toBe("CONFIRMATION_INVALID");

    // Concurrent duplicate place_order calls on high-value order: without confirmHighValue MUST fail
    const unconfirmedHv = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: confId });
    expect(unconfirmedHv.status).toBe(422);
    expect(unconfirmedHv.body.error.code).toBe("HIGH_VALUE_CONFIRMATION_REQUIRED");

    // With explicit confirmHighValue=true -> EXACTLY ONE succeeds
    const [r1, r2] = await Promise.all([
      request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: confId, confirmHighValue: true }),
      request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: confId, confirmHighValue: true }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);
    const order = r1.status === 201 ? r1.body : r2.body;
    expect(order.status).toBe("PLACED");
    expect(order.items[0].unitPriceMinor).toBe(34_300);

    // Order history snapshot preserved even if live dish price changes later!
    await db.query(`UPDATE "dishes" SET "price_minor" = 99900 WHERE "id" = 'D0001'`);
    const reloaded = await request(app).get(`/api/orders/${order.id}`).set("Authorization", `Bearer ${token}`);
    expect(reloaded.status).toBe(200);
    expect(reloaded.body.items[0].unitPriceMinor).toBe(34_300);
    await db.query(`UPDATE "dishes" SET "price_minor" = 34300 WHERE "id" = 'D0001'`);

    // Idempotent retry test with Idempotency-Key
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${token}`).send({ dishId: "D0001", quantity: 1 }).expect(200);
    const prev2 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({});
    const conf2 = prev2.body.confirmationId as string;

    const first = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).set("Idempotency-Key", "retry-key-1").send({ confirmationId: conf2 });
    const replay = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).set("Idempotency-Key", "retry-key-1").send({ confirmationId: conf2 });
    const conflict = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).set("Idempotency-Key", "retry-key-1").send({ confirmationId: "twg_cfm_different" });
    expect(first.status).toBe(201);
    expect(replay.status).toBe(200);
    expect(replay.body.id).toBe(first.body.id);
    expect(conflict.status).toBe(409);
    expect(conflict.body.error.code).toBe("IDEMPOTENCY_CONFLICT");

    // Expired confirmation rejected
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${token}`).send({ dishId: "D0001", quantity: 1 }).expect(200);
    const prev3 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({});
    currentTimeMs += 301_000;
    const expired = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: prev3.body.confirmationId });
    expect(expired.status).toBe(409);
    expect(expired.body.error.code).toBe("CONFIRMATION_EXPIRED");
  });

  it("enforces order lifecycle transitions, simulator progression, event history, and cancellation rules", async () => {
    const token = await createUser({ diet: "veg", allergens: [], city: "Bengaluru", budget: 1000 });
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${token}`).send({ dishId: "D0001", quantity: 1 }).expect(200);
    const preview = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({});
    const created = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: preview.body.confirmationId });
    const orderId = created.body.id as string;

    // Invalid jump PLACED -> DELIVERED rejected
    const badJump = await request(app).post(`/api/orders/${orderId}/advance-status`).set("Authorization", `Bearer ${token}`).send({ targetStatus: "DELIVERED" });
    expect(badJump.status).toBe(409);
    expect(badJump.body.error.code).toBe("INVALID_STATUS_TRANSITION");

    // Valid progression: PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    for (const expectedStatus of ["ACCEPTED", "PREPARING", "OUT_FOR_DELIVERY", "DELIVERED"]) {
      currentTimeMs += 60_000;
      const step = await request(app).post(`/api/orders/${orderId}/advance-status`).set("Authorization", `Bearer ${token}`).send({});
      expect(step.status).toBe(200);
      expect(step.body.status).toBe(expectedStatus);

      // Cannot cancel once PREPARING or later
      if (expectedStatus === "PREPARING") {
        const denyCancel = await request(app).post(`/api/orders/${orderId}/cancel`).set("Authorization", `Bearer ${token}`).send({ reason: "Changed mind" });
        expect(denyCancel.status).toBe(409);
        expect(denyCancel.body.error.code).toBe("ORDER_NOT_CANCELLABLE");
      }
    }

    const finalOrder = await request(app).get(`/api/orders/${orderId}`).set("Authorization", `Bearer ${token}`);
    expect(finalOrder.body.events.map((e: { toStatus: string }) => e.toStatus)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);

    // Cancellation allowed in PLACED state
    await request(app).post("/api/cart/items").set("Authorization", `Bearer ${token}`).send({ dishId: "D0001", quantity: 1 }).expect(200);
    const p2 = await request(app).post("/api/orders/preview").set("Authorization", `Bearer ${token}`).send({});
    const o2 = await request(app).post("/api/orders").set("Authorization", `Bearer ${token}`).send({ confirmationId: p2.body.confirmationId });
    currentTimeMs += 60_000;
    const cancelled = await request(app).post(`/api/orders/${o2.body.id}/cancel`).set("Authorization", `Bearer ${token}`).send({ reason: "Wrong address" });
    expect(cancelled.status).toBe(200);
    expect(cancelled.body.status).toBe("CANCELLED");
    expect(cancelled.body.canCancel).toBe(false);
    expect(cancelled.body.events.map((e: { toStatus: string }) => e.toStatus)).toEqual(["PLACED", "CANCELLED"]);
  });
});
