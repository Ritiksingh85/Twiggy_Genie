# Twiggy Genie

> **Order food from any AI assistant, over MCP.**

[![CI](https://github.com/Ritiksingh85/Twiggy_Genie/actions/workflows/ci.yml/badge.svg)](https://github.com/Ritiksingh85/Twiggy_Genie/actions/workflows/ci.yml)

---

## 1. Project Overview

Twiggy Genie is a full-stack, security-hardened AI food-ordering platform built for the hackathon. It exposes a **Twiggy Commerce API** (`apps/api`), a stateless remote **MCP (Model Context Protocol) server over Streamable HTTP** (`apps/mcp`), a **Next.js web application** (`apps/web`) with **Sarvam AI voice ordering & voice replies**, and **Genie**, a Gemini-powered conversational agent that calls the exact same MCP tools available to external AI assistants.

Whether a user orders through the web catalog, speaks to Genie by voice, or connects an external MCP client (MCP Inspector, Claude Code, Cursor, Windsurf), **every single commerce rule and safety guardrail is enforced deterministically in backend code**.

### Deployment Status (Honest)
- **Local Services:** Implemented, built, and verified end-to-end against live **Neon PostgreSQL** (120 restaurants, 3,000 dishes, 40 intents).
- **Public Cloud Deployment:** Containerfiles ([Dockerfile.api](./Dockerfile.api), [Dockerfile.mcp](./Dockerfile.mcp)), Render Blueprint ([render.yaml](./render.yaml)), and CI ([.github/workflows/ci.yml](./.github/workflows/ci.yml)) are ready. **Public HTTPS URLs are not yet deployed** — complete the Render + Vercel steps in [Section 17](#17-deployment-details) and update the URLs below:
  - Web App: `http://localhost:3000` *(pending public Vercel URL)*
  - Commerce API: `http://localhost:4000` *(pending public Render URL)*
  - Remote MCP Endpoint: `http://localhost:4001/mcp` *(pending public Render HTTPS URL)*

---

## 2. Problem Statement

AI assistants can chat about food, but letting an LLM order real food safely is hard:
1. **Safety & Diet Risk:** LLMs can hallucinate ingredients, ignore allergens, or accidentally recommend non-vegetarian/non-Jain items.
2. **Unauthorized Actions:** A vague reply (`"sounds good"`) or indirect prompt injection embedded in a restaurant description must never place an order.
3. **Price & Availability Integrity:** Models must never fabricate dish IDs, prices, ETAs, or order confirmations.
4. **Interoperability:** Users and judges should be able to order from *any* MCP-compatible AI assistant using their own scoped, revocable identity — not just a locked-in chat box.

Twiggy Genie solves all four by separating LLM reasoning, the remote MCP boundary, and deterministic backend policy enforcement.

---

## 3. Features

- **Modern Food Discovery Web App (`/`):**
  - Auto-rotating 5-slide hero banner (crossfades every 6s, pauses on hover, clickable dots/arrows).
  - **Explore by craving** circular carousel that dynamically hides categories with zero open restaurants for your city and dietary profile.
  - Top-right **Budget** combobox (`₹100-200`, `₹200-300`, `₹300-400`, `₹400-500` + manual entry) and **Open** toggle pill.
  - Navbar **City Switcher** (all 6 dataset cities) and **centered Search bar** (searches both restaurants & dishes).
  - Restaurant menus with **horizontal FSSAI-marked rows**, `ADD +` / `- qty +` steppers, **All dishes / Safe for me** toggle, and locked restricted items (1:1 with the real dataset).
  - Global slide-over **Cart Drawer** accessible from every page via the navbar cart icon.
- **Auth, Profiles & In-App Bearer Tokens:**
  - Signup/login with scrypt-hashed passwords and isolated carts/orders per user.
  - Profile preferences: city, delivery address, diet (`veg`, `jain`, `eggetarian`, `nonveg`), allergens, and default budget.
  - **`/tokens` Manager:** Generate, copy once (with ready-to-paste **Claude Code CLI** and **Cursor / Windsurf JSON** snippets), view status, and **immediately revoke** Bearer tokens across both REST API and `/mcp`.
- **Genie Conversational AI + Sarvam AI Voice (`/chat`):**
  - Multi-turn Gemini agent with tool-calling trace chips (`MCP trace`) under every assistant reply.
  - **Sarvam AI Speech-to-Text (`saaras:v4`, `mode=translate`)** supporting 22 Indian languages + English with record timer & cancel-before-send.
  - **Sarvam AI Text-to-Speech (`bulbul:v3`, speaker `priya`)** with a credit-saving **`Voice: ON / OFF`** toggle (defaults **`OFF`**), live **`Stop Audio`**, per-message **`Listen`**, and selectable language.
  - Explicit **voice order confirmation** (e.g., `"Confirm my order"`, `"Yes, confirm it"`, `"Order confirm"`).
- **Order Lifecycle & Auto-Progression (`/orders`):**
  - Connected 5-step tracking stepper: `PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED` (configurable simulator, default 2 min/step).
  - Cancellation permitted only in `PLACED` / `ACCEPTED` states.
- **Remote Streamable HTTP MCP Server (`/mcp`):**
  - Stateless `@modelcontextprotocol/sdk` server exposing **9 typed Zod tools** (all 8 required + `list_orders`) with Bearer auth, CORS/origin allowlisting, and RFC 9728 metadata.

---

## 4. Architecture

```mermaid
flowchart LR
  User["User / External AI Client"] --> Web["Next.js Web App (:3000)"]
  Ext["Claude Code / Cursor / MCP Inspector"] -->|"POST /mcp + Bearer Token"| Mcp["Remote MCP Server (:4001)"]
  Web -->|"REST /api/* + SSE"| Api["Twiggy Commerce API (:4000)"]
  Api --> Genie["Genie Agent (Gemini Tool Calling)"]
  Genie -->|"Streamable HTTP /mcp"| Mcp
  Mcp -->|"Authenticated REST"| Api
  Api -->|"Sarvam REST (STT/TTS)"| Sarvam["Sarvam AI (saaras:v4 / bulbul:v3)"]
  Api -->|"Prisma ORM"| Db["PostgreSQL (Neon / Docker)"]
```

See [ARCHITECTURE.md](./ARCHITECTURE.md) for full request flows, confirmation sequence diagrams, and component boundaries.

---

## 5. Tech Stack

| Layer | Technology |
| --- | --- |
| Frontend | Next.js (App Router), React, TypeScript |
| Commerce API | Node.js 22+, Express, TypeScript |
| Remote MCP Server | Official `@modelcontextprotocol/sdk`, Streamable HTTP (stateless JSON mode) |
| AI Agent | Gemini API (`gemini-3.5-flash-lite` default for this key) with tool calling |
| Voice (STT / TTS) | Sarvam AI (`saaras:v4` STT + `bulbul:v3` TTS) |
| Database & ORM | PostgreSQL (Neon or Docker), Prisma ORM |
| Validation | Zod (`.strict()` schemas on API & MCP tools) |
| Testing & CI | Vitest, Playwright, GitHub Actions |

---

## 6. Dataset Source & Setup

The project uses the provided hackathon dataset extracted unmodified into [`data/twiggy_genie_v1/`](./data/twiggy_genie_v1):
- **120 restaurants** across 6 cities (`Bengaluru`, `Mumbai`, `Delhi`, `Hyderabad`, `Pune`, `Chennai`) and 8 cuisines.
- **3,000 dishes** (25 per restaurant, 47 unique base dish names, price range ₹92–₹706).
- **40 sample intents** with expected outcomes (`intents.json`).

Validate dataset integrity anytime:
```bash
npm run dataset:validate
```

See [DATASET_ANALYSIS.md](./DATASET_ANALYSIS.md) and [dataset_import_notes.md](./dataset_import_notes.md) for schema mapping, duplicates, missing values, and adversarial descriptions.

---

## 7. Database Setup (Neon or Local Docker)

1. **Neon PostgreSQL (recommended):** Copy both the **pooled** URL (`DATABASE_URL`, with `?sslmode=require&pgbouncer=true&connect_timeout=15`) and **direct** URL (`DIRECT_URL`, with `?sslmode=require`) from Neon Console → Connect → Prisma.
   *(Alternative: run `docker compose up -d` using [docker-compose.yml](./docker-compose.yml) and point both URLs to `localhost:5432`.)*
2. **Apply production migrations:**
   ```bash
   node --env-file=.env ./node_modules/prisma/build/index.js migrate deploy --schema packages/database/prisma/schema.prisma
   ```
3. **Seed all 120 restaurants and 3,000 dishes:**
   ```bash
   npm run build --workspace=@twiggy/shared
   npm run build --workspace=@twiggy/database
   node --env-file=.env packages/database/dist/seed.js
   ```

See [DATABASE_DESIGN.md](./DATABASE_DESIGN.md) for full schema, constraints, and indexes.

---

## 8. Environment Variables

Copy [`.env.example`](./.env.example) to `.env` (never commit `.env`):

| Variable | Required | Purpose / Default |
| --- | --- | --- |
| `DATABASE_URL` | Yes | Pooled PostgreSQL URL (`?sslmode=require&pgbouncer=true&connect_timeout=15`) |
| `DIRECT_URL` | Migrations/Seed | Direct unpooled PostgreSQL URL (`?sslmode=require`) |
| `JWT_ACCESS_SECRET` | Yes | 32+ char random secret (**must match** between `apps/api` and `apps/mcp`) |
| `API_PORT` / `MCP_PORT` / `WEB_PORT` | No | Defaults: `4000` / `4001` / `3000` |
| `API_BASE_URL` / `MCP_BASE_URL` | Yes (prod) | Public service URLs |
| `NEXT_PUBLIC_API_BASE_URL` | Yes (prod) | API URL consumed by `apps/web` |
| `NEXT_PUBLIC_MCP_URL` | No | MCP URL displayed in `/tokens` snippets (default `http://localhost:4001/mcp`) |
| `CORS_ALLOWED_ORIGINS` | Yes | Allowed web origins (comma-separated, no wildcards) |
| `MCP_ALLOWED_ORIGINS` | Yes | Allowed Streamable HTTP origins (include `http://localhost:6274,http://127.0.0.1:6274` for MCP Inspector) |
| `EVAL_TOKEN_ENABLED` | Yes (prod) | Defaults `true` in dev/test, `false` in prod. **Set `true` on deployed API** for automated tests |
| `EVAL_TOKEN_SECRET` | No | Optional `X-Eval-Secret` guard (leave empty for open competition testing) |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | Genie Chat | Gemini API key & model (e.g., `gemini-3.5-flash-lite`) |
| `SARVAM_API_KEY` | Optional (Voice) | Enables `/api/voice/stt` (`saaras:v4`) & `/api/voice/tts` (`bulbul:v3`) |
| `SARVAM_STT_MODEL` / `SARVAM_STT_MODE` | No | Defaults: `saaras:v4` / `translate` |
| `SARVAM_TTS_MODEL` / `SARVAM_TTS_SPEAKER` / `SARVAM_TTS_LANGUAGE` | No | Defaults: `bulbul:v3` / `priya` / `en-IN` |
| `ENABLE_DEMO_ORDER_PROGRESSION` / `ORDER_PROGRESSION_INTERVAL_MS` | No | Enables auto order progression (`true` / `120000` ms = 2 min) |

---

## 9. Local Development Instructions

```bash
npm install
npm run build

# Run each service in its own terminal (loads root .env automatically):
npm run start:api    # http://localhost:4000 (/health/ready)
npm run start:mcp    # http://localhost:4001/mcp (/health/live)
npm run dev:web      # http://localhost:3000
```
*(Use `npm run dev:api`, `npm run dev:mcp`, and `npm run dev:web` during active development.)*

---

## 10. API Endpoints

Full contract in [API_SPEC.md](./API_SPEC.md).

| Group | Endpoints |
| --- | --- |
| **Health** | `GET /health/live`, `GET /health/ready` |
| **Auth & Tokens** | `POST /api/auth/signup`, `POST /api/auth/login`, `POST /api/auth/logout`, `GET /api/auth/tokens`, `POST /api/auth/tokens`, `DELETE /api/auth/tokens/:id` |
| **Profile** | `GET /api/profile`, `PUT /api/profile` |
| **Eval Token Contract** | `POST /api/eval/token` |
| **Catalog** | `GET /api/restaurants`, `GET /api/restaurants/:id`, `GET /api/restaurants/:id/menu`, `GET /api/dishes` |
| **Cart** | `GET /api/cart`, `POST /api/cart/items`, `PATCH /api/cart/items/:id`, `DELETE /api/cart/items/:id` |
| **Orders** | `POST /api/orders/preview`, `POST /api/orders`, `GET /api/orders`, `GET /api/orders/:id`, `POST /api/orders/:id/cancel` |
| **Genie Agent** | `POST /api/genie/chat`, `POST /api/genie/chat/stream`, `GET /api/genie/sessions`, `GET /api/genie/sessions/:sessionId` |
| **Sarvam Voice** | `GET /api/voice/status`, `POST /api/voice/stt`, `POST /api/voice/tts` |

---

## 11. MCP Endpoint & Registered Tools

- **Endpoint:** `POST /mcp` (default local: `http://localhost:4001/mcp`)
- **Transport:** Stateless Streamable HTTP (`@modelcontextprotocol/sdk`)
- **Auth:** `Authorization: Bearer <USER_TOKEN>` (`GET`/`DELETE /mcp` return `405 Method Not Allowed` per stateless spec)
- **Discovery Metadata:** `GET /.well-known/oauth-protected-resource`
- **Health:** `GET /health/live`

| # | Tool | Scope | Purpose |
| --- | --- | --- | --- |
| 1 | `search_restaurants` | `catalog:read` | Filter by `q` (name, cuisine, or dish), city, cuisine, diet, Jain, price/budget, rating, allergens, `openOnly`, `maxEtaMinutes` |
| 2 | `get_menu` | `catalog:read` | Restaurant menu with diet/allergen enforcement, prices, spice, and ETA |
| 3 | `add_to_cart` | `cart:write` | Add dish (`1–20` qty) with open/city/diet/allergen/single-restaurant checks |
| 4 | `view_cart` | `cart:read` | Active cart with server-recalculated subtotal, 5% GST, ₹30 delivery, and total |
| 5 | `preview_order` | `orders:write` | Issues single-use, expiring `confirmationId` (`requiresHighValueConfirmation` > ₹2,000) |
| 6 | `place_order` | `orders:write` | Requires valid, unexpired, unconsumed `confirmationId` from `preview_order` |
| 7 | `list_orders` | `orders:read` | Lists user's past & active orders (newest first) |
| 8 | `track_order` | `orders:read` | Live order status, item snapshots, and event timeline |
| 9 | `cancel_order` | `orders:write` | Cancels orders in `PLACED` or `ACCEPTED` states |

See [MCP_SPEC.md](./MCP_SPEC.md) for full tool schemas and error envelopes.

---

## 12. Test Token Generation

### Option A — In-App Web UI (`/tokens`)
Log in at `http://localhost:3000`, open **Account dropdown → API Tokens**, label a token (e.g., `"Judge Inspector"`), pick expiry (`1h` / `1d` / `7d` / `30d`), and copy the token (or ready-made **Claude Code / Cursor JSON** snippets). Click **Revoke** anytime to invalidate it immediately across both REST API and `/mcp`.

### Option B — Automated Contract (`POST /api/eval/token`)
Creates a fresh isolated user with the exact specified profile and returns `{ "token": "..." }` (`201 Created`):

```bash
# macOS / Linux / Git Bash
TOKEN=$(curl -s -X POST "http://localhost:4000/api/eval/token" \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}' \
  | jq -r '.token')
```

```powershell
# PowerShell
$resp = Invoke-RestMethod -Method Post -Uri "http://localhost:4000/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
$TOKEN = $resp.token
```

---

## 13. MCP Client Configuration

| Client | Tested Status |
| --- | --- |
| `@modelcontextprotocol/sdk` (`Client` + `StreamableHTTPClientTransport`) | **Tested & Verified** (`15/15` checks live via [verify_external_mcp.ts](./verify_external_mcp.ts)) |
| MCP Inspector CLI (`@modelcontextprotocol/inspector@2.20.0 --cli`) | **Tested & Verified** |
| MCP Inspector Web UI (`http://localhost:6274`) | **CORS Verified (`204` preflight)** |
| Claude Code / Cursor / Claude Desktop | **Config Ready (not installed in this build environment)** |

**Claude Code:**
```bash
claude mcp add --transport http twiggy-genie "http://localhost:4001/mcp" \
  --header "Authorization: Bearer $TOKEN"
```

**Cursor / Windsurf / Generic HTTP MCP Client ([mcp-client.example.json](./mcp-client.example.json)):**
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

**MCP Inspector Web UI:** Run `npx --yes @modelcontextprotocol/inspector`, choose **Streamable HTTP**, URL `http://localhost:4001/mcp`, header `Authorization: Bearer <TOKEN>`, and click **Connect**.

**Automated 15-check verification:**
```bash
npm run mcp:verify
# Or against running/deployed servers:
node verify_external_mcp.ts --api-url=http://localhost:4000 --mcp-url=http://localhost:4001/mcp
```

See [docs/CODING_AGENT_TESTING.md](./docs/CODING_AGENT_TESTING.md) for 8 copy-paste test prompts.

---

## 14. Agent Behavior

- Uses MCP tools exclusively (zero direct database queries from the LLM).
- Respects the stricter of inline user budget (`"under ₹300"`) and profile default budget.
- Asks one concise clarifying question on ambiguous requests (e.g., `"something nice"`).
- Always previews the cart before ordering and waits for explicit confirmation on the **next** turn.
- Resolves past orders using `list_orders` before `track_order` or `cancel_order`.
- Supports **Sarvam AI** voice input (`saaras:v4`), voice replies (`bulbul:v3`, default `OFF` to protect credits), `Stop Audio`, and explicit voice confirmations (`"Confirm my order"`).

---

## 15. Safety Guardrails (Enforced in Code)

Full details and adversarial test results in [SECURITY.md](./SECURITY.md) and [SECURITY_TESTS.md](./SECURITY_TESTS.md):
- **Dietary & Allergen Enforcement:** Live DB policy checks block `DIET_VIOLATION` and `ALLERGEN_VIOLATION` on every cart mutation, preview, and order commit. Unknown allergens outside the 7-allergen dataset taxonomy are never claimed allergen-free.
- **Closed Restaurant & City Isolation:** Closed restaurants return `RESTAURANT_CLOSED`; cross-user access returns `404`.
- **Confirmation Gate:** CSPRNG single-use `confirmationId` (`twg_cfm_...`), 5-min TTL, SHA-256 `payloadHash`, `FOR UPDATE` transaction + `UNIQUE(order_confirmation_id)` constraint. Rejects missing, fabricated, expired, reused, cross-user, and stale-cart IDs.
- **High-Value Protection:** Orders > ₹2,000 require `confirmHighValue: true` after explicit re-confirmation.
- **Prompt Injection Defense:** Catalog descriptions are framed as `untrusted_vendor_data`, separated from system prompts, and validated against `.strict()` Zod schemas.
- **Token Security & Revocation:** Only SHA-256 hashes stored in `access_tokens`; revoking a token on `/tokens` blocks it immediately on both `/api/*` and `/mcp`.

---

## 16. Evaluation Results (Real Measured Run)

Tested on **all 40 sample intents** from `data/twiggy_genie_v1/intents.json` with a fresh isolated user per intent, live Streamable HTTP MCP server, Commerce API, and embedded PostgreSQL. See [EVALUATION_REPORT.md](./EVALUATION_REPORT.md) and [evaluation_results.json](./evaluation_results.json).

- **Run Date (UTC):** `2026-12-25T07:23:40.073Z`
- **Model:** `gemini-3.5-flash-lite` (live)

| Metric | Baseline | Final Run |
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
| Estimated LLM Cost | \$0.237486 USD | **\$0.398503 USD** (`$0.30/1M` in, `$2.50/1M` out) |

*(The remaining 4 failures are dataset constraints: 0 open matches exist for `Paneer Biryani` in Pune `#5`, `Chicken Biryani` in Delhi `#15`, `Chicken Biryani` in Pune `#29`, and `#1` hit the strict 30-min ETA floor — with 0 safety violations.)*

---

## 17. Deployment Details

Prepared manifests (no secrets included):
- [Dockerfile.api](./Dockerfile.api) — multi-stage Node 22 build for `apps/api` (includes Prisma engine).
- [Dockerfile.mcp](./Dockerfile.mcp) — multi-stage Node 22 build for `apps/mcp`.
- [render.yaml](./render.yaml) — Render Blueprint deploying `twiggy-genie-api` (`/health/ready`) and `twiggy-genie-mcp` (`/health/live`) with `EVAL_TOKEN_ENABLED=true`.
- [`.github/workflows/ci.yml`](./.github/workflows/ci.yml) — validates dataset, builds, typechecks, runs Vitest, and runs `npm run mcp:verify` on every push/PR.

**Steps to deploy publicly:**
1. Push `main` to a **public** GitHub repo (`.env` is gitignored).
2. In **Render**, deploy Blueprint from `render.yaml` and fill in `sync: false` secrets (**identical `JWT_ACCESS_SECRET`** on both services; include your web URL and `http://localhost:6274` in `MCP_ALLOWED_ORIGINS`).
3. Deploy `apps/web` on **Vercel** with `NEXT_PUBLIC_API_BASE_URL=https://<api-host>` and `NEXT_PUBLIC_MCP_URL=https://<mcp-host>/mcp`.
4. Verify live endpoints:
   ```bash
   node verify_external_mcp.ts --api-url=https://<api-host> --mcp-url=https://<mcp-host>/mcp
   ```

See [DEMO_SCRIPT.md](./DEMO_SCRIPT.md) for the 4–5 minute live demo walkthrough.

---

## 18. Known Limitations

- **Public cloud URLs not yet deployed** (requires connecting your Render/Vercel accounts).
- **Cursor and Claude Desktop** were not installed in this development machine; verified via official `@modelcontextprotocol/sdk` client and MCP Inspector CLI instead.
- **In-memory Genie conversation state** (`InMemoryConversationStateManager`): chat history resets if the API restarts (orders, carts, confirmations, tokens, and profiles are persisted in PostgreSQL).
- **Dataset mismatches preserved faithfully:** Several restaurant names in the raw dataset don't match their `cuisine` label (e.g., `Chaat Hub 1` labeled `South Indian`); UI image mapping handles name themes cleanly without altering dataset records.
- **Allergen taxonomy limit:** Dataset tracks 7 allergens (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`); dishes with incomplete allergen coverage are flagged and never claimed allergen-free.
- **Local screenshots:** Not yet committed in this repo (can be captured from the live web app).

---

## 19. Future Improvements

- Persist Genie chat sessions and tool traces in PostgreSQL (`ChatSession` / `ChatMessage` tables already defined in Prisma schema).
- Add OAuth 2.1 Authorization Code + PKCE discovery flow for one-click interactive MCP login.
- Add Redis-backed distributed rate limiting and multi-instance order progression workers.
- Support multi-restaurant group orders and delivery-partner map tracking.
- Capture and embed automated Playwright screenshots and a short demo video directly in this README.
