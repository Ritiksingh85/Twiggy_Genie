import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import request from "supertest";
import { PGlite } from "@electric-sql/pglite";
import { loadAndTransformDataset } from "@twiggy/database";
import type { Scope, VegType } from "@twiggy/shared";
import { createApp } from "./app.js";
import type {
  CatalogRepository,
  DishQueryParams,
  DishWithRestaurantRow,
  RestaurantQueryParams,
  RestaurantRow,
} from "./commerce/catalog.repository.js";
import type {
  AccessTokenRecord,
  AuditLogInput,
  AuthRepository,
  CreateUserWithProfileInput,
  UpdateProfileInput,
  UserWithProfile,
} from "./auth/repository.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = path.resolve(__dirname, "../../../data/twiggy_genie_v1");
const MIGRATIONS = [
  path.resolve(__dirname, "../../../packages/database/prisma/migrations/20261224000000_init/migration.sql"),
  path.resolve(
    __dirname,
    "../../../packages/database/prisma/migrations/20261224010000_add_eggetarian_diet/migration.sql",
  ),
];
const TEST_SECRET = "catalog-test-jwt-secret-key-32-plus-chars!";

class PGliteCatalogRepository implements CatalogRepository {
  constructor(private readonly db: PGlite) {}

  private buildDishConditions(params: {
    q?: string;
    restaurantId?: string;
    allowedVegTypes?: VegType[];
    jainFriendly?: boolean;
    minPriceMinor?: number;
    maxPriceMinor?: number;
    spiceLevel?: number;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    excludedAllergens?: string[];
    availableOnly?: boolean;
  }, values: unknown[], alias = "d"): string[] {
    const conds: string[] = [];
    const push = (val: unknown) => {
      values.push(val);
      return `$${values.length}`;
    };

    if (params.restaurantId) conds.push(`${alias}."restaurant_id" = ${push(params.restaurantId)}`);
    if (params.q) conds.push(`${alias}."name" ILIKE ${push(`%${params.q}%`)}`);
    if (params.allowedVegTypes && params.allowedVegTypes.length > 0) {
      conds.push(`${alias}."veg_type"::text = ANY(${push(params.allowedVegTypes)}::text[])`);
    }
    if (params.jainFriendly !== undefined) {
      conds.push(`${alias}."jain_friendly" = ${push(params.jainFriendly)}`);
      if (params.jainFriendly) conds.push(`${alias}."veg_type" = 'veg'`);
    }
    if (params.minPriceMinor !== undefined) {
      conds.push(`${alias}."price_minor" >= ${push(params.minPriceMinor)}`);
    }
    if (params.maxPriceMinor !== undefined) {
      conds.push(`${alias}."price_minor" <= ${push(params.maxPriceMinor)}`);
    }
    if (params.spiceLevel !== undefined) {
      conds.push(`${alias}."spice_level" = ${push(params.spiceLevel)}`);
    } else {
      if (params.minSpiceLevel !== undefined) {
        conds.push(`${alias}."spice_level" >= ${push(params.minSpiceLevel)}`);
      }
      if (params.maxSpiceLevel !== undefined) {
        conds.push(`${alias}."spice_level" <= ${push(params.maxSpiceLevel)}`);
      }
    }
    if (params.excludedAllergens && params.excludedAllergens.length > 0) {
      conds.push(`NOT (${alias}."allergens" && ${push(params.excludedAllergens)}::text[])`);
    }
    if (params.availableOnly) conds.push(`${alias}."is_available" = true`);
    return conds;
  }

  async findRestaurants(params: RestaurantQueryParams) {
    const values: unknown[] = [];
    const push = (val: unknown) => {
      values.push(val);
      return `$${values.length}`;
    };
    const conds: string[] = [];
    if (params.city) conds.push(`LOWER(r."city") = LOWER(${push(params.city)})`);
    if (params.cuisine) conds.push(`LOWER(r."cuisine") = LOWER(${push(params.cuisine)})`);
    if (params.minRating !== undefined) conds.push(`r."rating" >= ${push(params.minRating)}`);
    if (params.priceBand !== undefined) conds.push(`r."price_band" = ${push(params.priceBand)}`);
    if (params.isOpen !== undefined) conds.push(`r."is_open" = ${push(params.isOpen)}`);
    if (params.q) {
      const p = push(`%${params.q}%`);
      conds.push(`(r."name" ILIKE ${p} OR r."cuisine" ILIKE ${p})`);
    }

    const dishConds = this.buildDishConditions(
      {
        allowedVegTypes: params.allowedVegTypes,
        jainFriendly: params.jainFriendly,
        minPriceMinor: params.minPriceMinor,
        maxPriceMinor: params.maxPriceMinor,
        excludedAllergens: params.excludedAllergens,
        availableOnly: true,
      },
      values,
      "d",
    );
    if (dishConds.length > 1) {
      conds.push(`EXISTS (SELECT 1 FROM "dishes" d WHERE d."restaurant_id" = r."id" AND ${dishConds.join(" AND ")})`);
    }
    const whereSql = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

    const orderSql =
      params.sort === "rating_asc"
        ? `r."rating" ASC, r."id" ASC`
        : params.sort === "name_asc"
          ? `r."name" ASC, r."id" ASC`
          : params.sort === "price_band_asc"
            ? `r."price_band" ASC, r."rating" DESC, r."id" ASC`
            : params.sort === "price_band_desc"
              ? `r."price_band" DESC, r."rating" DESC, r."id" ASC`
              : `r."rating" DESC, r."id" ASC`;

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "restaurants" r ${whereSql}`,
      values,
    );
    const total = Number(countRes.rows[0]?.count ?? 0);

    const pagingSql = params.skipPagination
      ? ""
      : `LIMIT ${params.pageSize} OFFSET ${(params.page - 1) * params.pageSize}`;

    const aggDishValues: unknown[] = [];
    const aggDishConds = this.buildDishConditions(
      {
        allowedVegTypes: params.allowedVegTypes,
        jainFriendly: params.jainFriendly,
        minPriceMinor: params.minPriceMinor,
        maxPriceMinor: params.maxPriceMinor,
        excludedAllergens: params.excludedAllergens,
        availableOnly: true,
      },
      aggDishValues,
      "d2",
    );
    const aggWhere = aggDishConds.join(" AND ");

    const rowsRes = await this.db.query<Record<string, unknown>>(
      `SELECT r."id", r."name", r."city", r."cuisine", r."description", r."lat", r."lng",
              r."rating", r."open_hours", r."is_open", r."price_band", r."has_suspicious_text"
       FROM "restaurants" r ${whereSql} ORDER BY ${orderSql} ${pagingSql}`,
      values,
    );

    const ids = rowsRes.rows.map((r) => String(r.id));
    const aggMap = new Map<string, { minPrep: number; maxPrep: number; minPrice: number; cnt: number }>();
    if (ids.length > 0) {
      aggDishValues.push(ids);
      const aggRes = await this.db.query<{
        restaurant_id: string;
        min_prep: number;
        max_prep: number;
        min_price: number;
        cnt: string;
      }>(
        `SELECT d2."restaurant_id",
                MIN(d2."prep_minutes") AS min_prep,
                MAX(d2."prep_minutes") AS max_prep,
                MIN(d2."price_minor") AS min_price,
                COUNT(*)::text AS cnt
         FROM "dishes" d2
         WHERE ${aggWhere} AND d2."restaurant_id" = ANY($${aggDishValues.length}::text[])
         GROUP BY d2."restaurant_id"`,
        aggDishValues,
      );
      for (const a of aggRes.rows) {
        aggMap.set(a.restaurant_id, {
          minPrep: Number(a.min_prep),
          maxPrep: Number(a.max_prep),
          minPrice: Number(a.min_price),
          cnt: Number(a.cnt),
        });
      }
    }

    const items: RestaurantRow[] = rowsRes.rows.map((r) => {
      const agg = aggMap.get(String(r.id));
      return {
        id: String(r.id),
        name: String(r.name),
        city: String(r.city),
        cuisine: String(r.cuisine),
        description: String(r.description),
        lat: Number(r.lat),
        lng: Number(r.lng),
        rating: Number(r.rating),
        openHours: String(r.open_hours),
        isOpen: Boolean(r.is_open),
        priceBand: Number(r.price_band),
        hasSuspiciousText: Boolean(r.has_suspicious_text),
        minPrepMinutes: agg?.minPrep ?? null,
        maxPrepMinutes: agg?.maxPrep ?? null,
        minDishPriceMinor: agg?.minPrice ?? null,
        matchingDishCount: agg?.cnt ?? 0,
      };
    });

    return { items, total };
  }

  async findRestaurantById(id: string): Promise<RestaurantRow | null> {
    const res = await this.db.query<Record<string, unknown>>(
      `SELECT r.*,
              (SELECT MIN(d."prep_minutes") FROM "dishes" d WHERE d."restaurant_id" = r."id") AS min_prep,
              (SELECT MAX(d."prep_minutes") FROM "dishes" d WHERE d."restaurant_id" = r."id") AS max_prep,
              (SELECT MIN(d."price_minor") FROM "dishes" d WHERE d."restaurant_id" = r."id") AS min_price,
              (SELECT COUNT(*)::int FROM "dishes" d WHERE d."restaurant_id" = r."id") AS cnt
       FROM "restaurants" r WHERE r."id" = $1`,
      [id],
    );
    const r = res.rows[0];
    if (!r) return null;
    return {
      id: String(r.id),
      name: String(r.name),
      city: String(r.city),
      cuisine: String(r.cuisine),
      description: String(r.description),
      lat: Number(r.lat),
      lng: Number(r.lng),
      rating: Number(r.rating),
      openHours: String(r.open_hours),
      isOpen: Boolean(r.is_open),
      priceBand: Number(r.price_band),
      hasSuspiciousText: Boolean(r.has_suspicious_text),
      minPrepMinutes: r.min_prep != null ? Number(r.min_prep) : null,
      maxPrepMinutes: r.max_prep != null ? Number(r.max_prep) : null,
      minDishPriceMinor: r.min_price != null ? Number(r.min_price) : null,
      matchingDishCount: Number(r.cnt ?? 0),
    };
  }

  async findDishes(params: DishQueryParams) {
    const values: unknown[] = [];
    const push = (val: unknown) => {
      values.push(val);
      return `$${values.length}`;
    };
    const conds = this.buildDishConditions(params, values, "d");
    if (params.city) conds.push(`LOWER(r."city") = LOWER(${push(params.city)})`);
    if (params.cuisine) conds.push(`LOWER(r."cuisine") = LOWER(${push(params.cuisine)})`);
    if (params.minRating !== undefined) conds.push(`r."rating" >= ${push(params.minRating)}`);
    if (params.isOpen !== undefined) conds.push(`r."is_open" = ${push(params.isOpen)}`);
    const whereSql = conds.length ? `WHERE ${conds.join(" AND ")}` : "";

    const orderSql =
      params.sort === "price_asc"
        ? `d."price_minor" ASC, d."id" ASC`
        : params.sort === "price_desc"
          ? `d."price_minor" DESC, d."id" ASC`
          : params.sort === "prep_asc"
            ? `d."prep_minutes" ASC, d."rating" DESC, d."id" ASC`
            : params.sort === "spice_asc"
              ? `d."spice_level" ASC, d."id" ASC`
              : params.sort === "spice_desc"
                ? `d."spice_level" DESC, d."id" ASC`
                : params.sort === "name_asc"
                  ? `d."name" ASC, d."id" ASC`
                  : `d."rating" DESC, d."id" ASC`;

    const countRes = await this.db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count
       FROM "dishes" d JOIN "restaurants" r ON d."restaurant_id" = r."id" ${whereSql}`,
      values,
    );
    const total = Number(countRes.rows[0]?.count ?? 0);

    const pagingSql = params.skipPagination
      ? ""
      : `LIMIT ${params.pageSize} OFFSET ${(params.page - 1) * params.pageSize}`;

    const rowsRes = await this.db.query<Record<string, unknown>>(
      `SELECT d."id", d."restaurant_id", d."name", d."veg_type", d."jain_friendly",
              d."spice_level", d."allergens", d."price_minor", d."currency",
              d."prep_minutes", d."rating", d."is_available", d."has_suspicious_text",
              r."id" AS r_id, r."name" AS r_name, r."city" AS r_city, r."cuisine" AS r_cuisine,
              r."lat" AS r_lat, r."lng" AS r_lng, r."rating" AS r_rating,
              r."open_hours" AS r_open_hours, r."is_open" AS r_is_open,
              r."price_band" AS r_price_band, r."has_suspicious_text" AS r_suspicious
       FROM "dishes" d
       JOIN "restaurants" r ON d."restaurant_id" = r."id"
       ${whereSql}
       ORDER BY ${orderSql} ${pagingSql}`,
      values,
    );

    const items: DishWithRestaurantRow[] = rowsRes.rows.map((row) => ({
      id: String(row.id),
      restaurantId: String(row.restaurant_id),
      name: String(row.name),
      vegType: String(row.veg_type) as VegType,
      jainFriendly: Boolean(row.jain_friendly),
      spiceLevel: Number(row.spice_level),
      allergens: (row.allergens as string[]) ?? [],
      priceMinor: Number(row.price_minor),
      currency: String(row.currency),
      prepMinutes: Number(row.prep_minutes),
      rating: Number(row.rating),
      isAvailable: Boolean(row.is_available),
      hasSuspiciousText: Boolean(row.has_suspicious_text),
      restaurant: {
        id: String(row.r_id),
        name: String(row.r_name),
        city: String(row.r_city),
        cuisine: String(row.r_cuisine),
        lat: Number(row.r_lat),
        lng: Number(row.r_lng),
        rating: Number(row.r_rating),
        openHours: String(row.r_open_hours),
        isOpen: Boolean(row.r_is_open),
        priceBand: Number(row.r_price_band),
        hasSuspiciousText: Boolean(row.r_suspicious),
      },
    }));

    return { items, total };
  }
}

class InMemoryAuthRepo implements AuthRepository {
  users = new Map<string, UserWithProfile>();
  emails = new Map<string, string>();
  tokens = new Map<string, AccessTokenRecord>();
  async findUserByEmail(email: string) {
    const id = this.emails.get(email);
    return id ? (this.users.get(id) ?? null) : null;
  }
  async findUserById(userId: string) {
    return this.users.get(userId) ?? null;
  }
  async createUserWithProfile(input: CreateUserWithProfileInput) {
    const now = new Date();
    const id = crypto.randomUUID();
    const rec: UserWithProfile = {
      user: { id, email: input.email, passwordHash: input.passwordHash, fullName: input.fullName, isActive: true, createdAt: now, updatedAt: now },
      profile: { id: crypto.randomUUID(), userId: id, diet: input.diet, allergens: [...input.allergens], city: input.city, defaultAddress: input.defaultAddress, defaultBudgetMinor: input.defaultBudgetMinor, currency: input.currency, createdAt: now, updatedAt: now },
    };
    this.users.set(id, rec);
    this.emails.set(input.email, id);
    return rec;
  }
  async updateProfile(input: UpdateProfileInput) {
    const u = this.users.get(input.userId)!;
    if (input.diet) u.profile.diet = input.diet;
    return u;
  }
  async storeAccessToken(input: { userId: string; name: string; tokenPrefix: string; tokenHash: string; scopes: readonly Scope[]; expiresAt: Date }) {
    const rec: AccessTokenRecord = { id: crypto.randomUUID(), userId: input.userId, tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix, scopes: [...input.scopes], expiresAt: input.expiresAt, revokedAt: null };
    this.tokens.set(input.tokenHash, rec);
    return rec;
  }
  async findAccessTokenByHash(h: string) {
    return this.tokens.get(h) ?? null;
  }
  async revokeAccessTokenByHash() { return false; }
  async revokeAllUserTokens() { return 0; }
  async touchAccessToken() {}
  async writeAuditLog(_entry: AuditLogInput) {}
}

describe("Phase 4: Twiggy Commerce Catalog API (real 120 restaurants / 3,000 dishes PostgreSQL)", () => {
  let db: PGlite;
  let app: ReturnType<typeof createApp>;

  async function mintEvalToken(body: { diet: string; allergens: string[]; city: string; budget: number }) {
    const res = await request(app).post("/api/eval/token").send(body);
    expect(res.status).toBe(201);
    return res.body.token as string;
  }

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

    app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: { checkDatabase: async () => ({ ok: true, latencyMs: 1 }) },
      auth: {
        authRepo: new InMemoryAuthRepo(),
        jwtSecret: TEST_SECRET,
        accessTokenTtlSeconds: 900,
        authRateLimitPerMin: 200,
        evalTokenEnabled: true,
        evalTokenTtlSeconds: 1800,
        evalTokenRateLimitPerMin: 200,
      },
      catalogRepo: new PGliteCatalogRepository(db),
    });
  });

  afterAll(async () => {
    await db.close();
  });

  it("enforces vegetarian diet and never lets query params relax profile diet", async () => {
    const token = await mintEvalToken({ diet: "veg", allergens: [], city: "Bengaluru", budget: 500 });
    const res = await request(app)
      .get("/api/dishes?diet=nonveg&pageSize=50")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.appliedFilters.diet).toBe("veg");
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const dish of res.body.items) {
      expect(dish.vegType).toBe("veg");
      expect(dish.restaurantCity).toBe("Bengaluru");
    }
  });

  it("enforces Jain suitability strictly using explicit dataset flags", async () => {
    const token = await mintEvalToken({ diet: "jain", allergens: [], city: "Mumbai", budget: 500 });
    const res = await request(app)
      .get("/api/dishes?diet=veg&pageSize=50")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.appliedFilters.diet).toBe("jain");
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const dish of res.body.items) {
      expect(dish.jainFriendly).toBe(true);
      expect(dish.vegType).toBe("veg");
    }
  });

  it("enforces eggetarian diet (allows veg and egg, blocks nonveg)", async () => {
    const token = await mintEvalToken({ diet: "eggetarian", allergens: [], city: "Delhi", budget: 600 });
    const res = await request(app)
      .get("/api/dishes?pageSize=50&sort=price_desc")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const dish of res.body.items) {
      expect(["veg", "egg"]).toContain(dish.vegType);
    }

    const eggRes = await request(app)
      .get("/api/dishes?q=Egg&pageSize=20")
      .set("Authorization", `Bearer ${token}`);
    expect(eggRes.body.items.some((d: { vegType: string }) => d.vegType === "egg")).toBe(true);
  });

  it("supports non-vegetarian diet returning all dish veg types", async () => {
    const token = await mintEvalToken({ diet: "nonveg", allergens: [], city: "Hyderabad", budget: 800 });
    const res = await request(app)
      .get("/api/dishes?q=Chicken&pageSize=20")
      .set("Authorization", `Bearer ${token}`);

    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    expect(res.body.items.every((d: { vegType: string }) => d.vegType === "nonveg")).toBe(true);
  });

  it("enforces tracked allergen exclusions and refuses to treat unknown allergens as safe", async () => {
    const peanutToken = await mintEvalToken({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 });
    const peanutRes = await request(app)
      .get("/api/dishes?q=Chikki&pageSize=20")
      .set("Authorization", `Bearer ${peanutToken}`);
    expect(peanutRes.status).toBe(200);
    expect(peanutRes.body.items).toEqual([]);

    const shellfishToken = await mintEvalToken({ diet: "nonveg", allergens: ["shellfish"], city: "Chennai", budget: 1000 });
    const prawnRes = await request(app)
      .get("/api/dishes?q=Prawn+Curry&pageSize=20")
      .set("Authorization", `Bearer ${shellfishToken}`);
    expect(prawnRes.status).toBe(200);
    expect(prawnRes.body.items).toEqual([]);

    const fishToken = await mintEvalToken({ diet: "nonveg", allergens: ["fish"], city: "Delhi", budget: 1000 });
    const fishRes = await request(app)
      .get("/api/dishes?q=Fish+Fry&pageSize=20")
      .set("Authorization", `Bearer ${fishToken}`);
    expect(fishRes.status).toBe(200);
    expect(fishRes.body.items).toEqual([]);
    expect(fishRes.body.allergenSafetyStatus).toBe("unknown_allergen_data");
    expect(fishRes.body.warnings[0].code).toBe("ALLERGEN_DATA_INCOMPLETE");

    const publicFish = await request(app).get("/api/dishes?city=all&q=Fish+Fry&pageSize=5");
    expect(publicFish.status).toBe(200);
    expect(publicFish.body.items.length).toBeGreaterThan(0);
    expect(publicFish.body.items[0].allergenTaxonomyComplete).toBe(false);
    expect(publicFish.body.items[0].allergenCaveats[0]).toMatch(/fish/i);
  });

  it("filters by price range, max budget, spice level, and rating deterministically", async () => {
    const res1 = await request(app).get(
      "/api/dishes?city=Bengaluru&diet=veg&minPrice=150&maxBudget=300&minSpiceLevel=3&openOnly=true&sort=price_asc&pageSize=20",
    );
    const res2 = await request(app).get(
      "/api/dishes?city=Bengaluru&diet=veg&minPrice=150&maxBudget=300&minSpiceLevel=3&openOnly=true&sort=price_asc&pageSize=20",
    );
    expect(res1.status).toBe(200);
    expect(res1.body.items.length).toBeGreaterThan(0);
    expect(res1.body.items.map((d: { id: string }) => d.id)).toEqual(
      res2.body.items.map((d: { id: string }) => d.id),
    );
    for (const d of res1.body.items) {
      expect(d.price).toBeGreaterThanOrEqual(150);
      expect(d.price).toBeLessThanOrEqual(300);
      expect(d.priceMinor).toBe(d.price * 100);
      expect(d.spiceLevel).toBeGreaterThanOrEqual(3);
      expect(d.restaurantIsOpen).toBe(true);
      expect(d.isOrderable).toBe(true);
    }

    const mild = await request(app).get("/api/dishes?city=Bengaluru&spiceLevel=0&pageSize=10");
    expect(mild.status).toBe(200);
    expect(mild.body.items.length).toBeGreaterThan(0);
    expect(mild.body.items.every((d: { spiceLevel: number }) => d.spiceLevel === 0)).toBe(true);
  });

  it("calculates delivery ETA using prep_minutes + Haversine travel model and filters by maxEtaMinutes", async () => {
    const res = await request(app).get(
      "/api/dishes?city=Bengaluru&userLat=12.9716&userLng=77.5946&maxEtaMinutes=30&sort=eta_asc&pageSize=20",
    );
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    let prevEta = 0;
    for (const d of res.body.items) {
      expect(d.deliveryEstimate.basis).toBe("user_coordinates");
      expect(d.deliveryEstimate.etaMinutes).toBe(d.prepMinutes + d.deliveryEstimate.travelMinutes);
      expect(d.deliveryEstimate.etaMinutes).toBeLessThanOrEqual(30);
      expect(d.deliveryEstimate.etaMinutes).toBeGreaterThanOrEqual(prevEta);
      prevEta = d.deliveryEstimate.etaMinutes;
    }
  });

  it("marks closed restaurants and their menu dishes as non-orderable and excludes them with openOnly=true", async () => {
    const closedRest = await request(app).get("/api/restaurants/R013");
    expect(closedRest.status).toBe(200);
    expect(closedRest.body.isOpen).toBe(false);
    expect(closedRest.body.isOrderable).toBe(false);
    expect(closedRest.body.unavailableReason).toBe("RESTAURANT_CLOSED");

    const closedMenu = await request(app).get("/api/restaurants/R013/menu?pageSize=5");
    expect(closedMenu.status).toBe(200);
    expect(closedMenu.body.restaurant.isOrderable).toBe(false);
    expect(closedMenu.body.items.length).toBe(5);
    for (const dish of closedMenu.body.items) {
      expect(dish.isOrderable).toBe(false);
      expect(dish.unavailableReason).toBe("RESTAURANT_CLOSED");
    }

    const openList = await request(app).get("/api/restaurants?city=all&openOnly=true&pageSize=50");
    expect(openList.status).toBe(200);
    expect(openList.body.pagination.total).toBe(111);
    expect(openList.body.items.every((r: { isOpen: boolean }) => r.isOpen)).toBe(true);
  });

  it("returns structured pagination, avoids leaking private user data, and handles errors cleanly", async () => {
    const r001Menu = await request(app).get("/api/restaurants/R001/menu?page=1&pageSize=5&sort=name_asc");
    expect(r001Menu.status).toBe(200);
    expect(r001Menu.body.restaurant.id).toBe("R001");
    expect(r001Menu.body.pagination.total).toBe(25);
    expect(r001Menu.body.items.length).toBe(5);
    expect(r001Menu.body.restaurant.descriptionTrustLevel).toBe("untrusted_vendor_data");

    const notFound = await request(app).get("/api/restaurants/R999");
    expect(notFound.status).toBe(404);
    expect(notFound.body.error.code).toBe("NOT_FOUND");

    const badRange = await request(app).get("/api/dishes?minPrice=500&maxPrice=100");
    expect(badRange.status).toBe(400);
    expect(badRange.body.error.code).toBe("VALIDATION_ERROR");

    const badAuth = await request(app)
      .get("/api/restaurants")
      .set("Authorization", "Bearer invalid.jwt.token");
    expect(badAuth.status).toBe(401);

    const raw = JSON.stringify(r001Menu.body);
    expect(raw).not.toContain("passwordHash");
    expect(raw).not.toContain("email");
  });
});
