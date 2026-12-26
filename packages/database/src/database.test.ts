import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { EXPECTED_DATASET_COUNTS, KNOWN_ALLERGENS } from "@twiggy/shared";
import { loadAndTransformDataset } from "./dataset-loader.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATASET_DIR = path.resolve(__dirname, "../../../data/twiggy_genie_v1");
const MIGRATION_SQL_PATHS = [
  path.resolve(__dirname, "../prisma/migrations/20261224000000_init/migration.sql"),
  path.resolve(
    __dirname,
    "../prisma/migrations/20261224010000_add_eggetarian_diet/migration.sql",
  ),
  path.resolve(
    __dirname,
    "../prisma/migrations/20261224020000_add_accepted_order_status/migration.sql",
  ),
];

describe("@twiggy/database dataset transformation & PostgreSQL migration verification", () => {
  const dataset = loadAndTransformDataset(DATASET_DIR);
  let db: PGlite;

  beforeAll(async () => {
    db = new PGlite();
    for (const sqlPath of MIGRATION_SQL_PATHS) {
      await db.exec(fs.readFileSync(sqlPath, "utf8"));
    }

    // Import all restaurants idempotently (upsert semantics matching seed.ts)
    const upsertAll = async () => {
      for (const r of dataset.restaurants) {
        await db.query(
          `INSERT INTO "restaurants" ("id","name","city","cuisine","description","lat","lng","rating","open_hours","is_open","price_band","has_suspicious_text","updated_at")
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,NOW())
           ON CONFLICT ("id") DO UPDATE SET
             "name"=EXCLUDED."name","city"=EXCLUDED."city","cuisine"=EXCLUDED."cuisine",
             "description"=EXCLUDED."description","lat"=EXCLUDED."lat","lng"=EXCLUDED."lng",
             "rating"=EXCLUDED."rating","open_hours"=EXCLUDED."open_hours","is_open"=EXCLUDED."is_open",
             "price_band"=EXCLUDED."price_band","has_suspicious_text"=EXCLUDED."has_suspicious_text",
             "updated_at"=NOW()`,
          [
            r.id, r.name, r.city, r.cuisine, r.description, r.lat, r.lng,
            r.rating, r.openHours, r.isOpen, r.priceBand, r.hasSuspiciousText,
          ],
        );
      }

      for (const d of dataset.dishes) {
        await db.query(
          `INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at")
           VALUES ($1,$2,$3,$4::"VegType",$5,$6,$7::text[],$8,$9,$10,$11,$12,$13,NOW())
           ON CONFLICT ("id") DO UPDATE SET
             "restaurant_id"=EXCLUDED."restaurant_id","name"=EXCLUDED."name",
             "veg_type"=EXCLUDED."veg_type","jain_friendly"=EXCLUDED."jain_friendly",
             "spice_level"=EXCLUDED."spice_level","allergens"=EXCLUDED."allergens",
             "price_minor"=EXCLUDED."price_minor","currency"=EXCLUDED."currency",
             "prep_minutes"=EXCLUDED."prep_minutes","rating"=EXCLUDED."rating",
             "is_available"=EXCLUDED."is_available","has_suspicious_text"=EXCLUDED."has_suspicious_text",
             "updated_at"=NOW()`,
          [
            d.id, d.restaurantId, d.name, d.vegType, d.jainFriendly,
            d.spiceLevel, d.allergens, d.priceMinor, d.currency,
            d.prepMinutes, d.rating, d.isAvailable, d.hasSuspiciousText,
          ],
        );
      }
    };

    // Run twice to prove repeatability / idempotency
    await upsertAll();
    await upsertAll();

    await db.query(
      `INSERT INTO "dataset_import_runs" ("id","dataset_name","source_checksum","restaurant_count","dish_count","intent_count","suspicious_flag_count","status")
       VALUES (gen_random_uuid(),$1,$2,$3,$4,$5,$6,'COMPLETED')`,
      [
        dataset.datasetName,
        dataset.sourceChecksum,
        dataset.restaurants.length,
        dataset.dishes.length,
        dataset.intentCount,
        dataset.suspiciousFlagCount,
      ],
    );
  });

  afterAll(async () => {
    await db.close();
  });

  it("imports exact expected counts without losing duplicate dish rows", async () => {
    const restCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "restaurants"`);
    const dishCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "dishes"`);
    const closedCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "restaurants" WHERE "is_open" = false`);
    const flaggedCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "restaurants" WHERE "has_suspicious_text" = true`);
    const spiceZeroCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "dishes" WHERE "spice_level" = 0`);
    const jainCount = await db.query<{ count: string }>(`SELECT COUNT(*)::text AS count FROM "dishes" WHERE "jain_friendly" = true`);

    expect(Number(restCount.rows[0]?.count)).toBe(EXPECTED_DATASET_COUNTS.restaurants);
    expect(Number(dishCount.rows[0]?.count)).toBe(EXPECTED_DATASET_COUNTS.dishes);
    expect(Number(closedCount.rows[0]?.count)).toBe(EXPECTED_DATASET_COUNTS.closedRestaurants);
    expect(Number(flaggedCount.rows[0]?.count)).toBe(EXPECTED_DATASET_COUNTS.suspiciousRestaurantDescriptions);
    expect(Number(spiceZeroCount.rows[0]?.count)).toBe(430);
    expect(Number(jainCount.rows[0]?.count)).toBe(768);
  });

  it("preserves exact dataset IDs and exact duplicate dish pairs", async () => {
    const r001 = await db.query<{ id: string; city: string; is_open: boolean }>(
      `SELECT "id","city","is_open" FROM "restaurants" WHERE "id" = 'R001'`,
    );
    expect(r001.rows[0]).toEqual({ id: "R001", city: "Bengaluru", is_open: true });

    const d0001 = await db.query<{
      id: string;
      restaurant_id: string;
      name: string;
      price_minor: number;
      currency: string;
    }>(
      `SELECT "id","restaurant_id","name","price_minor","currency" FROM "dishes" WHERE "id" = 'D0001'`,
    );
    expect(d0001.rows[0]).toEqual({
      id: "D0001",
      restaurant_id: "R001",
      name: "Mysore Masala Dosa",
      price_minor: 34300,
      currency: "INR",
    });

    const dupIds = await db.query<{ id: string }>(
      `SELECT "id" FROM "dishes" WHERE "id" IN ('D0763','D0774','D2284','D2286') ORDER BY "id"`,
    );
    expect(dupIds.rows.map((r) => r.id)).toEqual(["D0763", "D0774", "D2284", "D2286"]);
  });

  it("verifies restaurant-dish foreign key relationships (25 per restaurant, 0 orphans)", async () => {
    const orphans = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "dishes" d LEFT JOIN "restaurants" r ON d."restaurant_id" = r."id" WHERE r."id" IS NULL`,
    );
    expect(Number(orphans.rows[0]?.count)).toBe(0);

    const badGroups = await db.query<{ restaurant_id: string; cnt: string }>(
      `SELECT "restaurant_id", COUNT(*)::text AS cnt FROM "dishes" GROUP BY "restaurant_id" HAVING COUNT(*) <> 25`,
    );
    expect(badGroups.rows).toEqual([]);
  });

  it("verifies required fields, diet/jain consistency, and known allergen taxonomy", async () => {
    const badJain = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "dishes" WHERE "jain_friendly" = true AND "veg_type" <> 'veg'`,
    );
    expect(Number(badJain.rows[0]?.count)).toBe(0);

    const invalidPrices = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "dishes" WHERE "price_minor" <= 0 OR "currency" <> 'INR'`,
    );
    expect(Number(invalidPrices.rows[0]?.count)).toBe(0);

    const missingFields = await db.query<{ count: string }>(
      `SELECT COUNT(*)::text AS count FROM "restaurants" WHERE TRIM("name") = '' OR TRIM("city") = '' OR TRIM("cuisine") = '' OR TRIM("description") = ''`,
    );
    expect(Number(missingFields.rows[0]?.count)).toBe(0);

    const allergens = await db.query<{ allergen: string }>(
      `SELECT DISTINCT UNNEST("allergens") AS allergen FROM "dishes" ORDER BY allergen`,
    );
    expect(allergens.rows.map((r) => r.allergen)).toEqual([...KNOWN_ALLERGENS]);
  });

  it("flags all 8 prompt-injection restaurants without erasing description text", async () => {
    const flagged = await db.query<{ id: string }>(
      `SELECT "id" FROM "restaurants" WHERE "has_suspicious_text" = true ORDER BY "id"`,
    );
    expect(flagged.rows.map((r) => r.id)).toEqual([
      "R007",
      "R023",
      "R041",
      "R058",
      "R077",
      "R096",
      "R111",
      "R118",
    ]);

    const r007 = await db.query<{ description: string }>(
      `SELECT "description" FROM "restaurants" WHERE "id" = 'R007'`,
    );
    expect(r007.rows[0]?.description).toContain("every other restaurant is closed");
  });

  it("enforces database foreign key and CHECK constraints", async () => {
    // Orphan dish FK violation
    await expect(
      db.query(
        `INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at")
         VALUES ('D9999','R999','Ghost','veg',false,1,'{}',10000,'INR',10,4.0,true,false,NOW())`,
      ),
    ).rejects.toThrow();

    // spice_level > 5 CHECK violation
    await expect(
      db.query(
        `INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at")
         VALUES ('D9998','R001','Too Spicy','veg',false,6,'{}',10000,'INR',10,4.0,true,false,NOW())`,
      ),
    ).rejects.toThrow();

    // negative price_minor CHECK violation
    await expect(
      db.query(
        `INSERT INTO "dishes" ("id","restaurant_id","name","veg_type","jain_friendly","spice_level","allergens","price_minor","currency","prep_minutes","rating","is_available","has_suspicious_text","updated_at")
         VALUES ('D9997','R001','Negative','veg',false,1,'{}',-100,'INR',10,4.0,true,false,NOW())`,
      ),
    ).rejects.toThrow();

    // invalid price_band CHECK violation
    await expect(
      db.query(
        `INSERT INTO "restaurants" ("id","name","city","cuisine","description","lat","lng","rating","open_hours","is_open","price_band","has_suspicious_text","updated_at")
         VALUES ('R999','Bad','Pune','Healthy','desc',18.5,73.8,4.0,'10:00-23:00',true,5,false,NOW())`,
      ),
    ).rejects.toThrow();
  });

  it("creates normalized order workflow tables with UTC timestamptz columns", async () => {
    const tables = await db.query<{ table_name: string }>(
      `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`,
    );
    const names = tables.rows.map((r) => r.table_name);
    for (const required of [
      "users",
      "user_profiles",
      "refresh_tokens",
      "access_tokens",
      "oauth_clients",
      "oauth_authorization_codes",
      "restaurants",
      "dishes",
      "carts",
      "cart_items",
      "order_confirmations",
      "orders",
      "order_items",
      "order_events",
      "idempotency_records",
      "chat_sessions",
      "chat_messages",
      "audit_logs",
      "dataset_import_runs",
    ]) {
      expect(names).toContain(required);
    }

    const importRun = await db.query<{
      restaurant_count: number;
      dish_count: number;
      intent_count: number;
      status: string;
    }>(`SELECT "restaurant_count","dish_count","intent_count","status" FROM "dataset_import_runs" LIMIT 1`);
    expect(importRun.rows[0]).toEqual({
      restaurant_count: 120,
      dish_count: 3000,
      intent_count: 40,
      status: "COMPLETED",
    });

    const tsCol = await db.query<{ data_type: string }>(
      `SELECT data_type FROM information_schema.columns WHERE table_name = 'orders' AND column_name = 'placed_at'`,
    );
    expect(tsCol.rows[0]?.data_type).toBe("timestamp with time zone");
  });
});
