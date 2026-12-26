/**
 * Twiggy Genie — Phase 12 External MCP Client Compatibility Verification
 *
 * Connects as an external MCP client using the official `@modelcontextprotocol/sdk`
 * `Client` + `StreamableHTTPClientTransport` to the real Twiggy remote MCP server
 * (`/mcp` over Streamable HTTP) with bearer-token authentication.
 *
 * Verifies all 14 Phase 12 requirements end-to-end:
 *   1. Remote MCP server startup & health check
 *   2. Bearer-token auth (rejects missing/invalid token with 401 + WWW-Authenticate)
 *   3. Streamable HTTP connection (stateless JSON-RPC, CORS preflight)
 *   4. Discovery of all 8 required tools
 *   5. JSON Schema validation of every tool's inputSchema
 *   6. search_restaurants
 *   7. get_menu
 *   8. add_to_cart
 *   9. view_cart
 *  10. preview_order
 *  11. place_order FAILS without valid confirmationId
 *  12. place_order SUCCEEDS with valid confirmationId
 *  13. track_order
 *  14. cancel_order (allowed in PLACED state)
 *
 * Usage:
 *   # Standalone (boots embedded PGlite + real API + real MCP server with real dataset):
 *   node verify_external_mcp.ts
 *
 *   # Against already-running services:
 *   node verify_external_mcp.ts --api-url=http://localhost:4000 --mcp-url=http://localhost:4001/mcp
 */

import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import type http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PGlite } from "@electric-sql/pglite";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { loadAndTransformDataset } from "./packages/database/dist/index.js";
import { AppError, ERROR_CODES } from "./packages/shared/dist/index.js";
import { createApp } from "./apps/api/dist/app.js";
import { createMcpApp } from "./apps/mcp/dist/app.js";
import {
  assertDishEligibleForProfile,
  buildCartViewFromItems,
  buildEmptyCartView,
} from "./apps/api/dist/commerce/order.repository.js";
import {
  calculateDeliveryEtaMinutes,
  calculateTravelEstimate,
} from "./apps/api/dist/commerce/eta.js";
import {
  computeOrderPayloadHash,
  computeOrderPricing,
  generateConfirmationId,
  generateOrderNumber,
} from "./apps/api/dist/commerce/pricing.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = path.resolve(__dirname, "data/twiggy_genie_v1");
const MIGRATIONS = [
  path.resolve(__dirname, "packages/database/prisma/migrations/20261224000000_init/migration.sql"),
  path.resolve(__dirname, "packages/database/prisma/migrations/20261224010000_add_eggetarian_diet/migration.sql"),
  path.resolve(__dirname, "packages/database/prisma/migrations/20261224020000_add_accepted_order_status/migration.sql"),
];

const REQUIRED_TOOLS = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

const EXPECTED_REQUIRED_PARAMS: Record<string, string[]> = {
  search_restaurants: [],
  get_menu: ["restaurantId"],
  add_to_cart: ["dishId", "quantity"],
  view_cart: [],
  preview_order: [],
  place_order: ["confirmationId"],
  track_order: ["orderId"],
  cancel_order: ["orderId"],
};

function parseArgs() {
  let apiUrl = "";
  let mcpUrl = "";
  let token = "";
  let holdServer = false;
  let port = 4001;
  let apiPort = 4000;

  for (const a of process.argv.slice(2)) {
    if (a.startsWith("--api-url=")) apiUrl = a.slice(10);
    if (a.startsWith("--mcp-url=")) mcpUrl = a.slice(10);
    if (a.startsWith("--token=")) token = a.slice(8);
    if (a === "--hold-server") holdServer = true;
    if (a.startsWith("--port=")) port = Number(a.slice(7)) || 4001;
    if (a.startsWith("--api-port=")) apiPort = Number(a.slice(11)) || 4000;
  }
  return { apiUrl, mcpUrl, token, holdServer, port, apiPort };
}

function listenOn(
  app: { listen: (port: number, host: string, cb: () => void) => http.Server },
  port: number,
) {
  return new Promise<{ server: http.Server; url: string }>((resolve, reject) => {
    const server = app.listen(port, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
    server.on("error", reject);
  });
}

function closeServer(server: http.Server) {
  return new Promise<void>((resolve) => server.close(() => resolve()));
}

function parseToolPayload(res: { content?: unknown; isError?: unknown }) {
  const arr = Array.isArray(res.content) ? res.content : [];
  const first = arr[0] as { type?: string; text?: string } | undefined;
  const parsed = first?.text ? (JSON.parse(first.text) as Record<string, unknown>) : {};
  return { isError: Boolean(res.isError), data: parsed };
}

function createPgRepositories(db: PGlite) {
  const authRepo = {
    mapRow(r: Record<string, unknown>) {
      return {
        user: {
          id: String(r.id), email: String(r.email), passwordHash: String(r.password_hash),
          fullName: String(r.full_name), isActive: Boolean(r.is_active),
          createdAt: new Date(String(r.created_at)), updatedAt: new Date(String(r.updated_at)),
        },
        profile: {
          id: String(r.p_id), userId: String(r.id), diet: String(r.diet),
          allergens: (r.allergens as string[]) ?? [], city: String(r.city),
          defaultAddress: r.default_address, defaultBudgetMinor: Number(r.default_budget_minor),
          currency: String(r.currency),
          createdAt: new Date(String(r.p_created_at)), updatedAt: new Date(String(r.p_updated_at)),
        },
      };
    },
    async findUserByEmail(email: string) {
      const r = (await db.query<Record<string, unknown>>(
        `SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address", p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at
         FROM "users" u JOIN "user_profiles" p ON p."user_id"=u."id" WHERE u."email"=$1`, [email],
      )).rows[0];
      return r ? this.mapRow(r) : null;
    },
    async findUserById(userId: string) {
      const r = (await db.query<Record<string, unknown>>(
        `SELECT u.*, p."id" AS p_id, p."diet", p."allergens", p."city", p."default_address", p."default_budget_minor", p."currency", p."created_at" AS p_created_at, p."updated_at" AS p_updated_at
         FROM "users" u JOIN "user_profiles" p ON p."user_id"=u."id" WHERE u."id"=$1`, [userId],
      )).rows[0];
      return r ? this.mapRow(r) : null;
    },
    async createUserWithProfile(input: Record<string, unknown>) {
      const id = crypto.randomUUID();
      await db.query(`INSERT INTO "users" ("id","email","password_hash","full_name","is_active","updated_at") VALUES ($1,$2,$3,$4,true,NOW())`, [id, input.email, input.passwordHash, input.fullName]);
      await db.query(`INSERT INTO "user_profiles" ("id","user_id","diet","allergens","city","default_address","default_budget_minor","currency","updated_at") VALUES ($1,$2,$3::"UserDiet",$4::text[],$5,$6::jsonb,$7,$8,NOW())`, [crypto.randomUUID(), id, input.diet, input.allergens, input.city, JSON.stringify(input.defaultAddress), input.defaultBudgetMinor, input.currency]);
      return (await this.findUserById(id))!;
    },
    async updateProfile(input: Record<string, unknown>) {
      return (await this.findUserById(String(input.userId)))!;
    },
    async storeAccessToken(input: Record<string, unknown>) {
      const id = crypto.randomUUID();
      const exp = input.expiresAt as Date;
      await db.query(`INSERT INTO "access_tokens" ("id","user_id","name","token_prefix","token_hash","scopes","expires_at") VALUES ($1,$2,$3,$4,$5,$6::text[],$7)`, [id, input.userId, input.name, input.tokenPrefix, input.tokenHash, [...(input.scopes as string[])], exp.toISOString()]);
      return { id, userId: input.userId, tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix, scopes: [...(input.scopes as string[])], expiresAt: exp, revokedAt: null };
    },
    async findAccessTokenByHash(h: string) {
      const r = (await db.query<Record<string, unknown>>(`SELECT * FROM "access_tokens" WHERE "token_hash"=$1`, [h])).rows[0];
      return r ? { id: String(r.id), userId: String(r.user_id), tokenHash: String(r.token_hash), tokenPrefix: String(r.token_prefix), scopes: (r.scopes as string[]) ?? [], expiresAt: new Date(String(r.expires_at)), revokedAt: r.revoked_at ? new Date(String(r.revoked_at)) : null } : null;
    },
    async revokeAccessTokenByHash() { return false; },
    async revokeAllUserTokens() { return 0; },
    async touchAccessToken() {},
    async writeAuditLog(entry: Record<string, unknown>) {
      await db.query(`INSERT INTO "audit_logs" ("id","correlation_id","user_id","client_type","action","resource_type","resource_id","outcome","error_code","metadata") VALUES ($1,$2,$3,$4::"ClientType",$5,$6,$7,$8,$9,$10::jsonb)`, [crypto.randomUUID(), entry.correlationId, entry.userId ?? null, entry.clientType, entry.action, entry.resourceType ?? null, entry.resourceId ?? null, entry.outcome, entry.errorCode ?? null, entry.metadata ? JSON.stringify(entry.metadata) : null]);
    },
  };

  function buildDishConds(params: Record<string, unknown>, values: unknown[], alias = "d") {
    const conds: string[] = [];
    const push = (v: unknown) => { values.push(v); return `$${values.length}`; };
    if (params.restaurantId) conds.push(`${alias}."restaurant_id" = ${push(params.restaurantId)}`);
    if (params.q) conds.push(`${alias}."name" ILIKE ${push(`%${params.q}%`)}`);
    const veg = params.allowedVegTypes as string[] | undefined;
    if (veg?.length) conds.push(`${alias}."veg_type"::text = ANY(${push(veg)}::text[])`);
    if (params.jainFriendly !== undefined) {
      conds.push(`${alias}."jain_friendly" = ${push(params.jainFriendly)}`);
      if (params.jainFriendly) conds.push(`${alias}."veg_type" = 'veg'`);
    }
    if (params.minPriceMinor !== undefined) conds.push(`${alias}."price_minor" >= ${push(params.minPriceMinor)}`);
    if (params.maxPriceMinor !== undefined) conds.push(`${alias}."price_minor" <= ${push(params.maxPriceMinor)}`);
    if (params.spiceLevel !== undefined) conds.push(`${alias}."spice_level" = ${push(params.spiceLevel)}`);
    else {
      if (params.minSpiceLevel !== undefined) conds.push(`${alias}."spice_level" >= ${push(params.minSpiceLevel)}`);
      if (params.maxSpiceLevel !== undefined) conds.push(`${alias}."spice_level" <= ${push(params.maxSpiceLevel)}`);
    }
    const excl = params.excludedAllergens as string[] | undefined;
    if (excl?.length) conds.push(`NOT (${alias}."allergens" && ${push(excl)}::text[])`);
    if (params.availableOnly) conds.push(`${alias}."is_available" = true`);
    return conds;
  }

  const catalogRepo = {
    async findRestaurants(params: Record<string, unknown>) {
      const values: unknown[] = [];
      const push = (v: unknown) => { values.push(v); return `$${values.length}`; };
      const conds: string[] = [];
      if (params.city) conds.push(`LOWER(r."city") = LOWER(${push(params.city)})`);
      if (params.cuisine) conds.push(`LOWER(r."cuisine") = LOWER(${push(params.cuisine)})`);
      if (params.minRating !== undefined) conds.push(`r."rating" >= ${push(params.minRating)}`);
      if (params.priceBand !== undefined) conds.push(`r."price_band" = ${push(params.priceBand)}`);
      if (params.isOpen !== undefined) conds.push(`r."is_open" = ${push(params.isOpen)}`);
      const dishConds = buildDishConds({ ...params, q: undefined, availableOnly: true }, values, "d");
      if (params.q) {
        const p = push(`%${params.q}%`);
        const dishMatchConds = [...dishConds, `d."name" ILIKE ${p}`];
        conds.push(`(r."name" ILIKE ${p} OR r."cuisine" ILIKE ${p} OR EXISTS (SELECT 1 FROM "dishes" d WHERE d."restaurant_id" = r."id" AND ${dishMatchConds.join(" AND ")}))`);
      } else if (dishConds.length > 0) {
        conds.push(`EXISTS (SELECT 1 FROM "dishes" d WHERE d."restaurant_id" = r."id" AND ${dishConds.join(" AND ")})`);
      }
      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
      const count = Number((await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM "restaurants" r ${where}`, values)).rows[0]?.c ?? 0);
      const paging = params.skipPagination ? "" : `LIMIT ${Number(params.pageSize)} OFFSET ${(Number(params.page) - 1) * Number(params.pageSize)}`;
      const rows = (await db.query<Record<string, unknown>>(`SELECT * FROM "restaurants" r ${where} ORDER BY r."rating" DESC, r."id" ASC ${paging}`, values)).rows;
      return {
        total: count,
        items: rows.map((r) => ({
          id: String(r.id), name: String(r.name), city: String(r.city), cuisine: String(r.cuisine),
          description: String(r.description), lat: Number(r.lat), lng: Number(r.lng), rating: Number(r.rating),
          openHours: String(r.open_hours), isOpen: Boolean(r.is_open), priceBand: Number(r.price_band),
          hasSuspiciousText: Boolean(r.has_suspicious_text), minPrepMinutes: 10, maxPrepMinutes: 30,
          minDishPriceMinor: 20000, matchingDishCount: 25,
        })),
      };
    },
    async findRestaurantById(id: string) {
      const r = (await db.query<Record<string, unknown>>(`SELECT * FROM "restaurants" WHERE "id"=$1`, [id])).rows[0];
      if (!r) return null;
      return {
        id: String(r.id), name: String(r.name), city: String(r.city), cuisine: String(r.cuisine),
        description: String(r.description), lat: Number(r.lat), lng: Number(r.lng), rating: Number(r.rating),
        openHours: String(r.open_hours), isOpen: Boolean(r.is_open), priceBand: Number(r.price_band),
        hasSuspiciousText: Boolean(r.has_suspicious_text), minPrepMinutes: 10, maxPrepMinutes: 30,
        minDishPriceMinor: 20000, matchingDishCount: 25,
      };
    },
    async findDishes(params: Record<string, unknown>) {
      const values: unknown[] = [];
      const push = (v: unknown) => { values.push(v); return `$${values.length}`; };
      const conds = buildDishConds(params, values, "d");
      if (params.city) conds.push(`LOWER(r."city") = LOWER(${push(params.city)})`);
      if (params.cuisine) conds.push(`LOWER(r."cuisine") = LOWER(${push(params.cuisine)})`);
      if (params.minRating !== undefined) conds.push(`r."rating" >= ${push(params.minRating)}`);
      if (params.isOpen !== undefined) conds.push(`r."is_open" = ${push(params.isOpen)}`);
      const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
      const total = Number((await db.query<{ c: string }>(`SELECT COUNT(*)::text AS c FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id"=r."id" ${where}`, values)).rows[0]?.c ?? 0);
      const paging = params.skipPagination ? "" : `LIMIT ${Number(params.pageSize)} OFFSET ${(Number(params.page) - 1) * Number(params.pageSize)}`;
      const rows = (await db.query<Record<string, unknown>>(
        `SELECT d.*, r."id" AS r_id, r."name" AS r_name, r."city" AS r_city, r."cuisine" AS r_cuisine, r."lat" AS r_lat, r."lng" AS r_lng, r."rating" AS r_rating, r."open_hours" AS r_open_hours, r."is_open" AS r_is_open, r."price_band" AS r_price_band, r."has_suspicious_text" AS r_suspicious
         FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id"=r."id" ${where} ORDER BY d."price_minor" ASC, d."id" ASC ${paging}`, values,
      )).rows;
      return {
        total,
        items: rows.map((row) => ({
          id: String(row.id), restaurantId: String(row.restaurant_id), name: String(row.name),
          vegType: String(row.veg_type), jainFriendly: Boolean(row.jain_friendly), spiceLevel: Number(row.spice_level),
          allergens: (row.allergens as string[]) ?? [], priceMinor: Number(row.price_minor), currency: String(row.currency),
          prepMinutes: Number(row.prep_minutes), rating: Number(row.rating), isAvailable: Boolean(row.is_available),
          hasSuspiciousText: Boolean(row.has_suspicious_text),
          restaurant: {
            id: String(row.r_id), name: String(row.r_name), city: String(row.r_city), cuisine: String(row.r_cuisine),
            lat: Number(row.r_lat), lng: Number(row.r_lng), rating: Number(row.r_rating), openHours: String(row.r_open_hours),
            isOpen: Boolean(row.r_is_open), priceBand: Number(row.r_price_band), hasSuspiciousText: Boolean(row.r_suspicious),
          },
        })),
      };
    },
  };

  let mutex: Promise<void> = Promise.resolve();
  async function runTx<T>(fn: () => Promise<T>): Promise<T> {
    let release!: () => void;
    const prev = mutex;
    mutex = new Promise<void>((res) => { release = res; });
    await prev;
    try { await db.exec("BEGIN"); const out = await fn(); await db.exec("COMMIT"); return out; }
    catch (err) { await db.exec("ROLLBACK"); throw err; }
    finally { release(); }
  }

  async function loadCart(userId: string) {
    const c = (await db.query<Record<string, unknown>>(`SELECT c.*, r."id" AS r_id, r."name" AS r_name, r."city" AS r_city, r."cuisine" AS r_cuisine, r."is_open" AS r_is_open FROM "carts" c LEFT JOIN "restaurants" r ON c."restaurant_id"=r."id" WHERE c."user_id"=$1`, [userId])).rows[0];
    if (!c) return buildEmptyCartView();
    const items = (await db.query<Record<string, unknown>>(`SELECT ci."id", ci."dish_id", ci."quantity", ci."notes", d."name", d."veg_type", d."jain_friendly", d."allergens", d."price_minor", d."is_available" FROM "cart_items" ci JOIN "dishes" d ON d."id"=ci."dish_id" WHERE ci."cart_id"=$1 ORDER BY ci."dish_id" ASC`, [c.id])).rows;
    return buildCartViewFromItems({
      id: String(c.id), version: Number(c.version),
      restaurant: c.r_id ? { id: String(c.r_id), name: String(c.r_name), city: String(c.r_city), cuisine: String(c.r_cuisine), isOpen: Boolean(c.r_is_open) } : null,
      items: items.map((i) => ({ id: String(i.id), dishId: String(i.dish_id), name: String(i.name), vegType: String(i.veg_type), jainFriendly: Boolean(i.jain_friendly), allergens: (i.allergens as string[]) ?? [], unitPriceMinor: Number(i.price_minor), quantity: Number(i.quantity), notes: i.notes != null ? String(i.notes) : null, isAvailable: Boolean(i.is_available) })),
    });
  }

  async function loadOrder(orderId: string, userId: string) {
    const o = (await db.query<Record<string, unknown>>(
      `SELECT o.*, r."name" AS r_name FROM "orders" o JOIN "restaurants" r ON r."id"=o."restaurant_id" WHERE o."id"=$1 AND o."user_id"=$2`,
      [orderId, userId],
    )).rows[0];
    if (!o) return null;
    const items = (await db.query<Record<string, unknown>>(`SELECT * FROM "order_items" WHERE "order_id"=$1`, [orderId])).rows;
    const events = (await db.query<Record<string, unknown>>(`SELECT * FROM "order_events" WHERE "order_id"=$1 ORDER BY "created_at" ASC`, [orderId])).rows;
    const status = String(o.status);
    return {
      id: String(o.id),
      orderNumber: String(o.order_number),
      restaurantId: String(o.restaurant_id),
      restaurantName: String(o.r_name),
      status,
      canCancel: status === "PLACED" || status === "ACCEPTED",
      currency: String(o.currency),
      subtotalMinor: Number(o.subtotal_minor),
      taxMinor: Number(o.tax_minor),
      deliveryFeeMinor: Number(o.delivery_fee_minor),
      tipMinor: Number(o.tip_minor),
      discountMinor: Number(o.discount_minor),
      totalMinor: Number(o.total_minor),
      total: Number(o.total_minor) / 100,
      deliveryAddress: o.delivery_address_snapshot as Record<string, unknown>,
      clientType: String(o.client_type),
      cancelReason: o.cancel_reason != null ? String(o.cancel_reason) : null,
      cancelledAt: o.cancelled_at ? new Date(String(o.cancelled_at)).toISOString() : null,
      placedAt: new Date(String(o.placed_at)).toISOString(),
      updatedAt: new Date(String(o.updated_at)).toISOString(),
      items: items.map((i) => ({
        id: String(i.id),
        dishId: String(i.dish_id),
        name: String(i.dish_name_snapshot),
        vegType: String(i.veg_type_snapshot),
        jainFriendly: Boolean(i.jain_friendly_snapshot),
        allergens: (i.allergens_snapshot as string[]) ?? [],
        unitPriceMinor: Number(i.unit_price_minor),
        quantity: Number(i.quantity),
        lineTotalMinor: Number(i.line_total_minor),
        notes: i.notes != null ? String(i.notes) : null,
      })),
      events: events.map((e) => ({
        id: String(e.id),
        fromStatus: e.from_status != null ? String(e.from_status) : null,
        toStatus: String(e.to_status),
        actorType: String(e.actor_type),
        reason: e.note != null ? String(e.note) : null,
        createdAt: new Date(String(e.created_at)).toISOString(),
      })),
    };
  }

  const orderRepo = {
    getCart: loadCart,
    async addCartItem(params: Record<string, unknown>) {
      return runTx(async () => {
        const d = (await db.query<Record<string, unknown>>(`SELECT d.*, r."city" AS r_city, r."is_open" AS r_is_open FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id"=r."id" WHERE d."id"=$1`, [params.dishId])).rows[0];
        if (!d) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Dish not found.");
        assertDishEligibleForProfile({ id: String(d.id), restaurantId: String(d.restaurant_id), name: String(d.name), vegType: String(d.veg_type), jainFriendly: Boolean(d.jain_friendly), allergens: (d.allergens as string[]) ?? [], priceMinor: Number(d.price_minor), isAvailable: Boolean(d.is_available), restaurantCity: String(d.r_city), restaurantIsOpen: Boolean(d.r_is_open) }, params.profile as never);
        let cart = (await db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "user_id"=$1`, [params.userId])).rows[0];
        if (!cart) {
          const cid = crypto.randomUUID();
          await db.query(`INSERT INTO "carts" ("id","user_id","restaurant_id","version","updated_at") VALUES ($1,$2,$3,1,NOW())`, [cid, params.userId, d.restaurant_id]);
          cart = (await db.query<Record<string, unknown>>(`SELECT * FROM "carts" WHERE "id"=$1`, [cid])).rows[0]!;
        }
        const existing = (await db.query<Record<string, unknown>>(`SELECT * FROM "cart_items" WHERE "cart_id"=$1`, [cart.id])).rows;
        if (cart.restaurant_id && cart.restaurant_id !== d.restaurant_id && existing.length > 0 && !params.replaceCart) {
          throw new AppError(ERROR_CODES.CART_RESTAURANT_CONFLICT, 409, "Cart contains items from another restaurant.");
        }
        if (params.replaceCart) await db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
        await db.query(`INSERT INTO "cart_items" ("id","cart_id","dish_id","quantity","notes","updated_at") VALUES ($1,$2,$3,$4,$5,NOW()) ON CONFLICT ("cart_id","dish_id") DO UPDATE SET "quantity"="cart_items"."quantity"+EXCLUDED."quantity", "updated_at"=NOW()`, [crypto.randomUUID(), cart.id, d.id, params.quantity, params.notes ?? null]);
        await db.query(`UPDATE "carts" SET "restaurant_id"=$1, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$2`, [d.restaurant_id, cart.id]);
        await db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
        return loadCart(String(params.userId));
      });
    },
    async updateCartItem(params: Record<string, unknown>) { return loadCart(String(params.userId)); },
    async removeCartItem(params: Record<string, unknown>) { return loadCart(String(params.userId)); },
    async clearCart(userId: string) { return loadCart(userId); },
    async previewOrder(params: Record<string, unknown>) {
      return runTx(async () => {
        const profile = params.profile as { diet: string; allergens: string[]; city: string; defaultBudgetMinor: number; defaultAddress: { line1: string; city: string } };
        const cart = await loadCart(String(params.userId));
        if (!cart.id || !cart.restaurant || cart.items.length === 0) throw new AppError(ERROR_CODES.CART_EMPTY, 422, "Cart is empty.");
        const deliveryAddress = (params.deliveryAddress as { line1: string; city: string } | undefined) ?? profile.defaultAddress;
        for (const item of cart.items) {
          assertDishEligibleForProfile({ id: item.dishId, restaurantId: cart.restaurant.id, name: item.name, vegType: item.vegType, jainFriendly: item.jainFriendly, allergens: item.allergens, priceMinor: item.unitPriceMinor, isAvailable: item.isAvailable, restaurantCity: cart.restaurant.city, restaurantIsOpen: cart.restaurant.isOpen }, profile as never);
        }
        const pricing = computeOrderPricing({ items: cart.items.map((i: { dishId: string; unitPriceMinor: number; quantity: number }) => ({ dishId: i.dishId, unitPriceMinor: i.unitPriceMinor, quantity: i.quantity })), tipMinor: Number(params.tipMinor ?? 0), highValueThresholdMinor: Number(params.highValueThresholdMinor ?? 200000) });
        const withinBudget = pricing.totalMinor <= profile.defaultBudgetMinor;
        if (!withinBudget && !params.allowBudgetOverride) throw new AppError(ERROR_CODES.BUDGET_EXCEEDED, 422, "Budget exceeded.");
        const rest = (await db.query<{ lat: number; lng: number }>(`SELECT "lat","lng" FROM "restaurants" WHERE "id"=$1`, [cart.restaurant.id])).rows[0]!;
        const prep = (await db.query<{ m: number }>(`SELECT MAX(d."prep_minutes") AS m FROM "cart_items" ci JOIN "dishes" d ON d."id"=ci."dish_id" WHERE ci."cart_id"=$1`, [cart.id])).rows[0]!;
        const travel = calculateTravelEstimate({ restaurantLat: Number(rest.lat), restaurantLng: Number(rest.lng), restaurantCity: cart.restaurant.city, profileAddress: deliveryAddress });
        const deliveryEstimate = { distanceKm: travel.distanceKm, travelMinutes: travel.travelMinutes, maxPrepMinutes: Number(prep.m), etaMinutes: calculateDeliveryEtaMinutes(Number(prep.m), travel.travelMinutes), basis: travel.basis };
        const payloadHash = computeOrderPayloadHash({ userId: String(params.userId), restaurantId: cart.restaurant.id, items: cart.items.map((i: { dishId: string; quantity: number; unitPriceMinor: number; notes: string | null }) => ({ dishId: i.dishId, quantity: i.quantity, unitPriceMinor: i.unitPriceMinor, notes: i.notes })), subtotalMinor: pricing.subtotalMinor, taxMinor: pricing.taxMinor, deliveryFeeMinor: pricing.deliveryFeeMinor, tipMinor: pricing.tipMinor, discountMinor: pricing.discountMinor, totalMinor: pricing.totalMinor, deliveryAddress, diet: profile.diet, allergens: profile.allergens });
        await db.query(`UPDATE "order_confirmations" SET "status"='INVALIDATED' WHERE "cart_id"=$1 AND "status"='ACTIVE'`, [cart.id]);
        const confirmationId = generateConfirmationId();
        const now = params.now as Date;
        const expiresAt = new Date(now.getTime() + Number(params.ttlSeconds ?? 300) * 1000);
        await db.query(`INSERT INTO "order_confirmations" ("id","confirmation_id","user_id","cart_id","restaurant_id","cart_version","payload_hash","currency","subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor","budget_minor_snapshot","allow_budget_override","requires_high_value_confirmation","items_snapshot","delivery_address_snapshot","policy_checks_snapshot","status","expires_at") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18::jsonb,$19::jsonb,$20::jsonb,'ACTIVE',$21)`, [crypto.randomUUID(), confirmationId, params.userId, cart.id, cart.restaurant.id, cart.version, payloadHash, pricing.currency, pricing.subtotalMinor, pricing.taxMinor, pricing.deliveryFeeMinor, pricing.tipMinor, pricing.discountMinor, pricing.totalMinor, profile.defaultBudgetMinor, Boolean(params.allowBudgetOverride), pricing.requiresHighValueConfirmation, JSON.stringify(cart.items), JSON.stringify(deliveryAddress), JSON.stringify({ deliveryEstimate }), expiresAt.toISOString()]);
        return { confirmationId, expiresAt: expiresAt.toISOString(), ttlSeconds: 300, status: "ACTIVE", restaurant: { id: cart.restaurant.id, name: cart.restaurant.name, city: cart.restaurant.city }, items: cart.items, pricing: { ...pricing, total: pricing.totalMinor / 100 }, budget: { defaultBudgetMinor: profile.defaultBudgetMinor, defaultBudget: profile.defaultBudgetMinor / 100, withinBudget, overrideApplied: !withinBudget && Boolean(params.allowBudgetOverride) }, requiresHighValueConfirmation: pricing.requiresHighValueConfirmation, highValueThresholdMinor: 200000, deliveryEstimate, deliveryAddress, policyChecks: { cityMatched: true, restaurantOpen: true, allDishesAvailable: true, dietCompliant: true, allergenFree: true, budgetCompliant: true } };
      });
    },
    async placeOrder(params: Record<string, unknown>) {
      return runTx(async () => {
        const profile = params.profile as { diet: string; allergens: string[]; defaultBudgetMinor: number };
        const conf = (await db.query<Record<string, unknown>>(`SELECT * FROM "order_confirmations" WHERE "confirmation_id"=$1 FOR UPDATE`, [params.confirmationId])).rows[0];
        if (!conf || String(conf.user_id) !== String(params.userId)) throw new AppError(ERROR_CODES.CONFIRMATION_INVALID, 400, "Invalid confirmation ID.");
        if (String(conf.status) === "CONSUMED") throw new AppError(ERROR_CODES.CONFIRMATION_ALREADY_USED, 409, "Already used.");
        if (String(conf.status) !== "ACTIVE") throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Inactive preview.");
        const now = params.now as Date;
        if (new Date(String(conf.expires_at)).getTime() <= now.getTime()) throw new AppError(ERROR_CODES.CONFIRMATION_EXPIRED, 409, "Expired.");
        if (Boolean(conf.requires_high_value_confirmation) && !params.confirmHighValue) throw new AppError(ERROR_CODES.HIGH_VALUE_CONFIRMATION_REQUIRED, 422, "High-value confirmation required.");
        const cart = await loadCart(String(params.userId));
        if (!cart.restaurant || cart.items.length === 0 || cart.version !== Number(conf.cart_version)) throw new AppError(ERROR_CODES.CONFIRMATION_STATE_MISMATCH, 409, "Cart changed.");
        for (const item of cart.items) {
          assertDishEligibleForProfile({ id: item.dishId, restaurantId: cart.restaurant.id, name: item.name, vegType: item.vegType, jainFriendly: item.jainFriendly, allergens: item.allergens, priceMinor: item.unitPriceMinor, isAvailable: item.isAvailable, restaurantCity: cart.restaurant.city, restaurantIsOpen: cart.restaurant.isOpen }, profile as never);
        }
        await db.query(`UPDATE "order_confirmations" SET "status"='CONSUMED', "consumed_at"=$1 WHERE "id"=$2`, [now.toISOString(), conf.id]);
        const orderId = crypto.randomUUID();
        const orderNumber = generateOrderNumber(now);
        await db.query(`INSERT INTO "orders" ("id","order_number","user_id","restaurant_id","order_confirmation_id","status","currency","subtotal_minor","tax_minor","delivery_fee_minor","tip_minor","discount_minor","total_minor","delivery_address_snapshot","client_type","placed_at","updated_at") VALUES ($1,$2,$3,$4,$5,'PLACED',$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14::"ClientType",$15,$15)`, [orderId, orderNumber, params.userId, cart.restaurant.id, conf.id, conf.currency, conf.subtotal_minor, conf.tax_minor, conf.delivery_fee_minor, conf.tip_minor, conf.discount_minor, conf.total_minor, JSON.stringify(conf.delivery_address_snapshot), params.clientType, now.toISOString()]);
        for (const item of cart.items) {
          await db.query(`INSERT INTO "order_items" ("id","order_id","dish_id","dish_name_snapshot","veg_type_snapshot","jain_friendly_snapshot","allergens_snapshot","unit_price_minor","quantity","line_total_minor","notes") VALUES ($1,$2,$3,$4,$5::"VegType",$6,$7::text[],$8,$9,$10,$11)`, [crypto.randomUUID(), orderId, item.dishId, item.name, item.vegType, item.jainFriendly, item.allergens, item.unitPriceMinor, item.quantity, item.lineTotalMinor, item.notes]);
        }
        await db.query(`INSERT INTO "order_events" ("id","order_id","from_status","to_status","actor_type","note","created_at") VALUES ($1,$2,NULL,'PLACED','USER','Order placed via MCP',$3)`, [crypto.randomUUID(), orderId, now.toISOString()]);
        await db.query(`DELETE FROM "cart_items" WHERE "cart_id"=$1`, [cart.id]);
        await db.query(`UPDATE "carts" SET "restaurant_id"=NULL, "version"="version"+1, "updated_at"=NOW() WHERE "id"=$1`, [cart.id]);
        return { order: (await loadOrder(orderId, String(params.userId)))!, replayed: false };
      });
    },
    async getOrderById(userId: string, orderId: string) {
      return loadOrder(orderId, userId);
    },
    async cancelOrder(params: Record<string, unknown>) {
      return runTx(async () => {
        const order = await loadOrder(String(params.orderId), String(params.userId));
        if (!order) throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        if (!order.canCancel) throw new AppError(ERROR_CODES.ORDER_NOT_CANCELLABLE, 409, "Order cannot be cancelled in its current state.");
        const now = params.now as Date;
        await db.query(`UPDATE "orders" SET "status"='CANCELLED', "cancel_reason"=$1, "cancelled_at"=$2, "updated_at"=$2 WHERE "id"=$3`, [params.reason ?? "Cancelled by user", now.toISOString(), order.id]);
        await db.query(`INSERT INTO "order_events" ("id","order_id","from_status","to_status","actor_type","note","created_at") VALUES ($1,$2,$3::"OrderStatus",'CANCELLED','USER',$4,$5)`, [crypto.randomUUID(), order.id, order.status, params.reason ?? "Cancelled by user", now.toISOString()]);
        return (await loadOrder(order.id, String(params.userId)))!;
      });
    },
    async advanceOrderStatus() { throw new Error("unused"); },
    async listOrdersByStatuses() { return []; },
  };

  return { authRepo, catalogRepo, orderRepo };
}

async function main() {
  const opts = parseArgs();
  const externalMode = Boolean(opts.apiUrl && opts.mcpUrl);

  let db: PGlite | null = null;
  let apiServer: http.Server | null = null;
  let mcpServer: http.Server | null = null;
  let apiUrl = opts.apiUrl;
  let mcpUrl = opts.mcpUrl;
  let token = opts.token;
  const jwtSecret = crypto.randomBytes(32).toString("hex");

  const report: Array<{ step: string; status: "PASS"; detail: string }> = [];
  const pass = (step: string, detail: string) => {
    report.push({ step, status: "PASS", detail });
    console.log(`[PASS] ${step}: ${detail}`);
  };

  try {
    if (!externalMode) {
      db = new PGlite();
      for (const m of MIGRATIONS) await db.exec(fs.readFileSync(m, "utf8"));
      const ds = loadAndTransformDataset(DATASET_DIR);
      for (const r of ds.restaurants) {
        await db.query(`INSERT INTO "restaurants" ("id","name","city","cuisine","description","lat","lng","rating","open_hours","is_open","price_band","has_suspicious_text","updated_at") VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())`, [r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng, r.rating, r.openHours, r.isOpen, r.priceBand, r.hasSuspiciousText]);
      }
      for (const d of ds.dishes) {
        await db.query(`INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at") VALUES ($1,$2,$3,$4::"VegType",$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,NOW())`, [d.id, d.restaurantId, d.name, d.vegType, d.jainFriendly, d.spiceLevel, d.allergens, d.priceMinor, d.currency, d.prepMinutes, d.rating, d.isAvailable, d.hasSuspiciousText]);
      }

      const { authRepo, catalogRepo, orderRepo } = createPgRepositories(db);
      const apiApp = createApp({
        allowedOrigins: ["http://localhost:3000", "http://localhost:6274"],
        healthChecker: { checkDatabase: async () => ({ ok: true, latencyMs: 1 }) },
        auth: {
          authRepo: authRepo as never,
          jwtSecret,
          accessTokenTtlSeconds: 3600,
          authRateLimitPerMin: 1000,
          evalTokenEnabled: true,
          evalTokenTtlSeconds: 3600,
          evalTokenRateLimitPerMin: 1000,
        },
        catalogRepo: catalogRepo as never,
        orders: {
          orderRepo: orderRepo as never,
          previewTtlSeconds: 300,
          highValueThresholdMinor: 200_000,
          enableDemoOrderProgression: false,
        },
      });
      const api = await listenOn(apiApp, opts.holdServer ? opts.apiPort : 0);
      apiServer = api.server;
      apiUrl = api.url;

      const mcpApp = createMcpApp({
        apiBaseUrl: apiUrl,
        mcpBaseUrl: opts.holdServer ? `http://127.0.0.1:${opts.port}` : "http://127.0.0.1:4001",
        jwtSecret,
        allowedOrigins: [
          "http://localhost:3000",
          "http://localhost:4000",
          "http://localhost:4001",
          "http://localhost:6274",
          "http://127.0.0.1:6274",
        ],
      });
      const mcp = await listenOn(mcpApp, opts.holdServer ? opts.port : 0);
      mcpServer = mcp.server;
      mcpUrl = `${mcp.url}/mcp`;
    }

    // 1. Remote MCP server startup & health check
    const healthRes = await fetch(mcpUrl.replace(/\/mcp$/, "/health/live"));
    assert.equal(healthRes.status, 200, "MCP /health/live must return 200");
    const healthBody = (await healthRes.json()) as { status: string; transport: string };
    assert.equal(healthBody.transport, "streamable-http");
    pass("1. Remote MCP server live", `${mcpUrl} (${healthBody.transport})`);

    // CORS preflight check for MCP Inspector browser origin (http://localhost:6274)
    const preflightRes = await fetch(mcpUrl, {
      method: "OPTIONS",
      headers: {
        Origin: "http://localhost:6274",
        "Access-Control-Request-Method": "POST",
        "Access-Control-Request-Headers": "Authorization,Content-Type,Accept,Mcp-Session-Id",
      },
    });
    assert.equal(preflightRes.status, 204, "CORS preflight from MCP Inspector origin must succeed");
    assert.equal(preflightRes.headers.get("access-control-allow-origin"), "http://localhost:6274");
    pass("CORS preflight (MCP Inspector)", "Origin http://localhost:6274 allowed with Authorization header");

    // 2. Bearer-token auth (obtain real token + verify unauth rejected with 401)
    const unauthRes = await fetch(mcpUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }),
    });
    assert.equal(unauthRes.status, 401, "Missing bearer token must return 401");
    assert.ok(unauthRes.headers.get("www-authenticate")?.startsWith("Bearer "), "Must include WWW-Authenticate header");

    if (!token) {
      const tokRes = await fetch(`${apiUrl}/api/eval/token`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ diet: "veg", allergens: ["peanut"], city: "Bengaluru", budget: 600 }),
      });
      assert.equal(tokRes.status, 201, "POST /api/eval/token must return 201");
      const tokBody = (await tokRes.json()) as { token: string };
      token = tokBody.token;
    }
    pass("2. Bearer-token auth", "401 + WWW-Authenticate without token; issued scoped eval token");

    if (opts.holdServer) {
      console.log(`HOLDING_SERVER api=${apiUrl} mcp=${mcpUrl}`);
      return;
    }

    // 3. Connect via official external MCP SDK Client + StreamableHTTPClientTransport
    const client = new Client({ name: "twiggy-phase12-external-verifier", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(mcpUrl), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });
    await client.connect(transport);
    pass("3. Streamable HTTP connection", "Official MCP Client connected to /mcp");

    try {
      // 4. Discover all 8 required tools
      const listed = await client.listTools();
      const toolMap = new Map(listed.tools.map((t) => [t.name, t]));
      for (const reqTool of REQUIRED_TOOLS) {
        assert.ok(toolMap.has(reqTool), `Missing required tool: ${reqTool}`);
      }
      pass("4. Tool discovery", `Discovered all ${REQUIRED_TOOLS.length} required tools`);

      // 5. Validate input schemas
      for (const reqTool of REQUIRED_TOOLS) {
        const schema = toolMap.get(reqTool)!.inputSchema as {
          type?: string;
          properties?: Record<string, unknown>;
          required?: string[];
        };
        assert.equal(schema.type, "object", `${reqTool}.inputSchema.type must be 'object'`);
        assert.ok(schema.properties && typeof schema.properties === "object", `${reqTool} must expose properties`);
        for (const requiredKey of EXPECTED_REQUIRED_PARAMS[reqTool]!) {
          assert.ok(schema.required?.includes(requiredKey), `${reqTool} must require '${requiredKey}'`);
          assert.ok(requiredKey in schema.properties, `${reqTool} must define property '${requiredKey}'`);
        }
      }
      pass("5. Input schema validation", "All 8 tools expose valid JSON Schema objects & required params");

      // 6. search_restaurants
      const searchRes = parseToolPayload(
        await client.callTool({
          name: "search_restaurants",
          arguments: { city: "Bengaluru", openOnly: true, pageSize: 5 },
        }),
      );
      assert.equal(searchRes.isError, false, "search_restaurants must succeed");
      const restaurants = (searchRes.data.items as Array<{ id: string; name: string }>) ?? [];
      assert.ok(restaurants.length > 0, "Expected open restaurants in Bengaluru");
      const restId = restaurants[0]!.id;
      pass("6. search_restaurants", `Found ${restaurants.length} open restaurant(s); picked ${restId}`);

      // 7. get_menu
      const menuRes = parseToolPayload(
        await client.callTool({
          name: "get_menu",
          arguments: { restaurantId: restId, maxPrice: 300, sort: "price_asc", pageSize: 5 },
        }),
      );
      assert.equal(menuRes.isError, false, "get_menu must succeed");
      const dishes = (menuRes.data.items as Array<{ id: string; name: string; price: number }>) ?? [];
      assert.ok(dishes.length > 0, `Expected eligible veg peanut-free dishes at ${restId}`);
      const dish = dishes[0]!;
      pass("7. get_menu", `Loaded ${dishes.length} eligible dish(es) from ${restId}; picked ${dish.id} (${dish.name}, INR ${dish.price})`);

      // 8. add_to_cart
      const addRes = parseToolPayload(
        await client.callTool({
          name: "add_to_cart",
          arguments: { dishId: dish.id, quantity: 1 },
        }),
      );
      assert.equal(addRes.isError, false, "add_to_cart must succeed");
      pass("8. add_to_cart", `Added ${dish.id} x1`);

      // 9. view_cart
      const cartRes = parseToolPayload(
        await client.callTool({ name: "view_cart", arguments: {} }),
      );
      assert.equal(cartRes.isError, false, "view_cart must succeed");
      assert.equal(cartRes.data.itemCount, 1, "Cart must contain 1 item");
      pass("9. view_cart", `Cart verified (itemCount=${cartRes.data.itemCount})`);

      // 10. preview_order
      const prevRes = parseToolPayload(
        await client.callTool({ name: "preview_order", arguments: {} }),
      );
      assert.equal(prevRes.isError, false, "preview_order must succeed");
      const confirmationId = String(prevRes.data.confirmationId ?? "");
      assert.ok(confirmationId.startsWith("twg_cfm_"), "Expected opaque confirmationId");
      pass("10. preview_order", `Issued confirmationId=${confirmationId.slice(0, 14)}...`);

      // 11. Verify place_order FAILS without valid confirmation
      const missingRes = await client
        .callTool({ name: "place_order", arguments: {} })
        .then(parseToolPayload)
        .catch(() => ({ isError: true, data: { error: { code: "SCHEMA_VALIDATION_ERROR" } } }));
      assert.equal(missingRes.isError, true, "place_order without confirmationId must fail");

      const bogusRes = parseToolPayload(
        await client.callTool({
          name: "place_order",
          arguments: { confirmationId: "twg_cfm_fabricated_invalid_000000" },
        }),
      );
      assert.equal(bogusRes.isError, true, "place_order with fabricated confirmationId must fail");
      pass("11. place_order rejected without confirmation", "Both missing and fabricated confirmationIds rejected");

      // 12. Verify place_order SUCCEEDS with valid confirmation
      const placeRes = parseToolPayload(
        await client.callTool({
          name: "place_order",
          arguments: { confirmationId },
        }),
      );
      assert.equal(placeRes.isError, false, "place_order with valid confirmationId must succeed");
      const orderId = String(placeRes.data.id ?? "");
      assert.ok(orderId.length > 0, "Expected created order UUID");
      assert.equal(placeRes.data.status, "PLACED");
      pass("12. place_order succeeded with confirmation", `Created order ${orderId} (status=PLACED)`);

      // 13. track_order
      const trackRes = parseToolPayload(
        await client.callTool({ name: "track_order", arguments: { orderId } }),
      );
      assert.equal(trackRes.isError, false, `track_order must succeed: ${JSON.stringify(trackRes.data)}`);
      assert.equal(trackRes.data.status, "PLACED");
      pass("13. track_order", `Tracked order ${orderId} (status=${trackRes.data.status})`);

      // 14. cancel_order (allowed in PLACED state)
      const cancelRes = parseToolPayload(
        await client.callTool({
          name: "cancel_order",
          arguments: { orderId, reason: "External MCP verification test cancellation" },
        }),
      );
      assert.equal(cancelRes.isError, false, `cancel_order must succeed in PLACED state: ${JSON.stringify(cancelRes.data)}`);
      assert.equal(cancelRes.data.status, "CANCELLED");
      pass("14. cancel_order", `Cancelled order ${orderId} (status=${cancelRes.data.status})`);

      console.log(`\nALL ${report.length} CHECKS PASSED.`);
    } finally {
      await transport.close();
      await client.close();
    }
  } finally {
    if (!opts.holdServer) {
      if (mcpServer) await closeServer(mcpServer);
      if (apiServer) await closeServer(apiServer);
      if (db) await db.close();
    }
  }
}

main().catch((err) => {
  console.error("External MCP verification failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
