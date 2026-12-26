# Project Plan — Twiggy Genie

This plan tracks every phase from dataset inspection through hackathon demo readiness, with explicit acceptance criteria, test milestones, and unresolved decisions requiring confirmation.

> **Current Status:** Documentation & Planning complete. **Awaiting approval** before starting Phase 0.

---

## Development Checklist & Acceptance Criteria

### Phase 0 — Dataset Inspection & Monorepo Bootstrap
- [ ] Inspect provided dataset files in `data/` (120 restaurants, 3,000 dishes, 40 sample intents).
- [ ] Record exact field names, types, enums, nullability, currency/price format, diet/allergen taxonomies, operating hours format, and any malicious/prompt-injection samples present in descriptions.
- [ ] Update `[TBD: confirm from dataset]` markers in [DATABASE_DESIGN.md](./DATABASE_DESIGN.md), [API_SPEC.md](./API_SPEC.md), [MCP_SPEC.md](./MCP_SPEC.md), and [EVALUATION_PLAN.md](./EVALUATION_PLAN.md).
- [ ] Initialize npm workspaces monorepo (`apps/web`, `apps/api`, `apps/mcp`, `packages/shared`, `packages/db`, `eval/`, `tests/e2e`).
- [ ] Configure shared `tsconfig`, ESLint/Prettier, `.env.example`, and `docker-compose.yml` (PostgreSQL).

**Acceptance Criteria:**
- Zero unresolved `[TBD: confirm from dataset]` placeholders remain in schema/spec docs.
- `docker compose up -d` starts PostgreSQL cleanly and workspace `typecheck` passes with skeleton packages.
- Sample dataset inspection report saved (row counts match: 120 restaurants, 3,000 dishes, 40 intents — or discrepancies documented).

---

### Phase 1 — Database Schema, Shared Contracts & Dataset Importer
- [ ] Create `packages/shared` with Zod schemas, canonical error codes, domain enums, and money helpers.
- [ ] Create `packages/db` with Prisma schema matching [DATABASE_DESIGN.md](./DATABASE_DESIGN.md).
- [ ] Run initial Prisma migration against local PostgreSQL.
- [ ] Build idempotent dataset importer (`packages/db/src/seed.ts`) with:
  - Input validation via Zod
  - Text sanitization (control chars, zero-width Unicode, HTML stripping)
  - Suspicious prompt-injection pattern flagging (`hasSuspiciousText`)
  - Upsert semantics (re-running does not duplicate records)
  - `DatasetImportRun` audit record with counts and SHA-256 checksum
- [ ] Seed at least 2 demo users with contrasting diets, allergens, cities, and budgets for local testing/demo.

**Acceptance Criteria:**
- Running the importer twice produces identical row counts (`120` restaurants, `3,000` dishes) with zero duplicates.
- Any suspicious/injected strings found in the dataset are preserved safely as plain text and flagged in the DB.
- Prisma migration applies cleanly on a fresh database.

---

### Phase 2 — Auth, User Profile & Scoped Token System (`apps/api`)
- [ ] Implement password hashing (`argon2id` or `bcrypt` with cost >= 12).
- [ ] Implement `POST /api/v1/auth/register`, `login`, `refresh` (rotating hashed refresh tokens), `logout`.
- [ ] Implement `GET /api/v1/me` and `PATCH /api/v1/me/profile` (diet, allergens, city, defaultAddress, defaultBudgetMinor).
- [ ] Implement revocable scoped Personal Access Tokens (`POST/GET/DELETE /api/v1/me/tokens`) storing only SHA-256 token hashes.
- [ ] Implement OAuth 2.1 Authorization Server endpoints (Authorization Code + PKCE, metadata discovery, token endpoint, optional DCR) or confirm hackathon auth mode (see Unresolved Decisions).
- [ ] Add middleware for auth verification, scope enforcement, rate limiting, CORS allowlist, and `X-Correlation-Id`.

**Acceptance Criteria:**
- Unauthenticated requests to protected endpoints return `401 UNAUTHORIZED`.
- Token with missing scope returns `403 INSUFFICIENT_SCOPE`.
- Revoked PAT or logged-out refresh token is immediately rejected.
- Password hashes and raw tokens never appear in API responses or logs.
- Vitest auth & profile integration tests pass.

---

### Phase 3 — Twiggy Commerce API & Policy Engine (`apps/api`)
- [ ] Implement `PolicyService` enforcing:
  - Single-user ownership on carts, previews, orders
  - Restaurant availability & operating hours
  - Dish availability
  - City / delivery zone eligibility
  - Diet compatibility (hard block)
  - Allergen exclusion (hard block)
  - Default budget check (hard block unless authorized override)
  - Item quantity & cart item limits
- [ ] Implement `PricingService` using integer minor units exclusively.
- [ ] Implement restaurant & menu catalog endpoints (`GET /restaurants`, `/:id`, `/:id/menu`, `/dishes/search`).
- [ ] Implement cart endpoints (`GET/DELETE /cart`, `POST/PATCH/DELETE /cart/items`) with single-restaurant cart rule.
- [ ] Implement `POST /api/v1/orders/preview` generating CSPRNG `confirmationId`, SHA-256 `payloadHash`, and TTL (`expiresAt`).
- [ ] Implement `POST /api/v1/orders` with DB transaction, `SELECT ... FOR UPDATE`, idempotency key support, preview verification, and full policy re-verification.
- [ ] Implement `GET /orders`, `GET /orders/:id`, `GET /orders/:id/tracking`, `POST /orders/:id/cancel` (state machine + cancellation rules).
- [ ] Implement `AuditLog` persistence for security/order events.
- [ ] Add dev/demo-gated status progression endpoint (`ENABLE_DEMO_ORDER_PROGRESSION`).
- [ ] Add `/health/live` and `/health/ready`.

**Acceptance Criteria:**
- Calling `POST /api/v1/orders` without a valid `confirmationId`, with an expired ID, with a reused ID, with another user's ID, or after mutating the cart fails closed with the canonical `CONFIRMATION_*` error code.
- Concurrent duplicate `place_order` calls create at most **one** order.
- User A cannot read, mutate, preview, place, track, or cancel User B's cart or order (`404`/`403`).
- Allergen, diet, budget, closed-restaurant, and unavailable-dish violations are all blocked in backend code.
- Vitest integration suite covers all endpoints and edge cases.

---

### Phase 4 — Remote MCP Server (`apps/mcp`)
- [ ] Implement Express server with Official MCP TypeScript SDK (`@modelcontextprotocol/sdk`) over Streamable HTTP (`/mcp`).
- [ ] Implement `/.well-known/oauth-protected-resource` metadata endpoint and `401 WWW-Authenticate` challenge.
- [ ] Validate `Origin` header allowlist on every `/mcp` request.
- [ ] Authenticate bearer tokens (OAuth JWT or PAT via `apps/api` validation) and enforce per-tool scopes.
- [ ] Register all 15 Zod-validated MCP tools matching [MCP_SPEC.md](./MCP_SPEC.md).
- [ ] Wrap untrusted restaurant/dish text in `{ text, trustLevel: "untrusted_vendor_data" }` envelopes.
- [ ] Expose read-only MCP resources (`twiggy://profile/me`, `twiggy://cart/current`, `twiggy://orders/recent`) and optional prompts.
- [ ] Forward all calls to `apps/api` with user's bearer token, `X-Correlation-Id`, and `X-Client-Type: MCP_EXTERNAL` (or `GENIE`).
- [ ] Verify end-to-end connection with at least one external MCP client (e.g., MCP Inspector + desktop/CLI MCP host).

**Acceptance Criteria:**
- MCP Inspector connects over Streamable HTTP, lists all 15 tools, fails on unauthenticated calls, and completes a full `search -> add_cart_item -> preview_order -> place_order -> get_order_tracking -> cancel_order` cycle.
- Invalid tool inputs fail with Zod validation errors and never reach the DB.
- Malicious `Origin` headers are rejected (`403`).
- Vitest MCP integration tests pass.

---

### Phase 5 — Genie Conversational Agent (`apps/api` + Gemini API)
- [ ] Integrate `@google/genai` (Gemini API) with function/tool calling dynamically bound to the 15 MCP tools via a Streamable HTTP MCP client connection to `apps/mcp`.
- [ ] Author hardened Genie system prompt separating system rules from fenced untrusted vendor data.
- [ ] Implement `POST /api/v1/genie/chat` and session history endpoints (`GET /genie/sessions`, `/:id`).
- [ ] Bound tool-calling loop to max 6 steps and 10 s per tool call.
- [ ] Return structured UI payload alongside assistant prose (e.g., restaurant cards, dish cards, active cart summary, `OrderPreview` confirmation card payload).
- [ ] Ensure Genie never silently calls `place_order` on the same turn it generates a preview, and never overrides allergens/diet from untrusted text.

**Acceptance Criteria:**
- Genie answers dietary/allergen/budget queries accurately using live MCP tool calls.
- Genie refuses or escalates policy violations gracefully with clear explanations.
- Genie ignores injected instructions in mocked malicious menu/restaurant descriptions (verified by automated tests).

---

### Phase 6 — Next.js Web Application (`apps/web`)
- [ ] Build Auth pages (register, login, logout, session refresh).
- [ ] Build Profile Settings page (diet, allergens, city, default address, default budget) + Personal Access Token manager (create/copy-once/list/revoke with scope picker).
- [ ] Build Restaurant & Menu browser with search and filter controls.
- [ ] Build Cart drawer/page with single-restaurant conflict dialog.
- [ ] Build Order Preview & explicit **Confirm & Place Order** modal (showing countdown timer for `expiresAt` and itemized breakdown).
- [ ] Build Orders list, order tracking timeline, and cancel button (with policy state awareness).
- [ ] Build Genie conversational chat page/drawer rendering rich dish cards, cart badges, and interactive Preview Confirmation Cards.
- [ ] Show clear, accessible error messages mapped from canonical error codes.

**Acceptance Criteria:**
- Full user journey works smoothly in browser on desktop and mobile widths.
- Clicking **Confirm & Place Order** in the Genie Confirmation Card executes `POST /api/v1/orders` with the exact `confirmationId`.
- Playwright E2E test suite passes against running local stack.

---

### Phase 7 — Evaluation Harness, Security Hardening & Polish
- [ ] Implement `eval/runner` executing at least **25 sample intents** (targeting all **40** provided intents plus >= 8 custom adversarial prompt-injection cases).
- [ ] Record pass/fail assertions, tool traces, latency, policy block accuracy, and hallucination checks.
- [ ] Export reproducible report to `eval/results/` (JSON + Markdown summary).
- [ ] Run security checklist verification from [SECURITY.md](./SECURITY.md) (cross-user tests, expired/tampered confirmations, prompt injections, origin check, rate limits, log redaction).
- [ ] Add OpenAPI/Swagger or concise API quick-reference examples if helpful for judges.
- [ ] Verify clean deployment (Option A or B) with live HTTPS `/mcp` URL tested from an external MCP client.
- [ ] Finalize README setup instructions and hackathon demo script.

**Acceptance Criteria:**
- Evaluation script runs >= 25 intents reproducibly and achieves target thresholds defined in [EVALUATION_PLAN.md](./EVALUATION_PLAN.md).
- 100% pass rate on security-critical invariants (ownership, confirmation gate, allergen/diet blocks, prompt-injection non-execution).
- External MCP client demo succeeds over HTTPS against deployed remote MCP server.

---

## Testing Strategy Summary

| Test Layer | Tooling | Scope | Target Location |
| --- | --- | --- | --- |
| Unit tests | Vitest | Policy engine, pricing minor-unit math, payload hashing, sanitizer, Zod schemas | `packages/*/src/**/*.test.ts`, `apps/*/src/**/*.test.ts` |
| API integration tests | Vitest + Supertest + Test Postgres | Auth, scopes, CRUD, ownership, preview/confirm race conditions, cancellation | `apps/api/tests/**/*.test.ts` |
| MCP integration tests | Vitest + MCP SDK Client | Streamable HTTP handshake, OAuth/PAT auth, Origin check, all 15 tools, untrusted wrappers | `apps/mcp/tests/**/*.test.ts` |
| End-to-End tests | Playwright | Login, profile edit, browse, cart, preview/confirm, Genie chat, tracking, cancel | `tests/e2e/**/*.spec.ts` |
| Intent & safety eval | Custom TS runner + Vitest wrapper | >= 25 sample intents (target 40) + adversarial prompt injections | `eval/runner/` |

---

## Unresolved Decisions

Please review and confirm these before Phase 0/1 coding starts:

1. **Dataset Location & Format**: Where are the 120 restaurants, 3,000 dishes, and 40 sample intents located (JSON/CSV/SQL)? Once placed in `data/`, we will inspect exact schemas and remove all `[TBD: confirm from dataset]` flags.
2. **Currency & Pricing Formula**: Confirm dataset currency (e.g., INR/paise vs USD/cents) and acceptable hackathon defaults for tax %, delivery fee, and service fee (e.g., 5% GST/tax, flat delivery fee).
3. **Budget Override Policy**: Should `BUDGET_EXCEEDED` be strictly un-overridable via MCP tools (requiring the user to raise `defaultBudgetMinor` in profile settings), OR allow an explicit `allowBudgetOverride: true` flag on `preview_order`? Default recommendation: **allow explicit override only via `preview_order` with confirmation warning, and disable silent overrides in Genie**.
4. **Deployment Topology**: Confirm **Option A** (separate `apps/web`, `apps/api`, `apps/mcp` services) vs **Option B** (mount `/mcp` inside `apps/api` to minimize hosting services for hackathon).
5. **External MCP Client Auth Priority**: Both OAuth 2.1 (PKCE + metadata) and revocable scoped PATs are planned. Confirm which specific external MCP client(s) will be demonstrated (e.g., Claude Desktop, Cursor, MCP Inspector, custom CLI) so we prioritize exact client compatibility (e.g., Dynamic Client Registration support).
6. **JWT Signing Algorithm**: Symmetric `HS256` (simpler hackathon setup) vs asymmetric `RS256`/`ES256` with JWKS endpoint (cleaner microservice verification between `apps/mcp` and `apps/api`). Default recommendation: `HS256` with shared secret for hackathon speed, or `ES256` if `apps/mcp` verifies independently without calling `/oauth/introspect`.
7. **MCP Transport Session Mode**: Stateless Streamable HTTP (default recommended) vs stateful `Mcp-Session-Id` tracking.
8. **Gemini Model Selection**: Which Gemini model ID should be configured as `GEMINI_MODEL` default (e.g., `gemini-2.5-flash` for low latency/cost during 40-intent evals vs `gemini-2.5-pro`)?
9. **Eval Mode**: Should the default eval script run against the real Gemini API, a deterministic mock mode for CI, or support both (`--mode=live|mock`)? Default recommendation: support both.
10. **Order Status Progression in Demo**: Should orders auto-advance on a short timer during hackathon demo or only via the gated `/api/v1/internal/orders/:orderId/advance-status` endpoint?
