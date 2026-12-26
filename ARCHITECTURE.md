# Architecture — Twiggy Genie

## 1. Architectural Principles

1. **Single Source of Truth for Rules**: Every business, dietary, allergen, budget, ownership, availability, and confirmation rule lives inside the backend Commerce API / domain policy layer (`apps/api`). Neither Genie nor external MCP clients are trusted to enforce rules.
2. **Tool Parity**: Genie uses the **same remote MCP server (`/mcp`)** via Streamable HTTP as external MCP clients. There is no privileged "backdoor" API for Genie.
3. **Explicit State Transitions & Preview Gate**: Order placement is a two-phase commit at the UX/protocol layer (`preview_order` -> user confirmation -> `place_order`) backed by a server-issued, single-use, TTL-bound `confirmationId` and a SHA-256 `payloadHash`.
4. **Defense Against Prompt Injection**: Untrusted vendor strings (restaurant names/descriptions, dish descriptions, ingredient notes) are sanitized on import, wrapped as untrusted data in tool outputs, fenced in LLM prompts, and prevented from bypassing backend policies.
5. **Fail-Closed Security**: Missing auth, expired tokens, insufficient scopes, missing/mismatched `confirmationId`, or uncertain policy checks always fail closed with structured error codes.
6. **Dataset-Driven Modeling**: Dataset-specific attributes remain marked `[TBD: confirm from dataset]` until the provided files are inspected.

---

## 2. System Context & Component Diagram

```mermaid
flowchart LR
    subgraph Clients["Clients"]
        UserWeb["User Browser (Next.js UI)"]
        ExtMCP["External MCP Client (IDE / CLI / Assistant)"]
    end

    subgraph Platform["Twiggy Genie Platform"]
        Web["apps/web (Next.js App Router :3000)"]
        API["apps/api (Express REST + OAuth + Genie :4000)"]
        MCP["apps/mcp (Express MCP Streamable HTTP :4001)"]
        Policy["Domain Policy & Order Services"]
        Shared["packages/shared (Zod Schemas & Error Codes)"]
        DBPkg["packages/db (Prisma ORM)"]
    end

    subgraph DataAndAI["External & Data Systems"]
        PG[("PostgreSQL")]
        Gemini["Gemini API (Tool Calling)"]
    end

    UserWeb --> Web
    Web --> API
    API --> Gemini
    API -->|"MCP Streamable HTTP (User Scoped Token)"| MCP
    ExtMCP -->|"MCP Streamable HTTP (OAuth 2.1 / PAT)"| MCP
    MCP -->|"Authenticated Internal HTTP /api/v1"| API
    API --> Policy
    Policy --> DBPkg
    DBPkg --> PG
    API -.-> Shared
    MCP -.-> Shared
    Web -.-> Shared
```

---

## 3. Component Responsibilities

| Component | Stack | Responsibilities | Does NOT Do |
| --- | --- | --- | --- |
| `apps/web` | Next.js, React, TypeScript | Auth flows, profile editor (diet, allergens, city, address, budget), restaurant/menu browser, cart UI, order preview confirmation modal, tracking view, Genie chat panel, PAT management UI | Hold secrets, call PostgreSQL directly, enforce authoritative policy |
| `apps/api` | Node.js, Express, TypeScript | REST Commerce API (`/api/v1`), Auth & OAuth 2.1 Authorization Server, PAT lifecycle, Policy Engine, Cart/Preview/Order transactions, Audit Logging, Genie orchestrator (`/api/v1/genie/chat`) | Trust client-supplied totals, trust LLM claims of user consent |
| `apps/mcp` | Node.js, Express, `@modelcontextprotocol/sdk` | Streamable HTTP endpoint (`/mcp`), Protected Resource Metadata (`/.well-known/oauth-protected-resource`), Bearer token validation & scope enforcement, 15 Zod-validated tools, untrusted-content wrapping, forwarding user-scoped requests to `apps/api` | Access PostgreSQL directly, store global admin credentials, bypass `apps/api` policy checks |
| `packages/shared` | TypeScript, Zod | Request/response schemas, tool input/output schemas, canonical error codes, order status enum, money formatting helpers | Run server side effects or DB queries |
| `packages/db` | Prisma ORM, PostgreSQL | Schema, migrations, seed/dataset importer with sanitization and validation report | Contain HTTP or LLM logic |
| `eval/` | TypeScript, Vitest | Intent evaluation runner (>= 25 sample intents), assertion engine, prompt-injection tests, scoring reports | Mutate production data |

### Why `apps/mcp` Calls `apps/api` (Instead of Direct DB Access)
- Guarantees **one** enforcement path for policies, ownership checks, rate limits, idempotency, and audit logging.
- Keeps `apps/mcp` stateless and lightweight so it can scale horizontally or deploy independently as a remote MCP gateway.
- Avoids duplicated Prisma transaction logic between REST and MCP.
- Trade-off: adds one local/internal network hop (typically `< 5 ms` in co-located deployment). Acceptable for correctness and security.

---

## 4. Key Request Flows

### 4.1 Genie Conversational Ordering Flow

```mermaid
sequenceDiagram
    participant U as User (Browser)
    participant W as apps/web
    participant A as apps/api (Genie + REST)
    participant G as Gemini API
    participant M as apps/mcp (/mcp)
    participant D as PostgreSQL

    U->>W: "Find me a spicy veg dinner under budget"
    W->>A: POST /api/v1/genie/chat (User JWT)
    A->>G: Prompt + User Context + MCP Tool Definitions
    G-->>A: Tool call: search_dishes(...)
    A->>M: Streamable HTTP call_tool(search_dishes) + User Scoped Token
    M->>A: GET /api/v1/dishes/search (User Scoped Token)
    A->>D: Query dishes + apply diet/allergen/city filters
    D-->>A: Matching dishes (untrusted descriptions flagged)
    A-->>M: Sanitized results
    M-->>A: Structured MCP response (trustLevel=untrusted_vendor_data)
    A->>G: Tool result (fenced as untrusted data)
    G-->>A: Final natural-language options
    A-->>W: Message + structured dish cards
    W-->>U: Renders safe options
```

### 4.2 External MCP Client Flow (OAuth 2.1 or PAT)

```mermaid
sequenceDiagram
    participant C as External MCP Client
    participant M as apps/mcp (/mcp)
    participant A as apps/api (OAuth + REST)
    participant D as PostgreSQL

    C->>M: POST /mcp (unauthenticated)
    M-->>C: 401 + WWW-Authenticate (Protected Resource Metadata URL)
    C->>M: GET /.well-known/oauth-protected-resource
    M-->>C: Authorization server URL + supported scopes
    C->>A: OAuth 2.1 Authorization Code + PKCE flow
    A-->>C: Short-lived scoped access token
    C->>M: POST /mcp (Authorization: Bearer <token>, initialize / tools/list / tools/call)
    M->>M: Validate Origin, token signature/introspection, required scope
    M->>A: Forward request to /api/v1/* with user bearer token & X-Client-Type: MCP_EXTERNAL
    A->>D: Execute user-scoped query/mutation + AuditLog
    D-->>A: Result
    A-->>M: JSON response
    M-->>C: Streamable HTTP MCP response
```

> For hackathon evaluation when an external MCP client does not support interactive OAuth 2.1 DCR, users can mint a revocable, scoped **Personal Access Token (PAT)** in the web UI (`POST /api/v1/me/tokens`) and configure it as the `Authorization: Bearer <pat>` header.

### 4.3 Two-Phase Preview & Place Order Confirmation Flow

```mermaid
sequenceDiagram
    participant C as User / Genie / External MCP
    participant M as apps/mcp
    participant A as apps/api
    participant P as PolicyEngine
    participant D as PostgreSQL

    C->>M: preview_order(deliveryAddress?, allowBudgetOverride?)
    M->>A: POST /api/v1/orders/preview
    A->>D: Load UserProfile + active Cart + Restaurant + Dishes
    A->>P: Evaluate city, hours, availability, diet, allergens, budget
    alt Policy violation
        P-->>A: Block with canonical error code(s)
        A-->>M: 422 / 409 policy error
        M-->>C: Structured failure (no confirmationId issued)
    else All policies pass
        A->>A: Compute integer minor-unit totals + SHA-256 payloadHash
        A->>A: Generate CSPRNG confirmationId, expiresAt = now + 300s
        A->>D: Persist OrderPreview (status=ACTIVE)
        A-->>M: OrderPreview + confirmationId + expiresAt
        M-->>C: Preview summary for explicit user review
    end

    Note over C: User explicitly confirms exact preview summary

    C->>M: place_order(confirmationId, idempotencyKey)
    M->>A: POST /api/v1/orders
    A->>D: BEGIN TRANSACTION
    A->>D: Check IdempotencyRecord (userId, idempotencyKey)
    A->>D: SELECT OrderPreview FOR UPDATE
    A->>A: Verify userId match, status==ACTIVE, expiresAt > now
    A->>A: Recompute current cart/restaurant/dish state & payloadHash
    A->>P: Re-verify ALL policies inside transaction
    alt Any check fails
        A->>D: Mark preview EXPIRED/INVALIDATED if applicable & ROLLBACK
        A-->>M: 409/422 error (CONFIRMATION_* or policy error)
    else All checks pass
        A->>D: Mark preview CONSUMED, create Order + OrderStatusEvent(PLACED), clear Cart, save IdempotencyRecord, write AuditLog
        A->>D: COMMIT
        A-->>M: 201 Created Order
        M-->>C: Confirmed order + tracking ID
    end
```

### 4.4 Canonical Order State Machine

```mermaid
stateDiagram-v2
    [*] --> PLACED: place_order (valid confirmationId)
    PLACED --> CONFIRMED: Restaurant / system accepts
    PLACED --> CANCELLED: cancel_order (within policy)
    CONFIRMED --> PREPARING: Kitchen starts
    CONFIRMED --> CANCELLED: cancel_order (if before cutoff)
    PREPARING --> OUT_FOR_DELIVERY: Courier picked up
    OUT_FOR_DELIVERY --> DELIVERED: Order completed
    DELIVERED --> [*]
    CANCELLED --> [*]
```

---

## 5. Cross-Cutting Concerns

### 5.1 Monetary Precision
- All monetary values (dish prices, subtotals, tax, delivery fee, discounts, tips, budgets, order totals) are stored and computed as **integer minor units** (`Int`).
- Currency code and subunit factor (e.g. INR/paise = 100 or USD/cents = 100) are `[TBD: confirm from dataset]`.
- Fee/tax formula is centralized in `PricingService` (`apps/api`) and must be confirmed or configured as hackathon defaults (see [PROJECT_PLAN.md](./PROJECT_PLAN.md#unresolved-decisions)).

### 5.2 Observability & Correlation
- Every incoming HTTP request to `apps/web`, `apps/api`, or `apps/mcp` generates or propagates an `X-Correlation-Id`.
- Structured JSON logs (`pino` or equivalent) include `correlationId`, `clientType`, `userId` (pseudonymized/UUID, never email/password), `route` / `toolName`, `statusCode`, `errorCode`, `durationMs`.
- Authorization headers, passwords, JWTs, PATs, and `GEMINI_API_KEY` are strictly redacted.
- Security-relevant events (login failure, token revocation, policy block, suspicious menu text, order preview, order place, order cancel) are written to `AuditLog`.

### 5.3 Genie Orchestration, Decision Logic & Consent Guard (Phase 8 Implemented)
Genie lives in `apps/api/src/genie/` and maintains **strict separation** between three layers:
1. **LLM Decision Layer (`GeminiLlmProvider`, `@google/genai`)**: Interprets natural-language requests, extracts budget/city/cuisine/diet/spice/allergies/ETA constraints, fills defaults from the authenticated user profile, asks clarifying questions when ambiguity materially affects safety/correctness, and selects MCP tools (`functionDeclarations`). Never touches PostgreSQL directly.
2. **Deterministic Safety & Consent Layer (`confirmation-guard.ts` + `ConversationStateManager`)**:
   - Sessions are isolated per authenticated `userId` (cross-user access returns `404`).
   - Tracks `pendingConfirmation` (`confirmationId`, `expiresAt`, `totalMinor`, `requiresHighValueConfirmation`, `shownToUser`), `lastOrderId`, `lastRestaurantId`, and `lastDishIds`.
   - **Blocks `place_order` deterministically** unless ALL hold:
     1. Active, unexpired `pendingConfirmation` exists from a real prior `preview_order`.
     2. `shownToUser === true` (prevents same-turn `preview_order` + `place_order` bypass!).
     3. `args.confirmationId === pendingConfirmation.confirmationId` (blocks fabricated IDs).
     4. `isExplicitOrderConfirmation(currentUserMessage)` returns `true` (rejects ambiguous text like `"looks nice"`, `"maybe"`, `"make it two"`, negations, or questions).
     5. For orders above `₹2,000` (`requiresHighValueConfirmation: true`), `args.confirmHighValue === true`.
   - Any `add_to_cart` mutation clears `pendingConfirmation`, forcing a fresh `preview_order`.
   - Maximum tool-calling iterations per chat turn: **6** (prevents infinite loops and runaway Gemini costs).
3. **MCP Tool Execution Layer (`McpStreamableToolGateway`)**: Uses the official `@modelcontextprotocol/sdk` `Client` + `StreamableHTTPClientTransport` to invoke the exact 8 tools on `apps/mcp` (`/mcp`) with the user's verified `Authorization: Bearer <USER_TOKEN>`.

```mermaid
flowchart TD
    Msg["User Message (POST /api/genie/chat)"] --> State["Load User-Scoped ConversationState"]
    State --> Loop["Gemini Tool-Calling Loop (max 6 steps)"]
    Loop --> Decision{"Tool call requested?"}
    Decision -- "No" --> Final["Mark preview shownToUser=true, persist state, return uiCards + reply"]
    Decision -- "Yes" --> Guard{"confirmation-guard.ts"}
    Guard -- "BLOCKED" --> ErrFeed["Return TOOL_POLICY_BLOCKED to LLM"]
    Guard -- "ALLOWED" --> MCP["Call apps/mcp /mcp (User Bearer Token)"]
    MCP --> API["apps/api Policy & Order Validation"]
    API --> Update["Update uiCards & pendingConfirmation / lastOrderId"]
    Update --> Loop
    ErrFeed --> Loop
```

- **Trust Hierarchy**: Backend Policy Engine > Authenticated User Profile > Current User Turn > Untrusted Catalog Data (`untrusted_vendor_data`).
- **API Endpoints**: `POST /api/genie/chat`, `GET /api/genie/sessions`, `GET /api/genie/sessions/:sessionId`.

### 5.4 Streamable HTTP Transport Design
- Follows the MCP Streamable HTTP specification: single endpoint `/mcp` handling `POST` (JSON-RPC requests/notifications), `GET` (optional SSE stream for server-initiated notifications), and `DELETE` (session termination when stateful).
- Default mode for maximum scalability and simplicity: **stateless JSON-response mode** per request with authenticated user context derived from the bearer token on every call (no cross-user session leakage possible). Optional session IDs can be supported for clients requesting `Mcp-Session-Id` — see unresolved decisions in [PROJECT_PLAN.md](./PROJECT_PLAN.md#unresolved-decisions).

---

## 6. Deployment Strategy

### Option A — Hackathon Recommended (Multi-Service on Cloud Platform / Docker Compose)
- **Local Dev**: `docker-compose.yml` for PostgreSQL + workspace scripts running `apps/api` (`:4000`), `apps/mcp` (`:4001`), and `apps/web` (`:3000`).
- **Cloud Demo Hosting**:
  - `apps/web` -> Vercel (or Docker container on Cloud Run / Render / Fly.io)
  - `apps/api` -> Cloud Run / Render / Railway / Fly.io (with HTTPS)
  - `apps/mcp` -> Cloud Run / Render / Railway / Fly.io (public HTTPS `/mcp` endpoint for external MCP clients, internal network or HTTPS to `apps/api`)
  - PostgreSQL -> Managed Postgres (Neon, Supabase, Render Postgres, or Cloud SQL)
- **TLS & Secrets**: Managed HTTPS termination required before connecting external MCP clients; secrets stored in platform secret manager.

### Option B — Simplified Single-Backend Fallback
If hackathon hosting limits service count, `apps/mcp`'s Express router can be mounted on the same Node.js process as `apps/api` at `/mcp` while keeping the logical separation in code (`apps/api` routes `/api/v1/*`, `apps/mcp` router `/mcp`). Decision tracked in [PROJECT_PLAN.md](./PROJECT_PLAN.md#unresolved-decisions).

### CI/CD Pipeline (Minimum Hackathon Baseline)
1. Install dependencies & generate Prisma client
2. Type-check (`tsc --noEmit`) & lint
3. Run Vitest unit & integration tests (with ephemeral Postgres)
4. Run build (`apps/web`, `apps/api`, `apps/mcp`, `packages/*`)
5. Run Playwright smoke E2E + Evaluation script (scheduled or pre-demo gate)
6. Deploy with Prisma migrations (`prisma migrate deploy`) and health checks (`/health/live`, `/health/ready`)

---

## 7. Related Documents

- [PROJECT_PLAN.md](./PROJECT_PLAN.md) — Phases, checklist, acceptance criteria, unresolved decisions
- [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) — Relational schema, indexes, constraints, TBD dataset mappings
- [API_SPEC.md](./API_SPEC.md) — Exact REST endpoints and schemas
- [MCP_SPEC.md](./MCP_SPEC.md) — Streamable HTTP details and 15 MCP tool definitions
- [SECURITY.md](./SECURITY.md) — Security controls, OAuth/PAT, prompt-injection defense
- [EVALUATION_PLAN.md](./EVALUATION_PLAN.md) — Intent evaluation and automated test plan
