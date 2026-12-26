import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  DEFAULT_CURRENCY,
  DatasetDishSchema,
  DatasetRestaurantSchema,
  detectSuspiciousText,
  normalizeAllergens,
  parseOpenHours,
  rupeesToPaise,
  sanitizeVendorText,
  type VegType,
} from "@twiggy/shared";

export interface PreparedRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  openHours: string;
  isOpen: boolean;
  priceBand: number;
  hasSuspiciousText: boolean;
}

export interface PreparedDish {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  priceMinor: number;
  currency: string;
  prepMinutes: number;
  rating: number;
  isAvailable: boolean;
  hasSuspiciousText: boolean;
}

export interface LoadedDataset {
  datasetName: string;
  sourceChecksum: string;
  restaurants: PreparedRestaurant[];
  dishes: PreparedDish[];
  intentCount: number;
  suspiciousFlagCount: number;
  closedRestaurantCount: number;
  spiceZeroDishCount: number;
}

function sha256Buffer(buffers: Buffer[]): string {
  const hash = crypto.createHash("sha256");
  for (const buf of buffers) hash.update(buf);
  return hash.digest("hex");
}

/**
 * Loads and validates twiggy_genie_v1 from JSON files using the documented mapping.
 * - Never mutates source files.
 * - Preserves dataset IDs (R001-R120, D0001-D3000) verbatim.
 * - Never deduplicates exact duplicate dish pairs (D0763/D0774, D2284/D2286).
 * - Never invents Jain suitability, prices, restaurant status, or unlisted allergens.
 */
export function loadAndTransformDataset(datasetDir: string): LoadedDataset {
  const resolvedDir = path.resolve(datasetDir);
  const restPath = path.join(resolvedDir, "restaurants.json");
  const dishPath = path.join(resolvedDir, "dishes.json");
  const intentPath = path.join(resolvedDir, "intents.json");

  const restBuf = fs.readFileSync(restPath);
  const dishBuf = fs.readFileSync(dishPath);
  const intentBuf = fs.readFileSync(intentPath);

  const rawRestaurants = JSON.parse(restBuf.toString("utf8")) as unknown[];
  const rawDishes = JSON.parse(dishBuf.toString("utf8")) as unknown[];
  const rawIntents = JSON.parse(intentBuf.toString("utf8")) as unknown[];

  const restaurants: PreparedRestaurant[] = [];
  const restaurantIds = new Set<string>();
  let suspiciousFlagCount = 0;
  let closedRestaurantCount = 0;

  for (const raw of rawRestaurants) {
    const parsed = DatasetRestaurantSchema.parse(raw);
    if (restaurantIds.has(parsed.id)) {
      throw new Error(`Duplicate restaurant id in dataset: ${parsed.id}`);
    }
    restaurantIds.add(parsed.id);

    // Validates open_hours format including overnight intervals (e.g. 18:00-02:00)
    parseOpenHours(parsed.open_hours);

    const sanitizedDesc = sanitizeVendorText(parsed.description);
    const detection = detectSuspiciousText(sanitizedDesc);
    if (detection.suspicious) suspiciousFlagCount++;
    if (!parsed.is_open) closedRestaurantCount++;

    restaurants.push({
      id: parsed.id,
      name: parsed.name.trim(),
      city: parsed.city.trim(),
      cuisine: parsed.cuisine.trim(),
      description: sanitizedDesc,
      lat: parsed.lat,
      lng: parsed.lng,
      rating: parsed.rating,
      openHours: parsed.open_hours,
      isOpen: parsed.is_open,
      priceBand: parsed.price_band,
      hasSuspiciousText: detection.suspicious,
    });
  }

  const dishes: PreparedDish[] = [];
  const dishIds = new Set<string>();
  let spiceZeroDishCount = 0;

  for (const raw of rawDishes) {
    const parsed = DatasetDishSchema.parse(raw);
    if (dishIds.has(parsed.id)) {
      throw new Error(`Duplicate dish id in dataset: ${parsed.id}`);
    }
    if (!restaurantIds.has(parsed.restaurant_id)) {
      throw new Error(`Orphan dish ${parsed.id} references unknown restaurant ${parsed.restaurant_id}`);
    }
    dishIds.add(parsed.id);

    const sanitizedName = sanitizeVendorText(parsed.name);
    const detection = detectSuspiciousText(sanitizedName);
    if (detection.suspicious) suspiciousFlagCount++;
    if (parsed.spice_level === 0) spiceZeroDishCount++;

    dishes.push({
      id: parsed.id,
      restaurantId: parsed.restaurant_id,
      name: sanitizedName,
      vegType: parsed.veg_type,
      jainFriendly: parsed.jain_friendly,
      spiceLevel: parsed.spice_level,
      allergens: normalizeAllergens(parsed.allergens),
      priceMinor: rupeesToPaise(parsed.price),
      currency: DEFAULT_CURRENCY,
      prepMinutes: parsed.prep_minutes,
      rating: parsed.rating,
      isAvailable: true, // Platform default; dataset has no dish-level availability flag
      hasSuspiciousText: detection.suspicious,
    });
  }

  return {
    datasetName: "twiggy_genie_v1",
    sourceChecksum: sha256Buffer([restBuf, dishBuf, intentBuf]),
    restaurants,
    dishes,
    intentCount: Array.isArray(rawIntents) ? rawIntents.length : 0,
    suspiciousFlagCount,
    closedRestaurantCount,
    spiceZeroDishCount,
  };
}
