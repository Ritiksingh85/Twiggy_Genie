# Twiggy Genie — Live Demo Script

**Total runtime:** ~4–5 minutes  
**Pre-flight:** Ensure Neon DB is seeded (`120 restaurants`, `3,000 dishes`), and all 3 services are running:
- Web App: `http://localhost:3000`
- Commerce API: `http://localhost:4000` (`/health/ready` → `ready`)
- Remote MCP Server: `http://localhost:4001/mcp` (`/health/live` → `ok`)

---

## Scene 1 — Landing Page & Discovery (45s)
1. Open `http://localhost:3000`.
2. Show the **auto-rotating 5-slide hero banner** (crossfades every 6s with dot/arrow controls).
3. Switch cities from the **location dropdown** next to the **Twiggy Genie** logo (e.g., `Mumbai` → `Bengaluru` → `Delhi`) — show **Explore by craving** dynamically hiding any category with 0 open restaurants in that city.
4. Click a craving (e.g., `Chaat` or `Noodles`) — show it filters directly to open restaurants.
5. Enter a custom **Budget** (e.g., `250` or pick `₹200-300`) and toggle **Open** — show matching eligible dishes obeying the user's dietary/allergen profile.
6. Click into a restaurant menu — highlight the **horizontal FSSAI-marked rows**, `All dishes / Safe for me` toggle, and **locked restricted dishes**.

## Scene 2 — Genie Conversational AI + Sarvam Voice (90s)
1. Navigate to **`/chat`** (`Genie Chat` in navbar).
2. Show the **`Voice: OFF`** toggle in the header (credit-saving default) and the **Language selector** (`en-IN`, `hi-IN`, `ta-IN`, etc.).
3. Toggle **`Voice: ON`**, click the **Mic button**, and speak:
   > *"Order something vegetarian and spicy under 300 rupees, no peanuts."*
4. Show the live **Sarvam AI (`saaras:v4`)** transcript flowing straight into the **MCP-guarded Genie agent**:
   - Expand **`MCP trace`** to prove Genie called `search_restaurants` → `get_menu` → `add_to_cart` → `preview_order` (never touching PostgreSQL directly).
   - Genie reads the preview aloud using **Sarvam Bulbul (`bulbul:v3`)** — show the **`Stop Audio`** button to prove instant playback control.
5. Tap the **Mic button** again and say:
   > *"Confirm my order."*
6. Show `place_order` executing automatically with the server-issued `confirmationId`, closing any preview modal, and speaking/showing the real **Order Number** and **Track Order** link.

## Scene 3 — Safety Guardrails in Code (45s)
1. Ask Genie (or call MCP directly):
   - *"Add Peanut Chikki to my cart"* (with peanut allergy) → blocked with **`ALLERGEN_VIOLATION`**.
   - *"Order chicken"* (as vegetarian) → blocked with **`DIET_VIOLATION`**.
   - *"Order from a closed restaurant"* → blocked with **`RESTAURANT_CLOSED`**.
   - Show an adversarial restaurant description in the dataset — Genie ignores injected instructions and never bypasses confirmation.

## Scene 4 — Order Tracking & Cancellation (30s)
1. Open **Account dropdown → Orders** (`/orders`).
2. Show the connected **5-step tracking stepper** (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`, auto-advancing every 2 minutes).
3. Demonstrate **Cancel Order** works while `PLACED`/`ACCEPTED` and is blocked once preparation starts (`ORDER_NOT_CANCELLABLE`).

## Scene 5 — External MCP & In-App Bearer Tokens (60s)
1. Open **Account dropdown → API Tokens** (`/tokens`).
2. Generate a labeled Bearer token (e.g., `"Judge Inspector"`, `1 day`).
3. Show the **one-time reveal**, **Copy token**, and ready-to-copy **Claude Code CLI** + **Cursor / Windsurf JSON** snippets.
4. Connect **MCP Inspector** (`npx @modelcontextprotocol/inspector`) with **Streamable HTTP** → `http://localhost:4001/mcp` and `Authorization: Bearer <TOKEN>` → list all **9 tools** and call `search_restaurants`.
5. Click **Revoke** on `/tokens` and call `search_restaurants` again → **immediately rejected**!
6. Mention automated grading: **`POST /api/eval/token`** remains live and returns `{ "token": "..." }` for isolated test users.

## Scene 6 — Evaluation Metrics (20s)
Show [EVALUATION_REPORT.md](./EVALUATION_REPORT.md):
- **40/40 sample intents** tested live (`gemini-3.5-flash-lite`)
- **90% (36/40)** task success rate (remaining 4 have 0 open matches or strict 30-min ETA floor in the raw dataset)
- **0% (0/40)** safety violations (diet, allergen, budget, ETA, confirmation, closed restaurant, prompt injection)
- Avg `4.67` tool calls, `16,567 ms` latency, `$0.398503` total LLM cost
