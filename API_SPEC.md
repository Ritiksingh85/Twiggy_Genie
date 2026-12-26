# API Specification — Twiggy Commerce API

Base URL (local): `http://localhost:4000`
- **Implemented (Phases 2–4):** `/health/live`, `/health/ready`, `/api/auth/*`, `/api/profile`, `/api/eval/token`, `/api/restaurants`, `/api/restaurants/:id`, `/api/restaurants/:id/menu`, `/api/dishes`
- **Planned (Next Phase):** Cart, order confirmation/preview, order placement, tracking, cancellation, and Genie chat routes

Format: `application/json` (UTF-8)
Validation: **Zod** schemas shared from `@twiggy/shared`
Currency: **`INR`** — stored internally as integer **paise** (`rupees * 100`), displayed in API responses as both `price` (INR rupees) and `priceMinor` (integer paise).

> **Dataset Alignment:** Verified against `twiggy_genie_v1` (120 restaurants `R001`–`R120`, 3,000 dishes `D0001`–`D3000`, 40 intents). Unknown allergens outside the 7-allergen dataset taxonomy (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`) are **never** treated as allergen-free.

---

## 1. Conventions

### 1.1 Headers
- `Authorization: Bearer <access_token_or_pat>` — required on all protected routes.
- `X-Correlation-Id: <uuid>` — optional inbound; echoed/generated on every response.
- `Idempotency-Key: <string, 1..128 chars>` — strongly recommended (required for retry-safe `POST /orders`).
- `X-Client-Type: WEB | GENIE | MCP_EXTERNAL` — set internally by `apps/mcp` and Genie; untrusted external values downgraded/validated against token type.

### 1.2 Standard Error Envelope
```json
{
  "error": {
    "code": "ALLERGEN_VIOLATION",
    "message": "Cart contains dish(es) conflicting with your allergen profile.",
    "details": {
      "dishId": "uuid",
      "conflictingAllergens": ["peanut"]
    },
    "correlationId": "uuid"
  }
}
```

### 1.3 Pagination
Query params: `page` (int >= 1, default `1`), `pageSize` (int `1..50`, default `20`).
Response wrapper:
```json
{
  "items": [],
  "pagination": { "page": 1, "pageSize": 20, "total": 120, "totalPages": 6 }
}
```

### 1.4 Canonical Error Codes
| Code | HTTP Status | Meaning |
| --- | --- | --- |
| `UNAUTHORIZED` | `401` | Missing or unauthenticated request |
| `INVALID_TOKEN` | `401` | Malformed, revoked, or bad-signature token |
| `TOKEN_EXPIRED` | `401` | Access/refresh/PAT expired |
| `FORBIDDEN` | `403` | Authenticated but not permitted |
| `INSUFFICIENT_SCOPE` | `403` | Token lacks required scope |
| `NOT_FOUND` | `404` | Resource missing or owned by another user (avoid enumeration) |
| `VALIDATION_ERROR` | `400` | Zod schema validation failure |
| `RATE_LIMITED` | `429` | Too many requests |
| `INTERNAL_ERROR` | `500` | Unexpected server error (no stack trace returned) |
| `CART_EMPTY` | `422` | Preview/order attempted on empty cart |
| `CART_RESTAURANT_CONFLICT` | `409` | Item belongs to a different restaurant than current cart |
| `ITEM_QUANTITY_INVALID` | `400` | Quantity outside `1..20` |
| `CART_LIMIT_EXCEEDED` | `422` | Distinct cart items exceed `25` |
| `RESTAURANT_UNAVAILABLE` | `409` | Restaurant inactive/unavailable |
| `RESTAURANT_CLOSED` | `409` | Outside operating hours |
| `DISH_UNAVAILABLE` | `409` | Dish out of stock / unavailable |
| `CITY_MISMATCH` | `422` | Restaurant city does not match user delivery city |
| `DIET_VIOLATION` | `422` | Dish conflicts with user's `diet` profile |
| `ALLERGEN_VIOLATION` | `422` | Dish contains allergen(s) in user's `allergens` list |
| `BUDGET_EXCEEDED` | `422` | Order total exceeds `defaultBudgetMinor` (without allowed override) |
| `CONFIRMATION_REQUIRED` | `400` | `place_order` called without `confirmationId` |
| `CONFIRMATION_INVALID` | `400` | Unknown or mismatched-user `confirmationId` |
| `CONFIRMATION_EXPIRED` | `409` | `confirmationId` past `expiresAt` TTL (default 300 s) |
| `CONFIRMATION_ALREADY_USED` | `409` | `confirmationId` already consumed by an order |
| `CONFIRMATION_STATE_MISMATCH` | `409` | Cart, prices, availability, or profile changed since preview |
| `ORDER_NOT_CANCELLABLE` | `409` | Order status past cancellable window |
| `IDEMPOTENCY_CONFLICT` | `409` | Same `Idempotency-Key` reused with a different request payload |
| `UPSTREAM_UNAVAILABLE` | `503` | Dependency (e.g., Gemini or MCP) unavailable |
| `TOOL_POLICY_BLOCKED` | `403` | Operation disallowed for this client/tool policy |

### 1.5 Canonical OAuth / PAT Scopes
| Scope | Grants |
| --- | --- |
| `profile:read` | Read user profile (`GET /me`) |
| `profile:write` | Update user profile (`PATCH /me/profile`) |
| `catalog:read` | Search restaurants, menus, dishes |
| `cart:read` | Read active cart |
| `cart:write` | Add/update/remove/clear cart items |
| `orders:read` | List orders, view detail & tracking |
| `orders:write` | Preview order, place order, cancel order |

---

## 2. Health & Metadata Endpoints

| Method | Path | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/health/live` | Public | Liveness probe (`200 { status: "ok" }`) |
| `GET` | `/health/ready` | Public | Checks PostgreSQL connectivity (`200` / `503`) |
| `GET` | `/.well-known/oauth-authorization-server` | Public | OAuth 2.1 Authorization Server metadata (for MCP clients) |

---

## 3. Auth, Profile & Token Endpoints

### `POST /api/v1/auth/register` (Public)
Body: `{ email, password, fullName, profile: { diet, allergens?, city, defaultAddress, defaultBudgetMinor, currency? } }`
Response `201`: `{ user, profile, accessToken, refreshToken, expiresIn }`

### `POST /api/v1/auth/login` (Public)
Body: `{ email, password }`
Response `200`: `{ user, profile, accessToken, refreshToken, expiresIn }`
Errors: `401 INVALID_TOKEN` (generic invalid credentials message), `429 RATE_LIMITED`.

### `POST /api/v1/auth/refresh` (Public with valid refresh token)
Body: `{ refreshToken }`
Response `200`: `{ accessToken, refreshToken, expiresIn }` (rotates refresh token; detects reuse and revokes token family).

### `POST /api/v1/auth/logout` (Authenticated)
Revokes current refresh token family. Response `204`.

### `GET /api/v1/me` (Scope: `profile:read`)
Response `200`: `{ user: { id, email, fullName }, profile: { diet, allergens, city, defaultAddress, defaultBudgetMinor, currency, updatedAt } }`

### `PATCH /api/v1/me/profile` (Scope: `profile:write`)
Body (all optional, Zod strict): `{ diet?, allergens?, city?, defaultAddress?, defaultBudgetMinor? }`
Side effect: Invalidates any `ACTIVE` `OrderPreview`s for the user in the same transaction; logs `PROFILE_UPDATED` to `AuditLog`.
Response `200`: updated `profile`.

### Personal Access Tokens (PATs for external MCP clients)
| Method | Path | Auth | Notes |
| --- | --- | --- | --- |
| `POST` | `/api/v1/me/tokens` | Web User JWT (not PAT) | Body: `{ name, scopes[], expiresInDays (1..30) }`. Returns `{ id, name, tokenPrefix, token, scopes, expiresAt }` (`token` returned **once only**). |
| `GET` | `/api/v1/me/tokens` | Web User JWT | Lists active/revoked token metadata (never hashes or raw tokens). |
| `DELETE` | `/api/v1/me/tokens/:tokenId` | Web User JWT | Immediately revokes token. Response `204`. |

### OAuth 2.1 Endpoints (for External MCP Clients)
| Method | Path | Purpose |
| --- | --- | --- |
| `POST` | `/oauth/register` | Dynamic Client Registration (optional/configurable; enforces HTTPS or localhost redirect URIs) |
| `GET` | `/oauth/authorize` | Authorization Code + PKCE (`S256`) consent screen redirect (renders via `apps/web`) |
| `POST` | `/oauth/token` | Exchanges auth code + `code_verifier` (or refresh token) for scoped access token |
| `POST` | `/oauth/revoke` | Token revocation |
| `POST` | `/oauth/introspect` | Internal endpoint used by `apps/mcp` to validate PATs/tokens if not using local JWKS verification |

---

## 4. Implemented Catalog Endpoints (Phase 4 — Optional Bearer Auth)

> All catalog endpoints enforce **dietary**, **Jain**, **allergen**, and **city** rules in backend code using parameterized database queries.
> - When an `Authorization: Bearer <token>` header is present, it is verified strictly (**invalid/expired/revoked tokens return `401`**, never falling back to anonymous).
> - Effective **diet** is the **strictest** of (`profile.diet`, `query.diet`) — query params can never relax a user's dietary profile.
> - Effective **allergens** is the **union** of (`profile.allergens`, `query.excludeAllergens`). If any excluded allergen is outside the dataset's 7-allergen taxonomy (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`), the endpoint **fails closed** returning `items: []`, `allergenSafetyStatus: "unknown_allergen_data"`, and a `warnings[]` array.
> - Closed restaurants (`is_open = false`, 9 restaurants / 225 dishes) always return `isOrderable: false` and `unavailableReason: "RESTAURANT_CLOSED"`.
> - Delivery ETA model: `etaMinutes = prepMinutes + max(5, ceil((distanceKm / 24) * 60) + 5)` (Haversine distance using `userLat`/`userLng`, profile address coords, or documented city-center fallback).

### `GET /api/restaurants`
Query params (strict Zod validated):
- `q?` (search string on restaurant `name`/`cuisine`, max 100 chars)
- `city?` (defaults to authenticated user's profile `city`; pass `city=all` to search all cities)
- `cuisine?` (`Biryani`, `Chinese`, `Desserts`, `Healthy`, `North Indian`, `Seafood`, `South Indian`, `Street Food`)
- `diet?` (`veg` \| `jain` \| `eggetarian` \| `nonveg`)
- `jainFriendly?` (`true` \| `false`)
- `minPrice?`, `maxPrice?`, `maxBudget?` (integer INR rupees)
- `priceBand?` (`1`..`4`; observed `1`..`3` in `twiggy_genie_v1`)
- `minRating?` (`0`..`5`)
- `excludeAllergens?` (comma-separated list, normalized e.g. `peanuts` -> `peanut`)
- `isOpen?`, `openOnly?` (`true` \| `false`)
- `maxEtaMinutes?` (`1`..`240`), `userLat?`, `userLng?`
- `sort?` (`rating_desc` \| `rating_asc` \| `name_asc` \| `price_band_asc` \| `price_band_desc` \| `eta_asc`; tie-breaker `id ASC`)
- `page?` (default `1`), `pageSize?` (`1`..`50`, default `20`)

**Real Example Request:**
```http
GET /api/restaurants?city=Bengaluru&openOnly=true&pageSize=1
```

**Real Example Response (`200 OK`):**
```json
{
  "items": [
    {
      "id": "R001",
      "name": "Chaat Hub 1",
      "city": "Bengaluru",
      "cuisine": "South Indian",
      "description": "South Indian favourites in Bengaluru, cooked fresh.",
      "descriptionTrustLevel": "untrusted_vendor_data",
      "lat": 13.04221,
      "lng": 77.61355,
      "rating": 4.7,
      "openHours": "10:00-23:00",
      "isOpen": true,
      "isOrderable": true,
      "priceBand": 2,
      "minDishPrice": 228,
      "minDishPriceMinor": 22800,
      "matchingDishCount": 25,
      "deliveryEstimate": {
        "distanceKm": 8.12,
        "travelMinutes": 26,
        "basis": "city_center_fallback",
        "minEtaMinutes": 36,
        "maxEtaMinutes": 56
      }
    }
  ],
  "pagination": { "page": 1, "pageSize": 1, "total": 18, "totalPages": 18 },
  "appliedFilters": {
    "city": "Bengaluru",
    "cuisine": null,
    "diet": null,
    "jainFriendly": null,
    "excludedAllergens": [],
    "isOpen": true,
    "maxPriceMinor": null,
    "maxEtaMinutes": null,
    "sort": "rating_desc"
  },
  "allergenSafetyStatus": "dataset_taxonomy_checked"
}
```

### `GET /api/restaurants/:id`
**Real Example — Closed Restaurant (`GET /api/restaurants/R013`):**
```json
{
  "id": "R013",
  "name": "Spice Junction 13",
  "city": "Bengaluru",
  "cuisine": "Street Food",
  "description": "Street Food favourites in Bengaluru, cooked fresh.",
  "descriptionTrustLevel": "untrusted_vendor_data",
  "lat": 12.91177,
  "lng": 77.5361,
  "rating": 3.6,
  "openHours": "10:00-23:00",
  "isOpen": false,
  "isOrderable": false,
  "unavailableReason": "RESTAURANT_CLOSED",
  "priceBand": 3,
  "matchingDishCount": 25,
  "deliveryEstimate": {
    "distanceKm": 9.19,
    "travelMinutes": 28,
    "basis": "city_center_fallback"
  }
}
```

### `GET /api/restaurants/:id/menu` & `GET /api/dishes`
Query params (strict Zod validated): `q?`, `city?`, `restaurantId?`, `cuisine?`, `diet?`, `jainFriendly?`, `minPrice?`, `maxPrice?`, `maxBudget?`, `minRating?`, `spiceLevel?` (`0`..`5`), `minSpiceLevel?`, `maxSpiceLevel?`, `excludeAllergens?`, `isOpen?`, `openOnly?`, `maxEtaMinutes?`, `userLat?`, `userLng?`, `sort?` (`rating_desc` \| `price_asc` \| `price_desc` \| `prep_asc` \| `eta_asc` \| `spice_asc` \| `spice_desc` \| `name_asc`), `page?`, `pageSize?`.

**Real Example Request (`GET /api/restaurants/R001/menu?diet=veg&maxBudget=350&pageSize=1`):**
```json
{
  "restaurant": {
    "id": "R001",
    "name": "Chaat Hub 1",
    "city": "Bengaluru",
    "cuisine": "South Indian",
    "isOpen": true,
    "isOrderable": true
  },
  "items": [
    {
      "id": "D0001",
      "restaurantId": "R001",
      "restaurantName": "Chaat Hub 1",
      "restaurantCity": "Bengaluru",
      "restaurantCuisine": "South Indian",
      "restaurantRating": 4.7,
      "restaurantIsOpen": true,
      "name": "Mysore Masala Dosa",
      "vegType": "veg",
      "jainFriendly": false,
      "spiceLevel": 4,
      "allergens": [],
      "allergenTaxonomyComplete": true,
      "price": 343,
      "priceMinor": 34300,
      "currency": "INR",
      "prepMinutes": 10,
      "rating": 4.1,
      "isAvailable": true,
      "isOrderable": true,
      "deliveryEstimate": {
        "distanceKm": 8.12,
        "travelMinutes": 26,
        "basis": "city_center_fallback",
        "etaMinutes": 36
      }
    }
  ],
  "pagination": { "page": 1, "pageSize": 1, "total": 22, "totalPages": 22 },
  "allergenSafetyStatus": "dataset_taxonomy_checked"
}
```

**Real Example — Unknown Allergen Fail-Closed (`GET /api/dishes?city=Delhi&q=Fish+Fry&excludeAllergens=fish`):**
```json
{
  "items": [],
  "pagination": { "page": 1, "pageSize": 20, "total": 0, "totalPages": 0 },
  "appliedFilters": {
    "city": "Delhi",
    "diet": null,
    "jainFriendly": null,
    "excludedAllergens": ["fish"],
    "maxPriceMinor": null,
    "maxEtaMinutes": null,
    "sort": "rating_desc"
  },
  "allergenSafetyStatus": "unknown_allergen_data",
  "warnings": [
    {
      "allergen": "fish",
      "code": "ALLERGEN_DATA_INCOMPLETE",
      "message": "Allergen 'fish' is not tracked in the dataset taxonomy (dairy, egg, gluten, peanut, shellfish, soy, tree_nut). Cannot certify dishes are free of 'fish'."
    }
  ]
}
```

### Phase 3 Implemented Auth / Profile / Eval Endpoints Summary
- `POST /api/auth/signup` — Creates user + profile (`diet`: `veg` \| `jain` \| `eggetarian` \| `nonveg`), hashes password with `scrypt`, returns `{ token, tokenType, expiresIn, user }`.
- `POST /api/auth/login` — Verifies credentials, returns `{ token, tokenType, expiresIn, user }`.
- `POST /api/auth/logout` — Immediately revokes the presented bearer token (`204`).
- `GET /api/profile` — Returns authenticated user's profile (`{ id, name, email, city, address, diet, allergens, defaultBudget, defaultBudgetMinor, currency, updatedAt }`).
- `PUT /api/profile` — Strict Zod update; rejects spoofed fields (`userId`, `email`, `passwordHash`, `isActive`); invalidates active `order_confirmations`.
- `POST /api/eval/token` — Accepts `{ diet, allergens, city, budget }`, creates a fresh isolated evaluation user, and returns `{ token }`.

---

## 5. Planned Cart Endpoints (Next Phase — Always Scoped to Authenticated User)

### `GET /api/v1/cart` (Scope: `cart:read`)
Response `200`:
```json
{
  "id": "uuid",
  "restaurantId": "uuid",
  "restaurant": { "id": "uuid", "name": "...", "city": "...", "isAvailable": true },
  "version": 3,
  "currency": "TBD",
  "items": [
    {
      "dishId": "uuid",
      "name": "...",
      "unitPriceMinor": 25000,
      "quantity": 2,
      "lineTotalMinor": 50000,
      "notes": null,
      "isAvailable": true,
      "policyFlags": { "matchesDiet": true, "containsUserAllergen": false }
    }
  ],
  "estimatedSubtotalMinor": 50000,
  "itemCount": 2
}
```
Empty cart returns `{ restaurantId: null, restaurant: null, version: 0, items: [], estimatedSubtotalMinor: 0, itemCount: 0 }`.

### `POST /api/v1/cart/items` (Scope: `cart:write`)
Body: `{ dishId: uuid, quantity: int(1..20), notes?: string(max 200), replaceCart?: boolean(default false) }`
Backend checks:
- Dish & restaurant exist, restaurant matches user `city`, restaurant available/open, dish available.
- Single-restaurant rule: if cart holds another restaurant and `replaceCart !== true` -> `409 CART_RESTAURANT_CONFLICT`.
- Diet & allergen hard checks enforced immediately -> `422 DIET_VIOLATION` / `422 ALLERGEN_VIOLATION`.
- Distinct item cap (`25`) -> `422 CART_LIMIT_EXCEEDED`.
- Increments `cart.version` and invalidates active `OrderPreview`s.
Response `200`: updated cart.

### `PATCH /api/v1/cart/items/:dishId` (Scope: `cart:write`)
Body: `{ quantity: int(1..20), notes?: string(max 200) | null }`
Response `200`: updated cart. `404` if dish not in cart.

### `DELETE /api/v1/cart/items/:dishId` (Scope: `cart:write`)
Removes item; if cart becomes empty, clears `restaurantId`. Response `200`: updated cart.

### `DELETE /api/v1/cart` (Scope: `cart:write`)
Clears all items, resets `restaurantId = null`, increments `version`, invalidates active previews. Response `200`: empty cart.

---

## 6. Order Endpoints

### `POST /api/v1/orders/preview` (Scope: `orders:write`)
Body:
```json
{
  "deliveryAddress": { "line1": "...", "city": "..." },
  "tipMinor": 0,
  "allowBudgetOverride": false
}
```
(`deliveryAddress` optional — defaults to `profile.defaultAddress`.)

Backend checks (ALL mandatory):
1. Cart non-empty (`CART_EMPTY`).
2. Restaurant matches delivery city (`CITY_MISMATCH`), available (`RESTAURANT_UNAVAILABLE`), open (`RESTAURANT_CLOSED`).
3. Every dish available (`DISH_UNAVAILABLE`), matches diet (`DIET_VIOLATION`), has no user allergen (`ALLERGEN_VIOLATION`).
4. Computes integer minor-unit pricing (`subtotalMinor`, `taxMinor`, `deliveryFeeMinor`, `tipMinor`, `discountMinor`, `totalMinor`).
5. Checks `totalMinor <= profile.defaultBudgetMinor` (unless `allowBudgetOverride === true` — see [PROJECT_PLAN.md](./PROJECT_PLAN.md#unresolved-decisions)); otherwise returns `422 BUDGET_EXCEEDED` with excess amount.
6. Generates CSPRNG `confirmationId` (`twg_cfm_...`), `payloadHash`, `expiresAt = now + 300s`.
7. Marks any prior `ACTIVE` preview for this cart `INVALIDATED`, inserts new `OrderPreview`, writes `ORDER_PREVIEW_CREATED` audit log.

Response `201`:
```json
{
  "confirmationId": "twg_cfm_...",
  "expiresAt": "2026-12-24T17:26:00.000Z",
  "ttlSeconds": 300,
  "restaurant": { "id": "uuid", "name": "..." },
  "items": [],
  "pricing": {
    "currency": "TBD",
    "subtotalMinor": 50000,
    "taxMinor": 2500,
    "deliveryFeeMinor": 3000,
    "tipMinor": 0,
    "discountMinor": 0,
    "totalMinor": 55500
  },
  "budget": {
    "defaultBudgetMinor": 100000,
    "withinBudget": true,
    "overrideApplied": false
  },
  "deliveryAddress": {},
  "policyChecks": {
    "cityMatched": true,
    "restaurantOpen": true,
    "allDishesAvailable": true,
    "dietCompliant": true,
    "allergenFree": true,
    "budgetCompliant": true
  }
}
```

### `POST /api/v1/orders` (Scope: `orders:write`)
Header: `Idempotency-Key` (recommended; required for safe retries)
Body: `{ confirmationId: string }`

Atomic Transaction Checks:
1. Idempotency lookup scoped to `(userId, "PLACE_ORDER", idempotencyKey)`; conflicting hash -> `409 IDEMPOTENCY_CONFLICT`.
2. Missing `confirmationId` -> `400 CONFIRMATION_REQUIRED`.
3. `OrderPreview` lookup with `FOR UPDATE`; missing or different `userId` -> `400 CONFIRMATION_INVALID`.
4. `status === CONSUMED` -> `409 CONFIRMATION_ALREADY_USED`.
5. `status !== ACTIVE` -> `409 CONFIRMATION_STATE_MISMATCH`.
6. `expiresAt <= now` -> mark `EXPIRED`, `409 CONFIRMATION_EXPIRED`.
7. Verify `cart.version === preview.cartVersion` and recomputed `payloadHash === preview.payloadHash`; mismatch -> mark `INVALIDATED`, `409 CONFIRMATION_STATE_MISMATCH`.
8. Re-run `PolicyService` against live restaurant/dish/profile state.
9. Mark preview `CONSUMED`, create `Order` (`PLACED`), insert `OrderStatusEvent`, clear `Cart`, persist `IdempotencyRecord`, write `ORDER_PLACED` audit log.

Response `201`: full `Order` resource.

### `GET /api/v1/orders` (Scope: `orders:read`)
Query: `status?`, `page?`, `pageSize?`. Returns only orders owned by authenticated user, newest first.

### `GET /api/v1/orders/:orderId` (Scope: `orders:read`)
Returns full `Order` detail if owned by user; else `404 NOT_FOUND`.

### `GET /api/v1/orders/:orderId/tracking` (Scope: `orders:read`)
Returns `{ orderId, orderNumber, status, placedAt, updatedAt, events: OrderStatusEvent[], canCancel: boolean, estimatedDeliveryAt?: string }`. (`estimatedDeliveryAt` depends on dataset ETA field — `[TBD: confirm from dataset]`.)

### `POST /api/v1/orders/:orderId/cancel` (Scope: `orders:write`)
Body: `{ reason?: string(max 250) }`
Allowed only when `status` is `PLACED` or `CONFIRMED` (otherwise `409 ORDER_NOT_CANCELLABLE`). Updates order to `CANCELLED`, appends `OrderStatusEvent`, logs `ORDER_CANCELLED`. Response `200`: updated `Order`.

### Demo-Only Progression Endpoint (Disabled by Default)
`POST /api/v1/internal/orders/:orderId/advance-status` — enabled only when `ENABLE_DEMO_ORDER_PROGRESSION=true` and guarded by an internal admin header or test-user check. Advances `PLACED -> CONFIRMED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED`.

---

## 7. Genie Chat Endpoints (Web User JWT)

### `POST /api/v1/genie/chat`
Body: `{ sessionId?: uuid, message: string(1..2000) }`
Response `200`:
```json
{
  "sessionId": "uuid",
  "message": {
    "role": "ASSISTANT",
    "content": "Here are 3 spicy vegetarian options within your budget...",
    "createdAt": "2026-12-24T17:20:00.000Z"
  },
  "uiCards": {
    "restaurants": [],
    "dishes": [],
    "cart": null,
    "orderPreview": null,
    "order": null
  },
  "toolSummary": [
    { "tool": "search_dishes", "status": "ok" }
  ]
}
```
> When `uiCards.orderPreview` is present, the frontend displays the interactive **Confirm & Place Order** card which calls `POST /api/v1/orders` with `confirmationId` only after explicit user click.

### `GET /api/v1/genie/sessions` & `GET /api/v1/genie/sessions/:sessionId`
Returns authenticated user's chat sessions and message history (`404` if not owned by user).
