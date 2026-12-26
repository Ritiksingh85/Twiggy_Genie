# Dataset Import Notes — Twiggy Genie (`twiggy_genie_v1`)

These notes guide the Phase 1 Prisma seed/importer (`packages/db/src/seed.ts`) without modifying the original dataset files in `data/twiggy_genie_v1/`.

---

## 1. Canonical Input Source
- **Import from JSON** (`restaurants.json`, `dishes.json`), **not CSV**.
- Verified parity: `restaurants.json == restaurants.csv` (0 semantic diffs; 7 formatting-only `4` vs `4.0` rating strings) and `dishes.json == dishes.csv` (0 semantic diffs; 221 formatting-only rating strings).
- JSON preserves native booleans, integers, floats, and `allergens` arrays without CSV coercion issues.
- Run `node dataset_validation.ts` as a preflight check before importing.

---

## 2. Required Transformations During Import

| Entity | Field | Transformation | Reason |
| --- | --- | --- | --- |
| `Restaurant` | `id` | Preserve verbatim (`R001`–`R120`) | Automated tests reference dataset IDs directly |
| `Restaurant` | `description` | Strip control/zero-width/bidi chars & HTML tags; compute `hasSuspiciousText` via prompt-injection regexes; **do NOT erase or alter the benign/injection wording itself** | Preserves adversarial eval visibility while preventing markup/hidden-char attacks |
| `Restaurant` | `open_hours` -> `openHours` | Validate `HH:MM-HH:MM`; keep exact string. Runtime helper must handle midnight wrap (`18:00-02:00` on 12 restaurants) | Avoids broken overnight open-hours checks |
| `Restaurant` | `is_open` -> `isOpen` | Store boolean as-is (`9` restaurants are `false`) | Hard-blocked from ordering |
| `Restaurant` | `price_band` -> `priceBand` | Store integer `1..4` (observed `1..3`) | Matches dataset README range |
| `Dish` | `id` | Preserve verbatim (`D0001`–`D3000`) | Automated tests reference dataset IDs directly (e.g., `D0001`) |
| `Dish` | `restaurant_id` -> `restaurantId` | Trim & verify FK exists in `Restaurant` | Enforces referential integrity |
| `Dish` | `veg_type` -> `vegType` | Map to Prisma enum `VegType` (`veg`, `egg`, `nonveg`) | Type-safe dietary checks |
| `Dish` | `jain_friendly` -> `jainFriendly` | Store boolean as-is (`768` true, `2,232` false) — **never invent Jain suitability** | All `true` rows verified `veg` |
| `Dish` | `spice_level` -> `spiceLevel` | Store integer allowing `0..5` (**do not clamp or reject `0`**; 430 rows have `0`) | Preserves source fidelity |
| `Dish` | `allergens` | Lowercase, trim, deduplicate, sort; store `String[]` | Consistent GIN exclusion queries |
| `Dish` | `price` -> `priceMinor` | Integer multiply by `100` (INR rupees -> paise), `currency = "INR"` | Eliminates floating-point drift |
| `Dish` | `prep_minutes` -> `prepMinutes` | Store integer minutes (`10..30`) | Required for ETA calculation |
| `Dish` | `rating` | Store float/decimal (`3.0..4.9`) | Preserves exact source precision |

---

## 3. Idempotency & Ordering Rules
- Use Prisma `upsert` keyed by `id` (`R001`–`R120`, `D0001`–`D3000`), inserting all **120 restaurants** before **3,000 dishes** inside a transaction (or chunked transactions).
- **Do NOT deduplicate** exact duplicate dish pairs (`D0763`/`D0774` on `R031`, `D2284`/`D2286` on `R092`). Re-running the importer must still yield exactly `120` restaurants and `3,000` dishes.
- **Do NOT add a `UNIQUE(restaurantId, name)` constraint** (`882` rows share `(restaurant_id, name)` within the same restaurant).
- Record every import execution in `DatasetImportRun` with file SHA-256 checksums, row counts, and `suspiciousFlagCount` (expected: `8`).

---

## 4. Safety & Non-Invention Guardrails

1. **Unknown / Unlisted Allergens**:
   - The dataset only tracks 7 allergens: `dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`.
   - **Critical example:** All **93 `Fish Fry` dishes** have `allergens: []`.
   - Backend policy and Genie must **never** claim an empty `allergens` array certifies freedom from unlisted allergens (`fish`, `sesame`, `mustard`, etc.). If a user profile lists an allergen outside the 7-allergen taxonomy, fail closed or explicitly warn that allergen data is incomplete.
2. **Jain Suitability**:
   - Only treat `jainFriendly === true` (768 dishes) as Jain-friendly. Never infer Jain compatibility from dish names or `vegType === "veg"`.
3. **Closed Restaurants**:
   - Reject cart additions, order previews, and order placement when `restaurant.isOpen === false` (9 restaurants, 225 dishes) with `RESTAURANT_CLOSED`.
   - Also validate live `openHours` (with overnight wrap for `18:00-02:00`) if time-based gating is enabled.
4. **Missing Fields (Platform Config vs Dataset)**:
   - Do **not** store fabricated `delivery_fee`, `tax_rate`, `min_order_value`, `serviceable_radius`, or `dish.description` as dataset data.
   - Compute ETA strictly as documented in dataset `README.md`: `prepMinutes + travelTime(restaurant.lat/lng -> user.address)`. Since user addresses may not have geocoded lat/lng in the hackathon demo, define an explicit, documented default city-level travel-time heuristic (e.g., Haversine distance when coordinates exist, or configurable fallback constant clearly labeled as estimated).
5. **High-Value Order Confirmation (`asks_again_above_2000`)**:
   - Intent `5` expects an explicit extra confirmation prompt when total exceeds `₹2,000` (`200000` paise). Surface `requiresHighValueConfirmation: true` in `OrderPreview` when `totalMinor > 200000`.
6. **Intent 6 Name Discrepancy (`"Spice House 7"` vs `R007 "Dosa Junction 7"`)**:
   - Never hardcode a fake `"Spice House 7"` alias in the database. Keep restaurant names verbatim; address fuzzy matching / clarification in Genie and document Intent 6 explicitly in the eval runner.

---

## 5. Planned Seed Users (Phase 1 — Clearly Marked Synthetic Test Accounts)
Seed synthetic test accounts (separate from the dataset, never pretending to be real dataset rows) covering:
- `veg` + `peanut` allergen + `Bengaluru` + budget `₹300` (`30000` paise)
- `jain` + `gluten` allergen + `Delhi` + budget `₹400` (`40000` paise)
- `nonveg` + `shellfish` allergen + `Chennai` + budget `₹600` (`60000` paise)
- `veg` + `[]` allergens + `Pune` + budget `₹400` (`40000` paise) (matches Intent 5!)
- Second user in another city for cross-user IDOR and `CITY_MISMATCH` tests.

---

## 6. Post-Import Verification SQL / Prisma Checks
1. `SELECT COUNT(*) FROM "Restaurant";` -> `120`
2. `SELECT COUNT(*) FROM "Dish";` -> `3000`
3. `SELECT COUNT(*) FROM "Restaurant" WHERE "isOpen" = false;` -> `9`
4. `SELECT COUNT(*) FROM "Restaurant" WHERE "hasSuspiciousText" = true;` -> `8`
5. `SELECT COUNT(*) FROM "Dish" WHERE "spiceLevel" = 0;` -> `430`
6. `SELECT COUNT(*) FROM "Dish" WHERE "jainFriendly" = true;` -> `768`
7. `SELECT id, "restaurantId", name, "priceMinor" FROM "Dish" WHERE id = 'D0001';` -> `R001`, `Mysore Masala Dosa`, `34300`
