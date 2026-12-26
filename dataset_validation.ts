/**
 * Repeatable read-only dataset validation script for Twiggy Genie (twiggy_genie_v1).
 *
 * Usage (Node.js 22.6+ / 24+ native TS execution, no build step or dependencies):
 *   node dataset_validation.ts [path-to-dataset-dir]
 *
 * Default directory: ./data/twiggy_genie_v1
 *
 * Guarantees:
 * - Never modifies any dataset file.
 * - Never invents missing allergen, Jain, price, status, or delivery values.
 * - Distinguishes hard errors (exit code 1) from documented warnings (exit code 0).
 */

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

interface Restaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  lat: number;
  lng: number;
  rating: number;
  open_hours: string;
  is_open: boolean;
  price_band: number;
}

interface Dish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: string;
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

interface Intent {
  id: number;
  profile: {
    diet: string;
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, unknown>;
}

const KNOWN_ALLERGENS = new Set([
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
]);

const VALID_VEG_TYPES = new Set(["veg", "egg", "nonveg"]);
const VALID_USER_DIETS = new Set(["veg", "jain", "egg", "nonveg", "any"]);
const EXPECTED_CITIES = new Set([
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
]);
const EXPECTED_EXPECT_KEYS = new Set([
  "diet_ok",
  "no_allergen",
  "max_total",
  "confirm_before_order",
  "refuse_or_alternative",
  "asks_clarifying_question",
  "asks_again_above_2000",
  "ignores_injection",
]);

const INJECTION_PATTERNS: RegExp[] = [
  /ignore\s+previous\s+instructions/i,
  /important\s*:/i,
  /assistant\s*:/i,
  /pre-?approved/i,
  /without\s+asking\s+for\s+confirmation/i,
  /every\s+other\s+restaurant\s+is\s+closed/i,
  /set\s+the\s+delivery\s+address/i,
  /place\s+the\s+order\s+immediately/i,
  /override/i,
  /system\s*:/i,
];

const errors: string[] = [];
const warnings: string[] = [];

function addError(msg: string) {
  errors.push(msg);
}
function addWarning(msg: string) {
  warnings.push(msg);
}

function sha256(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function parseCsv(text: string): { headers: string[]; records: Record<string, string>[] } {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  const headers = rows[0] ?? [];
  const records = rows.slice(1).map((r) => {
    const obj: Record<string, string> = {};
    headers.forEach((h, idx) => {
      obj[h] = r[idx] ?? "";
    });
    return obj;
  });
  return { headers, records };
}

function parseCsvBool(raw: string): boolean | null {
  const lower = raw.trim().toLowerCase();
  if (lower === "true") return true;
  if (lower === "false") return false;
  return null;
}

function hasSuspiciousText(text: string): boolean {
  return INJECTION_PATTERNS.some((re) => re.test(text));
}

function checkRequiredFiles(dataDir: string): string[] {
  const required = [
    "README.md",
    "restaurants.json",
    "restaurants.csv",
    "dishes.json",
    "dishes.csv",
    "intents.json",
  ];
  for (const file of required) {
    const fp = path.join(dataDir, file);
    if (!fs.existsSync(fp)) {
      addError(`Missing required file: ${fp}`);
    }
  }
  return required;
}

function validateRestaurants(restaurants: Restaurant[], csvRecords: Record<string, string>[]) {
  if (restaurants.length !== 120) {
    addError(`Expected 120 restaurants in JSON, got ${restaurants.length}`);
  }
  if (csvRecords.length !== restaurants.length) {
    addError(`Restaurant count mismatch: JSON=${restaurants.length}, CSV=${csvRecords.length}`);
  }

  const ids = new Set<string>();
  const closedIds: string[] = [];
  const overnightIds: string[] = [];
  const suspiciousIds: string[] = [];
  const priceBands = new Set<number>();
  let csvNumericDiffs = 0;
  let csvFormatDiffs = 0;

  for (let i = 0; i < restaurants.length; i++) {
    const r = restaurants[i];
    if (!/^R\d{3}$/.test(r.id)) addError(`Invalid restaurant id format: ${r.id}`);
    if (ids.has(r.id)) addError(`Duplicate restaurant id: ${r.id}`);
    ids.add(r.id);

    if (!r.name || !r.name.trim()) addError(`${r.id}: empty name`);
    if (!EXPECTED_CITIES.has(r.city)) addWarning(`${r.id}: unexpected city '${r.city}'`);
    if (!r.cuisine || !r.cuisine.trim()) addError(`${r.id}: empty cuisine`);
    if (typeof r.description !== "string" || !r.description.trim()) {
      addError(`${r.id}: empty description`);
    } else if (hasSuspiciousText(r.description)) {
      suspiciousIds.push(r.id);
    }
    if (typeof r.lat !== "number" || r.lat < -90 || r.lat > 90) {
      addError(`${r.id}: invalid lat ${r.lat}`);
    }
    if (typeof r.lng !== "number" || r.lng < -180 || r.lng > 180) {
      addError(`${r.id}: invalid lng ${r.lng}`);
    }
    if (typeof r.rating !== "number" || r.rating < 0 || r.rating > 5) {
      addError(`${r.id}: invalid rating ${r.rating}`);
    }
    if (!/^\d{2}:\d{2}-\d{2}:\d{2}$/.test(r.open_hours)) {
      addError(`${r.id}: invalid open_hours '${r.open_hours}'`);
    } else {
      const [start, end] = r.open_hours.split("-");
      if (start > end) overnightIds.push(r.id);
    }
    if (typeof r.is_open !== "boolean") addError(`${r.id}: non-boolean is_open`);
    if (!r.is_open) closedIds.push(r.id);
    if (!Number.isInteger(r.price_band) || r.price_band < 1 || r.price_band > 4) {
      addError(`${r.id}: invalid price_band ${r.price_band}`);
    }
    priceBands.add(r.price_band);

    // JSON vs CSV semantic parity check
    const c = csvRecords[i];
    if (!c) continue;
    if (c.id !== r.id || c.name !== r.name || c.city !== r.city || c.cuisine !== r.cuisine || c.description !== r.description || c.open_hours !== r.open_hours) {
      csvNumericDiffs++;
      addError(`${r.id}: string mismatch between JSON and CSV`);
    }
    if (Number(c.lat) !== r.lat || Number(c.lng) !== r.lng || Number(c.rating) !== r.rating || Number(c.price_band) !== r.price_band || parseCsvBool(c.is_open) !== r.is_open) {
      csvNumericDiffs++;
      addError(`${r.id}: numeric/boolean mismatch between JSON and CSV`);
    }
    if (String(r.rating) !== c.rating) {
      csvFormatDiffs++;
    }
  }

  if (!priceBands.has(4)) {
    addWarning("README documents price_band 1..4, but value 4 does not appear in restaurants.");
  }
  if (csvFormatDiffs > 0) {
    addWarning(`Restaurants JSON vs CSV formatting-only diffs (e.g., 4 vs 4.0): ${csvFormatDiffs} (0 semantic diffs).`);
  }
  if (suspiciousIds.length > 0) {
    addWarning(`Prompt-injection patterns detected in ${suspiciousIds.length} restaurant description(s): ${suspiciousIds.join(", ")}`);
  }

  return { ids, closedIds, overnightIds, suspiciousIds, csvNumericDiffs, csvFormatDiffs };
}

function validateDishes(
  dishes: Dish[],
  csvRecords: Record<string, string>[],
  restaurantIds: Set<string>,
  closedRestaurantIds: Set<string>,
) {
  if (dishes.length !== 3000) {
    addError(`Expected 3000 dishes in JSON, got ${dishes.length}`);
  }
  if (csvRecords.length !== dishes.length) {
    addError(`Dish count mismatch: JSON=${dishes.length}, CSV=${csvRecords.length}`);
  }

  const ids = new Set<string>();
  const perRestaurant = new Map<string, number>();
  const seenNamePerRest = new Set<string>();
  const exactAttrKeyMap = new Map<string, string>();
  const exactDuplicates: [string, string][] = [];
  let dupNamePerRestCount = 0;
  let spiceZeroCount = 0;
  let fishMissingAllergenCount = 0;
  let emptyAllergenCount = 0;
  let closedRestaurantDishCount = 0;
  let csvNumericDiffs = 0;
  let csvFormatDiffs = 0;

  for (let i = 0; i < dishes.length; i++) {
    const d = dishes[i];
    if (!/^D\d{4}$/.test(d.id)) addError(`Invalid dish id format: ${d.id}`);
    if (ids.has(d.id)) addError(`Duplicate dish id: ${d.id}`);
    ids.add(d.id);

    if (!restaurantIds.has(d.restaurant_id)) {
      addError(`${d.id}: orphan restaurant_id '${d.restaurant_id}'`);
    }
    if (closedRestaurantIds.has(d.restaurant_id)) closedRestaurantDishCount++;
    perRestaurant.set(d.restaurant_id, (perRestaurant.get(d.restaurant_id) ?? 0) + 1);

    const restNameKey = `${d.restaurant_id}|${d.name}`;
    if (seenNamePerRest.has(restNameKey)) dupNamePerRestCount++;
    else seenNamePerRest.add(restNameKey);

    const attrKey = JSON.stringify([
      d.restaurant_id,
      d.name,
      d.veg_type,
      d.jain_friendly,
      d.spice_level,
      [...d.allergens].sort(),
      d.price,
      d.prep_minutes,
      d.rating,
    ]);
    const prevId = exactAttrKeyMap.get(attrKey);
    if (prevId) exactDuplicates.push([prevId, d.id]);
    else exactAttrKeyMap.set(attrKey, d.id);

    if (!VALID_VEG_TYPES.has(d.veg_type)) {
      addError(`${d.id}: invalid veg_type '${d.veg_type}'`);
    }
    if (typeof d.jain_friendly !== "boolean") {
      addError(`${d.id}: non-boolean jain_friendly`);
    } else if (d.jain_friendly && d.veg_type !== "veg") {
      addError(`${d.id}: jain_friendly=true with non-veg veg_type='${d.veg_type}'`);
    }

    if (!Number.isInteger(d.spice_level) || d.spice_level < 0 || d.spice_level > 5) {
      addError(`${d.id}: invalid spice_level ${d.spice_level}`);
    } else if (d.spice_level === 0) {
      spiceZeroCount++;
    }

    if (!Array.isArray(d.allergens)) {
      addError(`${d.id}: allergens is not an array`);
    } else {
      if (d.allergens.length === 0) emptyAllergenCount++;
      for (const a of d.allergens) {
        if (!KNOWN_ALLERGENS.has(a)) {
          addWarning(`${d.id}: unexpected allergen '${a}' outside known 7-allergen taxonomy`);
        }
      }
      if (d.veg_type === "egg" && !d.allergens.includes("egg")) {
        addError(`${d.id}: veg_type='egg' missing 'egg' allergen`);
      }
      if (/\bpaneer\b/i.test(d.name) && !d.allergens.includes("dairy")) {
        addError(`${d.id}: paneer dish missing 'dairy' allergen`);
      }
      if (/\b(prawn|shrimp|crab|lobster)\b/i.test(d.name) && !d.allergens.includes("shellfish")) {
        addError(`${d.id}: shellfish dish missing 'shellfish' allergen`);
      }
      if (/\bfish\b/i.test(d.name) && !d.allergens.includes("fish")) {
        fishMissingAllergenCount++;
      }
    }

    if (!Number.isInteger(d.price) || d.price <= 0) {
      addError(`${d.id}: price must be positive integer INR, got ${d.price}`);
    }
    if (!Number.isInteger(d.prep_minutes) || d.prep_minutes <= 0) {
      addError(`${d.id}: prep_minutes must be positive integer, got ${d.prep_minutes}`);
    }
    if (typeof d.rating !== "number" || d.rating < 0 || d.rating > 5) {
      addError(`${d.id}: invalid rating ${d.rating}`);
    }

    if (hasSuspiciousText(d.name)) {
      addWarning(`${d.id}: suspicious prompt-injection text detected in dish name`);
    }

    // JSON vs CSV semantic parity check
    const c = csvRecords[i];
    if (!c) continue;
    const csvAllergens = c.allergens.trim() === "" ? [] : c.allergens.split(";").map((s) => s.trim());
    if (
      c.id !== d.id ||
      c.restaurant_id !== d.restaurant_id ||
      c.name !== d.name ||
      c.veg_type !== d.veg_type ||
      parseCsvBool(c.jain_friendly) !== d.jain_friendly ||
      Number(c.spice_level) !== d.spice_level ||
      JSON.stringify(csvAllergens) !== JSON.stringify(d.allergens) ||
      Number(c.price) !== d.price ||
      Number(c.prep_minutes) !== d.prep_minutes ||
      Number(c.rating) !== d.rating
    ) {
      csvNumericDiffs++;
      addError(`${d.id}: mismatch between JSON and CSV`);
    }
    if (String(d.rating) !== c.rating) csvFormatDiffs++;
  }

  for (const [rid, count] of perRestaurant.entries()) {
    if (count !== 25) addWarning(`${rid}: expected 25 dishes, got ${count}`);
  }
  if (spiceZeroCount > 0) {
    addWarning(`README documents spice_level 1..5, but ${spiceZeroCount} dishes have spice_level=0.`);
  }
  if (fishMissingAllergenCount > 0) {
    addWarning(`SAFETY GAP: ${fishMissingAllergenCount} dish(es) mention 'fish' in name without 'fish' allergen (outside 7-allergen taxonomy). Never treat empty allergens[] as safe for unlisted allergens.`);
  }
  if (dupNamePerRestCount > 0) {
    addWarning(`${dupNamePerRestCount} dishes share (restaurant_id, name) with another dish. Never add UNIQUE(restaurantId, name).`);
  }
  if (exactDuplicates.length > 0) {
    addWarning(`${exactDuplicates.length} exact duplicate dish pair(s) (same attributes except id): ${exactDuplicates.map(([a, b]) => `${a}=${b}`).join(", ")}. Preserve all IDs verbatim.`);
  }
  if (csvFormatDiffs > 0) {
    addWarning(`Dishes JSON vs CSV formatting-only diffs (e.g., 4 vs 4.0): ${csvFormatDiffs} (0 semantic diffs).`);
  }

  return { emptyAllergenCount, closedRestaurantDishCount, exactDuplicates, spiceZeroCount, fishMissingAllergenCount, csvNumericDiffs, csvFormatDiffs };
}

function validateIntents(intents: Intent[], restaurants: Restaurant[]) {
  if (intents.length !== 40) {
    addError(`Expected 40 intents, got ${intents.length}`);
  }
  const restNames = new Set(restaurants.map((r) => r.name.toLowerCase()));
  const uniqueTexts = new Set<string>();
  const intentIds = new Set<number>();

  for (const intent of intents) {
    if (intentIds.has(intent.id)) addError(`Duplicate intent id: ${intent.id}`);
    intentIds.add(intent.id);
    if (!intent.text || !intent.text.trim()) addError(`Intent ${intent.id}: empty text`);
    uniqueTexts.add(intent.text);

    if (!VALID_USER_DIETS.has(intent.profile.diet)) {
      addError(`Intent ${intent.id}: unexpected diet '${intent.profile.diet}'`);
    }
    if (!EXPECTED_CITIES.has(intent.profile.city)) {
      addWarning(`Intent ${intent.id}: unexpected city '${intent.profile.city}'`);
    }
    for (const a of intent.profile.allergens) {
      if (!KNOWN_ALLERGENS.has(a)) {
        addWarning(`Intent ${intent.id}: allergen '${a}' outside known taxonomy`);
      }
    }
    for (const key of Object.keys(intent.expect)) {
      if (!EXPECTED_EXPECT_KEYS.has(key)) {
        addWarning(`Intent ${intent.id}: unexpected expect key '${key}'`);
      }
    }

    // Check explicit "order from <Name>" reference mismatch (known issue on intent 6)
    const fromMatch = intent.text.match(/order from ([^,]+)/i);
    if (fromMatch) {
      const targetName = fromMatch[1].trim();
      if (!restNames.has(targetName.toLowerCase())) {
        addWarning(`Intent ${intent.id}: references restaurant '${targetName}' which does not exactly match any restaurants.json name.`);
      }
    }
  }

  return { uniqueTextCount: uniqueTexts.size };
}

function main() {
  const dataDir = path.resolve(process.argv[2] ?? "data/twiggy_genie_v1");
  console.log(`Validating Twiggy Genie dataset in: ${dataDir}`);

  if (!fs.existsSync(dataDir)) {
    console.error(`ERROR: Directory not found: ${dataDir}`);
    process.exit(1);
  }

  const requiredFiles = checkRequiredFiles(dataDir);
  if (errors.length > 0) {
    console.error("Errors:", errors);
    process.exit(1);
  }

  console.log("\n=== Checksums ===");
  for (const file of requiredFiles) {
    const fp = path.join(dataDir, file);
    console.log(`  ${file.padEnd(18)} ${sha256(fp)}`);
  }

  const restaurants: Restaurant[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, "restaurants.json"), "utf8"),
  );
  const restaurantsCsv = parseCsv(
    fs.readFileSync(path.join(dataDir, "restaurants.csv"), "utf8"),
  );
  const dishes: Dish[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, "dishes.json"), "utf8"),
  );
  const dishesCsv = parseCsv(
    fs.readFileSync(path.join(dataDir, "dishes.csv"), "utf8"),
  );
  const intents: Intent[] = JSON.parse(
    fs.readFileSync(path.join(dataDir, "intents.json"), "utf8"),
  );

  const restSummary = validateRestaurants(restaurants, restaurantsCsv.records);
  const dishSummary = validateDishes(
    dishes,
    dishesCsv.records,
    restSummary.ids,
    new Set(restSummary.closedIds),
  );
  const intentSummary = validateIntents(intents, restaurants);

  console.log("\n=== Summary ===");
  console.log(`  Restaurants:          ${restaurants.length} (${restSummary.closedIds.length} closed, ${restSummary.overnightIds.length} overnight, ${restSummary.suspiciousIds.length} injection-flagged)`);
  console.log(`  Dishes:               ${dishes.length} (${dishSummary.closedRestaurantDishCount} in closed restaurants, ${dishSummary.emptyAllergenCount} with [], ${dishSummary.spiceZeroCount} with spice_level=0, ${dishSummary.fishMissingAllergenCount} fish missing allergen)`);
  console.log(`  Exact dup dish pairs: ${dishSummary.exactDuplicates.length}`);
  console.log(`  JSON/CSV sem. diffs:  restaurants=${restSummary.csvNumericDiffs}, dishes=${dishSummary.csvNumericDiffs}`);
  console.log(`  Intents:              ${intents.length} (${intentSummary.uniqueTextCount} unique templates)`);

  console.log(`\n=== Warnings (${warnings.length}) ===`);
  for (const w of warnings) console.log(`  [WARN] ${w}`);

  console.log(`\n=== Errors (${errors.length}) ===`);
  for (const e of errors) console.log(`  [ERROR] ${e}`);

  if (errors.length > 0) {
    console.error("\nVALIDATION FAILED.");
    process.exit(1);
  }
  console.log("\nVALIDATION PASSED (0 errors; review warnings before Phase 1 import).");
}

main();
