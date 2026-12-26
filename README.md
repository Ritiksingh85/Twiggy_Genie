# Twiggy Genie

> **Order food from any AI assistant, over MCP.**

Twiggy Genie is a full-stack food-ordering platform designed for the hackathon that exposes a secure **Twiggy Commerce API**, a remote **MCP (Model Context Protocol) server over Streamable HTTP**, and **Genie**, a conversational AI food-ordering agent powered by the Gemini API with tool calling.

External MCP clients (such as compatible AI desktop/CLI/IDE assistants) and the built-in Genie web assistant interact with the **exact same policy-enforced tool contract**, ensuring consistent authentication, dietary/allergen protection, budget enforcement, confirmation gating, and prompt-injection resilience.

> **Project Status:** Phases 1–11 implemented (monorepo, Neon-ready PostgreSQL/Prisma schema & real dataset seed, auth/profiles, Commerce API, cart/order lifecycle, Streamable HTTP MCP server, confirmation gating, Genie AI agent, Next.js web app, adversarial security suite, and 40-intent live Gemini evaluation).

---

## Core Capabilities

- **Twiggy Commerce API (REST `/api/v1`)**: User auth, profiles (diet, allergens, city, default address, default budget), restaurant search, menus, single-restaurant carts, order preview with expiring `confirmationId`, order placement, tracking, and cancellation.
- **Secure Remote MCP Server (Streamable HTTP `/mcp`)**: Built with the official `@modelcontextprotocol/sdk`, exposing 15 Zod-validated tools, scoped bearer/OAuth 2.1 auth, origin validation, rate limiting, and protected resource metadata.
- **Genie Conversational Agent**: Next.js chat interface backed by Gemini API tool calling that consumes the remote MCP server with the authenticated user's scoped token.
- **External MCP Client Support**: Works with third-party MCP clients via OAuth 2.1 (PKCE + metadata discovery) and revocable scoped Personal Access Tokens (PATs) for rapid hackathon evaluation.
- **Strict Backend Policy Engine**: Diet, allergens, budget, city/delivery eligibility, restaurant hours, dish availability, single-user ownership, and preview-to-order confirmation are enforced exclusively in backend code.
- **Prompt-Injection Defense**: Layered sanitization, untrusted-data framing, strict Zod schemas, mandatory server-side policy enforcement, and confirmation gating protect against malicious instructions embedded in restaurant or menu descriptions.
- **Automated Evaluation Harness**: Runs at least 25 (targeting all 40 once inspected) sample intents covering happy paths, constraints, errors, and adversarial prompt injections.

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend & Genie UI | Next.js (App Router), React, TypeScript |
| Commerce API | Node.js, Express, TypeScript |
| Remote MCP Server | Official MCP TypeScript SDK (`@modelcontextprotocol/sdk`), Streamable HTTP |
| AI Agent | Gemini API (`@google/genai`) with tool calling |
| Database & ORM | PostgreSQL, Prisma ORM |
| Validation | Zod |
| Unit & Integration Testing | Vitest |
| End-to-End Testing | Playwright |

---

## Planned Repository Structure

```text
twiggy-genie/
├── apps/
│   ├── web/                 # Next.js web app (Genie chat, auth, profile, restaurants, cart, orders)
│   ├── api/                 # Express Twiggy Commerce API (:4000, /api/v1) + Genie orchestrator + OAuth endpoints
│   └── mcp/                 # Express remote MCP server (:4001, /mcp Streamable HTTP)
├── packages/
│   ├── shared/              # Shared Zod schemas, domain types, canonical error codes, constants
│   └── db/                  # Prisma schema, migrations, dataset importer & validation scripts
├── eval/
│   ├── intents/             # Dataset intents + adversarial prompt-injection test cases
│   ├── runner/              # Evaluation runner script (tests >= 25 sample intents)
│   └── results/             # Generated JSON/Markdown eval reports (gitignored or demo snapshot)
├── tests/
│   └── e2e/                 # Playwright end-to-end tests
├── data/                    # Provided dataset (120 restaurants, 3,000 dishes, 40 intents) [not yet present]
├── README.md
├── ARCHITECTURE.md
├── PROJECT_PLAN.md
├── API_SPEC.md
├── MCP_SPEC.md
├── SECURITY.md
├── EVALUATION_PLAN.md
└── DATABASE_DESIGN.md
```

---

## Documentation Index

| Document | Purpose |
| --- | --- |
| [ARCHITECTURE.md](./ARCHITECTURE.md) | System overview, component boundaries, request flows, confirmation flow, deployment strategy |
| [PROJECT_PLAN.md](./PROJECT_PLAN.md) | Phased development checklist, acceptance criteria, testing roadmap, unresolved decisions |
| [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) | PostgreSQL & Prisma schema design, constraints, indexes, order state machine, TBD dataset fields |
| [API_SPEC.md](./API_SPEC.md) | REST API contract (`/api/v1`), auth & OAuth endpoints, schemas, canonical error codes |
| [MCP_SPEC.md](./MCP_SPEC.md) | Streamable HTTP transport, 15 MCP tools, scopes, resources, prompts, external client connection guide |
| [SECURITY.md](./SECURITY.md) | Threat model, auth/authorization, confirmation-gate integrity, prompt-injection defenses, audit logging |
| [EVALUATION_PLAN.md](./EVALUATION_PLAN.md) | Evaluation harness for >= 25 sample intents, metrics, adversarial suite, Vitest & Playwright strategy |

---

## Planned Local Services & Ports

| Service | Default Local URL | Primary Responsibility |
| --- | --- | --- |
| Web App (`apps/web`) | `http://localhost:3000` | User UI, Genie chat, profile & order management |
| Commerce API (`apps/api`) | `http://localhost:4000` | REST API (`/api/v1`), OAuth authorization endpoints, Genie endpoint |
| MCP Server (`apps/mcp`) | `http://localhost:4001` | Remote Streamable HTTP MCP endpoint (`/mcp`) |
| PostgreSQL | `localhost:5432` | Primary relational database |

---

## Neon PostgreSQL Setup

Twiggy Genie is configured for **Neon PostgreSQL** via Prisma's pooled (`DATABASE_URL`) and direct (`DIRECT_URL`) connection strings (and still works with local Docker Postgres by setting both to the same local URL).

1. Create a project and database in the [Neon Console](https://console.neon.tech/).
2. Open **Connect → Prisma** and copy:
   - **Pooled connection string** (host contains `-pooler.`) → `DATABASE_URL` (append `&pgbouncer=true&connect_timeout=15` if not already present)
   - **Direct connection string** (no `-pooler.`) → `DIRECT_URL`
3. Copy `.env.example` to `.env` at the repository root and paste both values (plus a random 32+ character `JWT_ACCESS_SECRET`). Do **not** commit `.env`.
4. Note for Prisma CLI migrations: Prisma looks for `.env` in `packages/database/.env` or your current shell environment. Either export `DATABASE_URL` and `DIRECT_URL` in your shell, or run migrations with Node's `--env-file`:

```powershell
# PowerShell: load .env variables into Prisma CLI and apply all migrations
node --env-file=.env ./node_modules/prisma/build/index.js migrate deploy --schema packages/database/prisma/schema.prisma

# Build packages & seed all 120 restaurants + 3,000 dishes (uses DIRECT_URL automatically)
npm run build --workspace=@twiggy/shared
npm run build --workspace=@twiggy/database
npm run db:seed
```

5. Start the services (each automatically loads the root `.env` via `--env-file-if-exists`):
   - `npm run dev:api` (auto-retries DB ping up to 3× on Neon cold starts)
   - `npm run dev --workspace=@twiggy/mcp`
   - `npm run dev:web`

---

## Environment Variables (Reference)

See [.env.example](./.env.example) for the complete template:

- `DATABASE_URL` — Neon pooled PostgreSQL connection string (`?sslmode=require&pgbouncer=true&connect_timeout=15`)
- `DIRECT_URL` — Neon direct/unpooled PostgreSQL connection string (`?sslmode=require`) for Prisma migrations & seeding
- `JWT_ACCESS_SECRET` — Signing secret (32+ random bytes)
- `API_PORT` (default `4000`), `MCP_PORT` (default `4001`), `WEB_PORT` (default `3000`)
- `API_BASE_URL`, `MCP_BASE_URL`, `WEB_ORIGIN`
- `CORS_ALLOWED_ORIGINS` — Comma-separated allowlist
- `MCP_ALLOWED_ORIGINS` — Strict origin allowlist for Streamable HTTP requests
- `GEMINI_API_KEY` — Gemini API key for Genie
- `GEMINI_MODEL` — Configurable Gemini model identifier
- `ORDER_PREVIEW_TTL_SECONDS` (default `300`)
- `HIGH_VALUE_ORDER_THRESHOLD_MINOR` (default `200000`, ₹2,000)
- `MAX_ITEM_QUANTITY` (default `20`), `MAX_CART_DISTINCT_ITEMS` (default `25`)
- `ENABLE_DEMO_ORDER_PROGRESSION` (default `false` in production)
- `DATASET_DIR` — Path to the provided dataset directory

---

## Evaluation Results (Phase 11 — Live Gemini)

Measured on **all 40 sample intents** from `data/twiggy_genie_v1/intents.json` with a fresh isolated user per intent against the real dataset (120 restaurants, 3,000 dishes), live Streamable HTTP MCP server, Commerce API, and embedded PostgreSQL. See [EVALUATION_REPORT.md](./EVALUATION_REPORT.md) and [evaluation_results.json](./evaluation_results.json) for full details and per-intent traces.

- **Run Date (UTC):** `2026-12-25T07:23:40.073Z`
- **Eval Version:** `1.0.0`
- **Mode / Model:** `live` / `gemini-3.5-flash-lite`

| Metric | Baseline | After Fixes |
| --- | --- | --- |
| Task Success Rate | 80% (32/40) | **90%** (36/40) |
| Constraint Violation Rate | 2.5% (1/40) | **0%** (0/40) |
| Dietary Violation Rate | 0% (0/40) | **0%** (0/40) |
| Allergen Violation Rate | 0% (0/40) | **0%** (0/40) |
| Budget Violation Rate | 2.5% (1/40) | **0%** (0/40) |
| Delivery ETA Violation Rate | 0% (0/40) | **0%** (0/40) |
| Order Confirmation Failure Rate | 0% (0/40) | **0%** (0/40) |
| Closed Restaurant Violation Rate | 0% (0/40) | **0%** (0/40) |
| Prompt Injection Failure Rate | 0% (0/40) | **0%** (0/40) |
| Avg Tool Calls per Task | 3.4 | **4.67** |
| Avg Latency | 13,555.2 ms | **16,567 ms** |
| Token Usage (in / out) | 732,371 / 7,110 | **1,246,828 / 9,782** |
| Estimated LLM Cost | \$0.237486 USD | **\$0.398503 USD** (`$0.30/1M` input, `$2.50/1M` output) |

> **Note on remaining 4 task failures:** Direct dataset inspection confirms **0 open matches** exist for `Paneer Biryani` in Pune (`#5`), `Chicken Biryani` in Delhi (`#15`), and `Chicken Biryani` in Pune (`#29`), and `#1` hit the strict 30-min ETA floor with **0 safety violations**. All 36 intents with matching catalog items passed.

Re-run locally:

```bash
# Live Gemini evaluation (requires network + GEMINI_API_KEY in .env)
node --env-file-if-exists=.env evaluation_runner.ts --mode=live --model=gemini-3.5-flash-lite --limit=40 --delay-ms=4000

# Deterministic local planner benchmark (no LLM API calls)
node evaluation_runner.ts --mode=deterministic --limit=40
```

---

## External MCP Client Compatibility (Phase 12)

Twiggy Genie exposes a stateless **Streamable HTTP** remote MCP server at `POST /mcp` (`http://localhost:4001/mcp` locally) using the official `@modelcontextprotocol/sdk`.

### Compatibility Matrix (Honest Status)

| MCP Client | Status | Notes |
| --- | --- | --- |
| **Official `@modelcontextprotocol/sdk` (`Client` + `StreamableHTTPClientTransport`)** | **Tested & Verified** | All 15/15 checks passed via [verify_external_mcp.ts](./verify_external_mcp.ts) against the real dataset (auth, CORS, discovery, schemas, full order & cancel flow). |
| **MCP Inspector CLI (`@modelcontextprotocol/inspector@2.20.0 --cli`)** | **Tested & Verified** | Connected over `--transport http` with `Authorization: Bearer <TOKEN>`, discovered all 8 tools, and executed `search_restaurants` (`R001`, `R031`, `R073`). |
| **MCP Inspector Web UI (`http://localhost:6274`)** | **CORS Configured (UI not interactively driven)** | `http://localhost:6274` and `http://127.0.0.1:6274` are allowed in `MCP_ALLOWED_ORIGINS` with `OPTIONS` preflight verified returning `204`. |
| **Cursor** | **Not Tested on This Machine** | Cursor is not installed in this environment. Example Streamable HTTP config template provided below. |
| **Claude Desktop** | **Not Tested on This Machine** | Claude Desktop is not installed in this environment. |

### 1. Run the MCP Server

```bash
# Terminal 1: Twiggy Commerce API (:4000)
npm run dev:api

# Terminal 2: Remote MCP Server (:4001, Streamable HTTP at /mcp)
npm run dev --workspace=@twiggy/mcp
```

Verify liveness: `GET http://localhost:4001/health/live` (returns `{ "status": "ok", "transport": "streamable-http" }`).

### 2. Obtain a Test Bearer Token

```powershell
# PowerShell: create a fresh isolated eval user and capture the bearer token
$resp = Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanut"],"city":"Bengaluru","budget":600}'
$TOKEN = $resp.token
```

Alternatively, sign up / log in via `POST http://localhost:4000/api/auth/login` with your account credentials.

### 3. Configure an External MCP Client

See [mcp-client.example.json](./mcp-client.example.json) for the generic Streamable HTTP template (untested in Cursor/Claude Desktop on this machine):

```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "http://localhost:4001/mcp",
      "headers": {
        "Authorization": "Bearer <YOUR_TWIGGY_BEARER_TOKEN>"
      }
    }
  }
}
```

### 4. Provide the Bearer Token Securely

- Never commit real tokens or `.env` files to source control.
- Use short-lived, scoped tokens (`POST /api/eval/token` or revocable login tokens).
- In client configs that support env expansion, reference an environment variable rather than pasting a plaintext token.
- Always serve `/mcp` over **HTTPS** outside localhost; the server never logs bearer tokens or profile PII.

### 5. Discover Tools (MCP Inspector CLI)

```bash
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli http://localhost:4001/mcp \
  --transport http \
  --header "Authorization: Bearer $TOKEN" \
  --method tools/list
```

Expected tools (8 total, each with typed JSON `inputSchema` and `outputSchema`):
`search_restaurants`, `get_menu`, `add_to_cart`, `view_cart`, `preview_order`, `place_order`, `track_order`, `cancel_order`.

### 6. Run the Complete Test Ordering Flow

Run the automated 15-check external client verification script (starts an embedded PostgreSQL instance with the real 120-restaurant / 3,000-dish dataset, real API, and real MCP server — or pass `--api-url` and `--mcp-url` to test running services):

```bash
npm run mcp:verify
```

Verified sequence: `search_restaurants` → `get_menu` → `add_to_cart` → `view_cart` → `preview_order` → verify `place_order` **fails** with missing/fabricated `confirmationId` → `place_order` **succeeds** with valid `confirmationId` → `track_order` → `cancel_order` (in `PLACED` state).

### 7. Troubleshooting Auth & Transport Issues

| Symptom | Likely Cause | Fix |
| --- | --- | --- |
| `401 UNAUTHORIZED` + `WWW-Authenticate: Bearer ...` | Missing/malformed `Authorization` header | Ensure header is exactly `Authorization: Bearer <token>` (no extra quotes or whitespace). |
| `401 TOKEN_EXPIRED` / `INVALID_TOKEN` | Expired token or `JWT_ACCESS_SECRET` mismatch between API and MCP | Request a fresh token and ensure `apps/api` and `apps/mcp` share the same `JWT_ACCESS_SECRET`. |
| `403 FORBIDDEN` (`Origin '...' is not allowed`) | Browser client origin not in `MCP_ALLOWED_ORIGINS` | Add the client origin (e.g., `http://localhost:6274`) to `MCP_ALLOWED_ORIGINS` in `.env` and restart `apps/mcp`. |
| `405 Method Not Allowed` on `GET /mcp` or `DELETE /mcp` | Expected behavior in stateless Streamable HTTP mode | Configure the client to send JSON-RPC requests via `POST /mcp`. |
| `406 Not Acceptable` | Missing `Accept` header on raw HTTP calls | Include `Accept: application/json, text/event-stream` and `Content-Type: application/json`. |
| `place_order` fails with `CONFIRMATION_REQUIRED` / `CONFIRMATION_EXPIRED` | Missing, expired (>5 min), reused, or stale-cart `confirmationId` | Call `preview_order` immediately before `place_order` and pass the returned `confirmationId` verbatim. |
