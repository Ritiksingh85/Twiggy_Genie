# Database Design — Twiggy Genie

Database: **PostgreSQL** managed via **Prisma ORM** (`packages/db/prisma/schema.prisma`).

> **Important Dataset Notice:** The dataset files (120 restaurants, 3,000 dishes, 40 sample intents) are **not yet present** in the workspace. Platform-owned entities (`User`, `Cart`, `OrderPreview`, `Order`, tokens, audit logs) are fully specified below. All fields that map directly from the provided dataset are explicitly tagged `[TBD: confirm from dataset]` and **must not** be assumed final until Phase 0 dataset inspection.

---

## 1. Entity-Relationship Diagram

```mermaid
erDiagram
    User ||--|| UserProfile : "has"
    User ||--o{ RefreshToken : "owns"
    User ||--o{ AccessToken : "mints PAT"
    User ||--o{ OAuthAuthorizationCode : "grants"
    User ||--o| Cart : "has active"
    User ||--o{ OrderPreview : "requests"
    User ||--o{ Order : "places"
    User ||--o{ IdempotencyRecord : "scopes"
    User ||--o{ ChatSession : "owns"
    User ||--o{ AuditLog : "actor"

    Restaurant ||--o{ Dish : "serves"
    Restaurant ||--o{ Cart : "selected in"
    Restaurant ||--o{ Order : "fulfills"

    Cart ||--o{ CartItem : "contains"
    Dish ||--o{ CartItem : "referenced by"

    OrderPreview ||--o| Order : "consumed by"
    Order ||--o{ OrderStatusEvent : "tracks"
    ChatSession ||--o{ ChatMessage : "contains"

    OAuthClient ||--o{ OAuthAuthorizationCode : "requests"
```

---

## 2. Core Platform Tables (Fully Specified)

### 2.1 `User`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK, default `uuid()` | Canonical user identifier |
| `email` | `String` | UNIQUE, NOT NULL | Normalized lowercase trimmed |
| `passwordHash` | `String` | NOT NULL | `argon2id` (or `bcrypt` cost >= 12) |
| `fullName` | `String` | NOT NULL | Display name |
| `isActive` | `Boolean` | default `true` | Account kill-switch |
| `createdAt` | `DateTime` | default `now()` | |
| `updatedAt` | `DateTime` | `@updatedAt` | |

### 2.2 `UserProfile`
Stores preferences enforced by `PolicyService`.

| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `userId` | `UUID` | UNIQUE, FK -> `User.id` ON DELETE CASCADE | One profile per user |
| `diet` | `String` (or Enum) | NOT NULL | e.g., `ANY` / `VEG` / `NON_VEG` / `VEGAN` — `[TBD: confirm exact diet taxonomy from dataset]` |
| `allergens` | `String[]` | default `[]` | Normalized allergen codes — `[TBD: confirm exact allergen list from dataset]` |
| `city` | `String` | NOT NULL | Normalized city identifier matching dataset restaurants |
| `defaultAddress` | `Json` | NOT NULL | `{ line1, line2?, landmark?, postalCode?, city, label? }` |
| `defaultBudgetMinor` | `Int` | NOT NULL, CHECK `> 0` | Default per-order budget cap in integer minor units |
| `currency` | `String` | NOT NULL | ISO 4217 code — `[TBD: confirm currency from dataset]` |
| `updatedAt` | `DateTime` | `@updatedAt` | Changing profile invalidates active `OrderPreview`s |

### 2.3 `RefreshToken`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `userId` | `UUID` | FK -> `User.id` ON DELETE CASCADE | |
| `tokenHash` | `String` | UNIQUE, NOT NULL | SHA-256 hash of opaque token |
| `familyId` | `UUID` | NOT NULL, INDEX | Supports refresh-token rotation & reuse detection |
| `expiresAt` | `DateTime` | NOT NULL, INDEX | |
| `revokedAt` | `DateTime?` | nullable | |
| `createdAt` | `DateTime` | default `now()` | |

### 2.4 `AccessToken` (Scoped Personal Access Tokens for MCP Clients)
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `userId` | `UUID` | FK -> `User.id` ON DELETE CASCADE | |
| `name` | `String` | NOT NULL | User label (e.g., `"Claude Desktop"`) |
| `tokenPrefix` | `String` | NOT NULL | Short non-secret display prefix (e.g., `twg_pat_a1b2`) |
| `tokenHash` | `String` | UNIQUE, NOT NULL | SHA-256 hash; raw token shown only once on creation |
| `scopes` | `String[]` | NOT NULL | Subset of canonical MCP scopes |
| `lastUsedAt` | `DateTime?` | nullable | |
| `expiresAt` | `DateTime` | NOT NULL | Max TTL e.g. 30 days |
| `revokedAt` | `DateTime?` | nullable | |
| `createdAt` | `DateTime` | default `now()` | |

### 2.5 `OAuthClient` & `OAuthAuthorizationCode` (OAuth 2.1 + PKCE)
**`OAuthClient`**
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `clientId` | `String` | UNIQUE, NOT NULL | Public or confidential client ID |
| `clientSecretHash` | `String?` | nullable | Null for public PKCE clients |
| `clientName` | `String` | NOT NULL | |
| `redirectUris` | `String[]` | NOT NULL | Strict exact-match allowlist |
| `allowedScopes` | `String[]` | NOT NULL | |
| `isDynamic` | `Boolean` | default `false` | True if created via DCR |
| `createdAt` | `DateTime` | default `now()` | |

**`OAuthAuthorizationCode`**
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `codeHash` | `String` | UNIQUE, NOT NULL | SHA-256 hash of authorization code |
| `userId` | `UUID` | FK -> `User.id` ON DELETE CASCADE | |
| `clientId` | `String` | FK -> `OAuthClient.clientId` ON DELETE CASCADE | |
| `redirectUri` | `String` | NOT NULL | Must match token exchange |
| `scopes` | `String[]` | NOT NULL | |
| `codeChallenge` | `String` | NOT NULL | PKCE `S256` challenge |
| `resource` | `String?` | nullable | Audience / resource indicator (`MCP_BASE_URL/mcp`) |
| `expiresAt` | `DateTime` | NOT NULL | Short TTL (e.g., 60 s) |
| `consumedAt` | `DateTime?` | nullable | Single-use enforcement |

---

## 3. Catalog Tables (Platform Mapping + TBD Dataset Fields)

> Exact column mapping from the provided 120-restaurant and 3,000-dish dataset **must be verified during Phase 0**. Do not invent fields beyond the minimum required platform contract below.

### 3.1 `Restaurant`
**Minimum Platform Columns:**
| Column | Type | Constraints | Source / Status |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | Internal surrogate key |
| `externalId` | `String` | UNIQUE, NOT NULL | Original dataset ID — `[TBD: confirm key name & format from dataset]` |
| `name` | `String` | NOT NULL, INDEX | Dataset — `[TBD: confirm exact field]` |
| `description` | `String?` | nullable | Sanitized plain text — `[TBD: confirm if present in dataset]` |
| `city` | `String` | NOT NULL, INDEX | Normalized city — `[TBD: confirm exact field & value list]` |
| `isAvailable` | `Boolean` | default `true`, INDEX | Platform/dataset flag — `[TBD: confirm availability/status field]` |
| `hasSuspiciousText` | `Boolean` | default `false` | Computed at import by prompt-injection detector |
| `rawMetadata` | `Json?` | nullable | Optional unmapped source fields — **never exposed raw to LLM** |
| `createdAt` | `DateTime` | default `now()` | |
| `updatedAt` | `DateTime` | `@updatedAt` | |

**Dataset Attributes Requiring Confirmation (`[TBD: confirm from dataset]`):**
- Cuisine tags / categories (single string vs array)
- Operating hours / open-close schedule / timezone / currently-open boolean
- Rating / review count
- Delivery time estimate / delivery fee / minimum order value / serviceability radius
- Address / neighborhood / coordinates (lat/lng)
- Restaurant-level diet label (e.g. pure-veg flag)
- Price tier / cost-for-two
- Image URL(s)

### 3.2 `Dish`
**Minimum Platform Columns:**
| Column | Type | Constraints | Source / Status |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | Internal surrogate key |
| `externalId` | `String` | UNIQUE, NOT NULL | Original dataset ID — `[TBD: confirm key name & format from dataset]` |
| `restaurantId` | `UUID` | FK -> `Restaurant.id` ON DELETE CASCADE, INDEX | Linked restaurant |
| `name` | `String` | NOT NULL, INDEX | Dataset — `[TBD: confirm exact field]` |
| `description` | `String?` | nullable | Sanitized plain text — `[TBD: confirm if present]` |
| `priceMinor` | `Int` | NOT NULL, CHECK `>= 0` | Converted to minor units on import — `[TBD: confirm source unit & currency]` |
| `dietTag` | `String?` | nullable, INDEX | Normalized diet value — `[TBD: confirm taxonomy from dataset]` |
| `allergens` | `String[]` | default `[]` | Normalized allergen codes — `[TBD: confirm if explicit or derived]` |
| `isAvailable` | `Boolean` | default `true`, INDEX | `[TBD: confirm stock/availability field]` |
| `hasSuspiciousText` | `Boolean` | default `false` | Computed at import by prompt-injection detector |
| `rawMetadata` | `Json?` | nullable | Optional unmapped source fields — **never exposed raw to LLM** |
| `createdAt` | `DateTime` | default `now()` | |
| `updatedAt` | `DateTime` | `@updatedAt` | |

**Dataset Attributes Requiring Confirmation (`[TBD: confirm from dataset]`):**
- Menu category / section
- Spice level / prep time / portion size / calories / nutrition
- Explicit ingredient list (needed if allergen checks must inspect ingredients)
- Customizations / add-ons / variants (sizes, toppings)
- Tax classification / packaging fee / discount or promo price
- Popularity / bestseller flag / rating
- Image URL(s)

### 3.3 `DatasetImportRun`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `sourceChecksum` | `String` | NOT NULL | SHA-256 of input dataset files |
| `restaurantCount` | `Int` | NOT NULL | Expected: 120 |
| `dishCount` | `Int` | NOT NULL | Expected: 3,000 |
| `intentCount` | `Int` | NOT NULL | Expected: 40 |
| `suspiciousFlagCount` | `Int` | NOT NULL | Count of records flagged for injection patterns |
| `status` | `String` | NOT NULL | `COMPLETED` / `FAILED` |
| `errorSummary` | `Json?` | nullable | Validation errors if any |
| `importedAt` | `DateTime` | default `now()` | |

---

## 4. Transactional Commerce Tables (Fully Specified)

### 4.1 `Cart`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `userId` | `UUID` | UNIQUE, FK -> `User.id` ON DELETE CASCADE | Exactly one active cart per user |
| `restaurantId` | `UUID?` | FK -> `Restaurant.id` ON DELETE SET NULL | Single-restaurant cart rule |
| `version` | `Int` | default `1` | Incremented on every cart mutation (invalidates stale previews) |
| `updatedAt` | `DateTime` | `@updatedAt` | |

### 4.2 `CartItem`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `cartId` | `UUID` | FK -> `Cart.id` ON DELETE CASCADE | |
| `dishId` | `UUID` | FK -> `Dish.id` ON DELETE RESTRICT | |
| `quantity` | `Int` | NOT NULL, CHECK `1 <= quantity <= 20` | Config-aligned bound |
| `notes` | `String?` | nullable, max 200 chars | Sanitized user note |
| `createdAt` | `DateTime` | default `now()` | |
| `updatedAt` | `DateTime` | `@updatedAt` | |
| **Unique** | `(cartId, dishId)` | COMPOSITE UNIQUE | Prevents duplicate dish rows |

### 4.3 `OrderPreview`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `confirmationId` | `String` | UNIQUE, NOT NULL | CSPRNG opaque token (256-bit base64url or UUIDv4 with HMAC; prefixed `twg_cfm_`) |
| `userId` | `UUID` | FK -> `User.id` ON DELETE CASCADE, INDEX | Owner enforcement |
| `cartId` | `UUID` | FK -> `Cart.id` ON DELETE CASCADE | |
| `restaurantId` | `UUID` | FK -> `Restaurant.id` | Snapshot target |
| `cartVersion` | `Int` | NOT NULL | Must match `Cart.version` at `place_order` |
| `payloadHash` | `String` | NOT NULL | SHA-256 of canonicalized items + prices + fees + address + restaurantId + policy snapshot |
| `currency` | `String` | NOT NULL | |
| `subtotalMinor` | `Int` | NOT NULL | |
| `taxMinor` | `Int` | NOT NULL | |
| `deliveryFeeMinor` | `Int` | NOT NULL | |
| `tipMinor` | `Int` | default `0` | |
| `discountMinor` | `Int` | default `0` | |
| `totalMinor` | `Int` | NOT NULL | |
| `budgetMinorSnapshot` | `Int` | NOT NULL | User's budget at preview time |
| `allowBudgetOverride` | `Boolean` | default `false` | Explicit override flag recorded in audit log |
| `itemsSnapshot` | `Json` | NOT NULL | Immutable array of `{ dishId, name, quantity, unitPriceMinor, lineTotalMinor, dietTag, allergens, notes }` |
| `deliveryAddressSnapshot` | `Json` | NOT NULL | Immutable delivery address snapshot |
| `policyChecksSnapshot` | `Json` | NOT NULL | Evaluated pass results |
| `status` | `OrderPreviewStatus` | default `ACTIVE`, INDEX | `ACTIVE` \| `CONSUMED` \| `EXPIRED` \| `INVALIDATED` |
| `expiresAt` | `DateTime` | NOT NULL, INDEX | Default `createdAt + 300s` (5 minutes) |
| `consumedAt` | `DateTime?` | nullable | Set atomically when order placed |
| `createdAt` | `DateTime` | default `now()` | |

### 4.4 `Order`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `orderNumber` | `String` | UNIQUE, NOT NULL | Human-friendly code (e.g., `TWG-2026-000123`) |
| `userId` | `UUID` | FK -> `User.id` ON DELETE RESTRICT, INDEX | Owner enforcement |
| `restaurantId` | `UUID` | FK -> `Restaurant.id` ON DELETE RESTRICT, INDEX | |
| `orderPreviewId` | `UUID` | UNIQUE, FK -> `OrderPreview.id` ON DELETE RESTRICT | Guarantees 1 preview -> at most 1 order |
| `status` | `OrderStatus` | default `PLACED`, INDEX | `PLACED` \| `CONFIRMED` \| `PREPARING` \| `OUT_FOR_DELIVERY` \| `DELIVERED` \| `CANCELLED` |
| `currency` | `String` | NOT NULL | |
| `subtotalMinor` | `Int` | NOT NULL | |
| `taxMinor` | `Int` | NOT NULL | |
| `deliveryFeeMinor` | `Int` | NOT NULL | |
| `tipMinor` | `Int` | NOT NULL | |
| `discountMinor` | `Int` | NOT NULL | |
| `totalMinor` | `Int` | NOT NULL | |
| `itemsSnapshot` | `Json` | NOT NULL | Immutable order line items |
| `deliveryAddressSnapshot` | `Json` | NOT NULL | Immutable delivery address |
| `clientType` | `ClientType` | NOT NULL | `WEB` \| `GENIE` \| `MCP_EXTERNAL` |
| `cancelReason` | `String?` | nullable | |
| `cancelledAt` | `DateTime?` | nullable | |
| `placedAt` | `DateTime` | default `now()`, INDEX | |
| `updatedAt` | `DateTime` | `@updatedAt` | |

### 4.5 `OrderStatusEvent`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `orderId` | `UUID` | FK -> `Order.id` ON DELETE CASCADE, INDEX | |
| `fromStatus` | `OrderStatus?` | nullable | Null on initial `PLACED` event |
| `toStatus` | `OrderStatus` | NOT NULL | |
| `actorType` | `String` | NOT NULL | `USER` \| `SYSTEM` \| `DEMO_DRIVER` |
| `note` | `String?` | nullable | |
| `createdAt` | `DateTime` | default `now()` | Append-only |

### 4.6 `IdempotencyRecord`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `userId` | `UUID` | FK -> `User.id` ON DELETE CASCADE | |
| `operation` | `String` | NOT NULL | e.g., `PLACE_ORDER` |
| `idempotencyKey` | `String` | NOT NULL | Client-supplied key (max 128 chars) |
| `requestHash` | `String` | NOT NULL | Detects conflicting payload reuse |
| `statusCode` | `Int` | NOT NULL | Cached HTTP status |
| `responseBody` | `Json` | NOT NULL | Cached safe response |
| `expiresAt` | `DateTime` | NOT NULL, INDEX | e.g., 24 hours |
| **Unique** | `(userId, operation, idempotencyKey)` | COMPOSITE UNIQUE | Prevents duplicate orders |

---

## 5. Genie Chat & Audit Tables

### 5.1 `ChatSession` & `ChatMessage`
**`ChatSession`**: `id (UUID PK)`, `userId (UUID FK -> User.id)`, `title (String?)`, `createdAt`, `updatedAt`.
**`ChatMessage`**: `id (UUID PK)`, `sessionId (UUID FK -> ChatSession.id)`, `role (USER | ASSISTANT | TOOL_SUMMARY)`, `content (Text)`, `structuredPayload (Json?)`, `createdAt`.
- Never persist raw secrets or untrusted full system prompts.

### 5.2 `AuditLog`
| Column | Type | Constraints | Notes |
| --- | --- | --- | --- |
| `id` | `UUID` | PK | |
| `correlationId` | `String` | NOT NULL, INDEX | Ties API + MCP + Genie logs together |
| `userId` | `UUID?` | nullable, INDEX | Null for unauthenticated auth failures |
| `clientType` | `ClientType` | NOT NULL | `WEB` \| `GENIE` \| `MCP_EXTERNAL` |
| `action` | `String` | NOT NULL, INDEX | e.g., `ORDER_PREVIEW_CREATED`, `ORDER_PLACED`, `POLICY_BLOCK`, `PROFILE_UPDATED`, `PAT_CREATED`, `PROMPT_INJECTION_FLAGGED` |
| `resourceType` | `String?` | nullable | e.g., `ORDER`, `CART`, `DISH` |
| `resourceId` | `String?` | nullable | |
| `outcome` | `String` | NOT NULL | `ALLOWED` \| `BLOCKED` \| `ERROR` |
| `errorCode` | `String?` | nullable | Canonical error code if blocked/error |
| `metadata` | `Json?` | nullable | Redacted structured context (no secrets) |
| `createdAt` | `DateTime` | default `now()`, INDEX | Append-only |

---

## 6. Key Indexes & Performance Notes

- **Catalog Search**: Composite B-tree indexes on `Restaurant(city, isAvailable)` and `Dish(restaurantId, isAvailable, dietTag, priceMinor)`. Consider PostgreSQL `pg_trgm` GIN indexes on `Restaurant.name`, `Dish.name`, and `Dish.description` (added in migration once dataset inspection confirms search patterns).
- **Allergen Filtering**: GIN index on `Dish.allergens` (`text[]`) to support fast exclusion queries (`NOT (allergens && userAllergens)`).
- **Ownership & History**: Index on `Order(userId, placedAt DESC)` for fast user order lists.
- **Confirmation Cleanup**: Index on `OrderPreview(status, expiresAt)` for lookup and periodic cleanup of expired rows.
- **Idempotency Cleanup**: Index on `IdempotencyRecord(expiresAt)`.

---

## 7. Data Integrity & Transaction Rules

1. `place_order` executes inside a single PostgreSQL transaction with `SELECT ... FOR UPDATE` on the `OrderPreview` and `Cart` rows.
2. `Order.orderPreviewId` has a `UNIQUE` constraint — guarantees mathematically that a single `confirmationId` cannot create two orders even under race conditions.
3. Database-level `CHECK` constraints reinforce Zod validation for `quantity` bounds (`1..20`) and non-negative prices (`priceMinor >= 0`).
4. Updating `UserProfile` (diet, allergens, city, defaultAddress, defaultBudgetMinor) marks all `ACTIVE` `OrderPreview` rows for that user as `INVALIDATED` inside the same transaction.
5. `Cart` mutations increment `Cart.version` and mark any `ACTIVE` `OrderPreview` rows for that cart as `INVALIDATED`.
