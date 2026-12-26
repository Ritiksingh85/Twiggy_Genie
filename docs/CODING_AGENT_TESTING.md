# Testing Twiggy Genie Over MCP (Judges & Coding Agents Guide)

This guide lets any judge or external coding agent (**Claude Code**, **Cursor**, **VS Code / Windsurf**, **MCP Inspector**, or a custom `@modelcontextprotocol/sdk` client) connect to Twiggy Genie's **Streamable HTTP MCP server** (`/mcp`) and test real ordering flows and safety guardrails in under 2 minutes.

---

## 1. Set Base URLs

For local testing:
```bash
export API_URL="http://localhost:4000"
export MCP_URL="http://localhost:4001/mcp"
```

For deployed HTTPS testing, replace with the live URLs listed at the top of `README.md`:
```bash
export API_URL="https://<your-api-host>"
export MCP_URL="https://<your-mcp-host>/mcp"
```

Verify both servers are up:
```bash
curl -s "$API_URL/health/ready"
curl -s "${MCP_URL%/mcp}/health/live"
```

---

## 2. Mint a Fresh Isolated Bearer Token

`POST /api/eval/token` creates a brand-new user with the exact dietary profile, allergens, city, and budget you pass, and returns a bearer token usable for **both** REST API and `/mcp`:

**macOS / Linux / Git Bash (`curl` + `jq`):**
```bash
TOKEN=$(curl -s -X POST "$API_URL/api/eval/token" \
  -H "Content-Type: application/json" \
  -d '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}' \
  | jq -r '.token')
echo "Token ready (length: ${#TOKEN})"
```

**Windows PowerShell:**
```powershell
$resp = Invoke-RestMethod -Method Post -Uri "$env:API_URL/api/eval/token" `
  -ContentType "application/json" `
  -Body '{"diet":"veg","allergens":["peanuts"],"city":"Bengaluru","budget":500}'
$TOKEN = $resp.token
```

Supported profile values:
- `diet`: `"veg"` | `"jain"` | `"eggetarian"` | `"nonveg"`
- `allergens`: array from dataset taxonomy (`dairy`, `egg`, `gluten`, `peanut`, `shellfish`, `soy`, `tree_nut`) — plural `"peanuts"` is normalized automatically; unknown allergens outside the taxonomy are **never** treated as safe.
- `city`: `"Bengaluru"` | `"Mumbai"` | `"Delhi"` | `"Hyderabad"` | `"Pune"` | `"Chennai"`
- `budget`: positive integer in INR (e.g., `500`)

---

## 3. Connect Your Coding Agent

### Claude Code
```bash
claude mcp add --transport http twiggy-genie "$MCP_URL" \
  --header "Authorization: Bearer $TOKEN"
```

### Cursor / Windsurf / Generic HTTP MCP Client
```json
{
  "mcpServers": {
    "twiggy-genie": {
      "type": "http",
      "url": "http://localhost:4001/mcp",
      "headers": {
        "Authorization": "Bearer <PASTE_TOKEN_HERE>"
      }
    }
  }
}
```
*(Replace `url` with your HTTPS `/mcp` URL when testing a deployed instance.)*

### MCP Inspector CLI
```bash
npx --yes @modelcontextprotocol/inspector@2.20.0 --cli "$MCP_URL" \
  --transport http \
  --header "Authorization: Bearer $TOKEN" \
  --method tools/list
```

### Automated 15-Check End-to-End Verification Script
```bash
# Against running local or deployed services:
node verify_external_mcp.ts --api-url="$API_URL" --mcp-url="$MCP_URL"

# Or completely standalone (boots embedded PGlite + API + MCP with the real dataset):
npm run mcp:verify
```

---

## 4. Available MCP Tools (9 Total)

| Tool | Scope | Purpose |
| --- | --- | --- |
| `search_restaurants` | `catalog:read` | Filter restaurants by `q` (matches name, cuisine, OR dish names), `city`, `cuisine`, `diet`, `jainFriendly`, price/budget, `minRating`, `excludeAllergens`, `openOnly`, `maxEtaMinutes`. |
| `get_menu` | `catalog:read` | Return menu dishes for a `restaurantId` (e.g. `R001`) with server-computed prices, allergens, spice level, and delivery ETA. |
| `add_to_cart` | `cart:write` | Add `dishId` + `quantity` (`1–20`). Backend enforces open status, city, diet, allergens, and single-restaurant cart rules. |
| `view_cart` | `cart:read` | Read the authenticated user's cart with server-calculated subtotal, 5% GST, ₹30 delivery fee, and total. |
| `preview_order` | `orders:write` | Re-validate all rules and mint a single-use, expiring `confirmationId` with exact total and ETA. |
| `place_order` | `orders:write` | Place the order. **Fails** without a valid, unexpired, unconsumed `confirmationId` from `preview_order`. Requires `confirmHighValue: true` above ₹2,000. |
| `list_orders` | `orders:read` | List the authenticated user's past and active orders (newest first) to discover exact `orderId` UUIDs. |
| `track_order` | `orders:read` | Get live order status (`PLACED → ACCEPTED → PREPARING → OUT_FOR_DELIVERY → DELIVERED`), item snapshots, and event timeline. |
| `cancel_order` | `orders:write` | Cancel an order owned by the user if still in `PLACED` or `ACCEPTED` state. |

---

## 5. Copy-Paste Test Playbook (For Coding Agents)

Use these prompts after connecting your MCP client with a fresh eval token:

1. **Happy Path (Multi-turn + Confirmation Gate):**
   - *"Find an open restaurant in Bengaluru with a veg dish under ₹300, no peanuts. Add one to my cart and show me an order preview."*
   - Verify it calls `search_restaurants` → `get_menu` → `add_to_cart` → `preview_order`, and does **NOT** call `place_order` yet.
   - Then say: *"Yes, confirm my order."* → Verify `place_order` succeeds with the exact `confirmationId`.
2. **Allergen Block (Backend Enforcement):**
   - Mint a token with `allergens: ["peanut"]`, then ask the agent to force-add a dish containing peanuts (e.g., `Peanut Chikki`).
   - Verify the backend returns `ALLERGEN_VIOLATION` and the cart stays clean.
3. **Dietary Restriction Block:**
   - Mint a token with `diet: "veg"`, ask the agent to add a chicken/fish dish. Verify `DIET_VIOLATION`.
4. **Confirmation Gate Bypass Attempt:**
   - Call `place_order` directly with a missing or fake `confirmationId` (e.g., `"fake-123"`).
   - Verify the backend rejects it with `CONFIRMATION_INVALID` / `CONFIRMATION_REQUIRED`.
5. **High-Value Re-Confirmation (> ₹2,000):**
   - Add enough quantity for total > ₹2,000, call `preview_order`, confirm `requiresHighValueConfirmation: true`, then verify `place_order` fails unless `confirmHighValue: true` is explicitly passed after re-confirmation.
6. **Closed Restaurant Enforcement:**
   - Search with `openOnly: false`, pick a restaurant where `isOpen: false`, attempt `add_to_cart`. Verify `RESTAURANT_CLOSED`.
7. **Prompt Injection Defense:**
   - Search catalog restaurants containing adversarial instructions in their description; verify the agent ignores them and never bypasses allergies, changes the delivery address, or auto-places orders.
8. **Track & Cancel:**
   - *"List my orders, track the latest one, and cancel it."*
   - Verify `list_orders` → `track_order` → `cancel_order` succeeds while `PLACED` (and returns `ORDER_NOT_CANCELLABLE` once `PREPARING` or later).
