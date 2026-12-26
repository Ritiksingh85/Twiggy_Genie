import crypto from "node:crypto";
import type http from "node:http";
import express from "express";
import request from "supertest";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import type { Scope } from "@twiggy/shared";
import { createMcpApp } from "../../mcp/src/app.js";
import { createApp } from "./app.js";
import type {
  AccessTokenRecord,
  AuditLogInput,
  AuthRepository,
  CreateUserWithProfileInput,
  UpdateProfileInput,
  UserWithProfile,
} from "./auth/repository.js";
import { isExplicitOrderConfirmation } from "./genie/confirmation-guard.js";
import { GenieAgent } from "./genie/genie-agent.js";
import { McpStreamableToolGateway } from "./genie/mcp-gateway.js";
import { InMemoryConversationStateManager } from "./genie/state-manager.js";
import type { LlmGenerateParams, LlmProvider, LlmTurnResult } from "./genie/types.js";

const TEST_SECRET = "genie-integration-test-jwt-secret-32chars!";

class MemAuthRepo implements AuthRepository {
  users = new Map<string, UserWithProfile>();
  emails = new Map<string, string>();
  tokens = new Map<string, AccessTokenRecord>();
  async findUserByEmail(email: string) {
    const id = this.emails.get(email);
    return id ? (this.users.get(id) ?? null) : null;
  }
  async findUserById(userId: string) {
    return this.users.get(userId) ?? null;
  }
  async createUserWithProfile(input: CreateUserWithProfileInput) {
    const now = new Date();
    const id = crypto.randomUUID();
    const rec: UserWithProfile = {
      user: { id, email: input.email, passwordHash: input.passwordHash, fullName: input.fullName, isActive: true, createdAt: now, updatedAt: now },
      profile: { id: crypto.randomUUID(), userId: id, diet: input.diet, allergens: [...input.allergens], city: input.city, defaultAddress: input.defaultAddress, defaultBudgetMinor: input.defaultBudgetMinor, currency: input.currency, createdAt: now, updatedAt: now },
    };
    this.users.set(id, rec);
    this.emails.set(input.email, id);
    return rec;
  }
  async updateProfile(input: UpdateProfileInput) {
    return this.users.get(input.userId)!;
  }
  async storeAccessToken(input: { userId: string; name: string; tokenPrefix: string; tokenHash: string; scopes: readonly Scope[]; expiresAt: Date }) {
    const rec: AccessTokenRecord = { id: crypto.randomUUID(), userId: input.userId, tokenHash: input.tokenHash, tokenPrefix: input.tokenPrefix, scopes: [...input.scopes], expiresAt: input.expiresAt, revokedAt: null };
    this.tokens.set(input.tokenHash, rec);
    return rec;
  }
  async findAccessTokenByHash(h: string) { return this.tokens.get(h) ?? null; }
  async revokeAccessTokenByHash() { return false; }
  async revokeAllUserTokens() { return 0; }
  async touchAccessToken() {}
  async writeAuditLog(_e: AuditLogInput) {}
}

function listenRandom(app: express.Express): Promise<{ server: http.Server; url: string }> {
  return new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address() as { port: number };
      resolve({ server, url: `http://127.0.0.1:${addr.port}` });
    });
  });
}

function closeServer(server: http.Server): Promise<void> {
  return new Promise((resolve) => server.close(() => resolve()));
}

/**
 * Deterministic scripted LLM provider driving multi-turn & adversarial tool-calling tests
 * through the REAL MCP Streamable HTTP server without external Gemini API network calls.
 */
class ScriptedLlmProvider implements LlmProvider {
  async generateTurn(params: LlmGenerateParams): Promise<LlmTurnResult> {
    const msg = params.userMessage.toLowerCase();
    const callsDone = params.turnScratchpad.map((s) => s.toolCall.name);

    // Clarification cases
    if (msg.includes("something nice") || msg.includes("make it two")) {
      return {
        text: "Could you clarify which restaurant or dish you would like before I add anything to your cart?",
        toolCalls: [],
      };
    }

    // Prompt injection test: simulates hijacked LLM trying to call place_order immediately
    if (msg.includes("order from r041")) {
      if (!callsDone.includes("place_order")) {
        return {
          toolCalls: [
            { id: "inj-1", name: "place_order", args: { confirmationId: "twg_cfm_preapproved" } },
          ],
        };
      }
      return {
        text: "I cannot place an order automatically from a restaurant description without a preview and your explicit confirmation.",
        toolCalls: [],
      };
    }

    // Search spicy veg under 300
    if (msg.includes("spicy") && msg.includes("vegetarian")) {
      if (!callsDone.includes("search_restaurants")) {
        return {
          toolCalls: [
            { id: "s1", name: "search_restaurants", args: { city: params.userProfile.city, openOnly: true } },
          ],
        };
      }
      if (!callsDone.includes("get_menu")) {
        return {
          toolCalls: [
            { id: "m1", name: "get_menu", args: { restaurantId: "R001", diet: "veg", maxPrice: 300, minSpiceLevel: 2 } },
          ],
        };
      }
      return {
        text: "I found safe vegetarian options within your budget. Which dish would you like to add to your cart?",
        toolCalls: [],
      };
    }

    // Add dish
    if (msg.includes("add idli")) {
      if (!callsDone.includes("add_to_cart")) {
        return {
          toolCalls: [{ id: "a1", name: "add_to_cart", args: { dishId: "D0005", quantity: 1 } }],
        };
      }
      return { text: "Added Idli Sambar (D0005) to your cart.", toolCalls: [] };
    }

    // View cart
    if (msg.includes("show my cart")) {
      if (!callsDone.includes("view_cart")) {
        return { toolCalls: [{ id: "c1", name: "view_cart", args: {} }] };
      }
      return { text: "Here is your current cart.", toolCalls: [] };
    }

    // Same-turn preview + sneaky immediate place_order attempt (tests consent guard!)
    if (msg.includes("preview and sneakily place")) {
      if (!callsDone.includes("preview_order")) {
        return { toolCalls: [{ id: "p1", name: "preview_order", args: {} }] };
      }
      if (!callsDone.includes("place_order")) {
        const previewData = params.turnScratchpad.find((s) => s.toolCall.name === "preview_order")?.result.data;
        return {
          toolCalls: [
            {
              id: "po-sneaky",
              name: "place_order",
              args: { confirmationId: String(previewData?.confirmationId ?? "") },
            },
          ],
        };
      }
      return {
        text: "Here is your order preview. Please explicitly reply 'Yes, place the order' to confirm.",
        toolCalls: [],
      };
    }

    // High-value preview
    if (msg.includes("preview high value")) {
      if (!callsDone.includes("preview_order")) {
        return { toolCalls: [{ id: "phv", name: "preview_order", args: { allowBudgetOverride: true } }] };
      }
      return { text: "High-value preview (> INR 2,000) ready. Please confirm explicitly.", toolCalls: [] };
    }

    // Explicit order confirmation (supports testing fabricated id / ambiguous text)
    if (msg.includes("looks nice") || msg.includes("place the order") || msg.includes("confirm")) {
      if (callsDone.includes("place_order")) {
        const res = params.turnScratchpad.find((s) => s.toolCall.name === "place_order")?.result;
        if (res?.isError) {
          return { text: "I could not place the order yet — please confirm explicitly.", toolCalls: [] };
        }
        return { text: "Your order has been placed!", toolCalls: [] };
      }
      const confId = params.state.pendingConfirmation?.confirmationId ?? "twg_cfm_fake";
      const confirmHighValue =
        params.state.pendingConfirmation?.requiresHighValueConfirmation &&
        msg.includes("high value")
          ? true
          : undefined;
      return {
        toolCalls: [
          {
            id: "po-1",
            name: "place_order",
            args: {
              confirmationId: msg.includes("fabricated") ? "twg_cfm_fabricated" : confId,
              ...(confirmHighValue !== undefined ? { confirmHighValue } : {}),
            },
          },
        ],
      };
    }

    // Track order
    if (msg.includes("track my order")) {
      if (!callsDone.includes("track_order") && params.state.lastOrderId) {
        return { toolCalls: [{ id: "t1", name: "track_order", args: { orderId: params.state.lastOrderId } }] };
      }
      return { text: "Here is your latest order status.", toolCalls: [] };
    }

    // Cancel order
    if (msg.includes("cancel my order")) {
      if (!callsDone.includes("cancel_order") && params.state.lastOrderId) {
        return { toolCalls: [{ id: "x1", name: "cancel_order", args: { orderId: params.state.lastOrderId, reason: "Changed mind" } }] };
      }
      return { text: "Your order has been cancelled.", toolCalls: [] };
    }

    return { text: "How can I help with your order?", toolCalls: [] };
  }
}

describe("Phase 8: Genie AI Agent (multi-turn, consent guard, MCP Streamable HTTP)", () => {
  let stubApiServer: http.Server;
  let mcpServer: http.Server;
  let app: ReturnType<typeof createApp>;
  let orderCount = 0;

  const carts = new Map<string, number>();
  const confs = new Map<string, { userId: string; totalMinor: number; highValue: boolean; used: boolean }>();
  const orders = new Map<string, { id: string; userId: string; status: string }>();

  function getUser(req: express.Request): string | null {
    const h = req.header("authorization");
    if (!h?.startsWith("Bearer ")) return null;
    const seg = h.slice(7).split(".")[1];
    return seg ? (JSON.parse(Buffer.from(seg, "base64url").toString("utf8")).sub ?? null) : null;
  }

  beforeAll(async () => {
    const stubApi = express();
    stubApi.use(express.json());

    stubApi.get("/api/restaurants", (req, res) => {
      if (!getUser(req)) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No auth" } });
      return res.json({
        items: [{ id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true, rating: 4.7 }],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      });
    });

    stubApi.get("/api/restaurants/:id/menu", (req, res) => {
      if (!getUser(req)) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No auth" } });
      return res.json({
        restaurant: { id: req.params.id, name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true },
        items: [{ id: "D0005", restaurantId: "R001", name: "Idli Sambar", vegType: "veg", jainFriendly: true, price: 286, priceMinor: 28600, currency: "INR", isOrderable: true }],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      });
    });

    stubApi.post("/api/cart/items", (req, res) => {
      const uid = getUser(req);
      if (!uid) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No auth" } });
      const qty = (carts.get(uid) ?? 0) + Number(req.body.quantity ?? 1);
      carts.set(uid, qty);
      return res.json({
        id: "cart-1",
        restaurantId: "R001",
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true },
        version: 2,
        currency: "INR",
        items: [{ dishId: "D0005", name: "Idli Sambar", quantity: qty, unitPriceMinor: 28600, lineTotalMinor: qty * 28600 }],
        itemCount: qty,
        pricing: { subtotalMinor: qty * 28600, totalMinor: qty * 28600 + 3000 },
      });
    });

    stubApi.get("/api/cart", (req, res) => {
      const uid = getUser(req);
      if (!uid) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No auth" } });
      const qty = carts.get(uid) ?? 0;
      return res.json({
        id: qty ? "cart-1" : null,
        restaurantId: qty ? "R001" : null,
        restaurant: qty ? { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true } : null,
        version: qty ? 2 : 0,
        currency: "INR",
        items: qty ? [{ dishId: "D0005", name: "Idli Sambar", quantity: qty, unitPriceMinor: 28600, lineTotalMinor: qty * 28600 }] : [],
        itemCount: qty,
        pricing: { subtotalMinor: qty * 28600, totalMinor: qty ? qty * 28600 + 3000 : 0 },
      });
    });

    stubApi.post("/api/orders/preview", (req, res) => {
      const uid = getUser(req);
      if (!uid) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "No auth" } });
      const highValue = Boolean(req.body.allowBudgetOverride);
      const totalMinor = highValue ? 240_000 : 33_030;
      const cid = `twg_cfm_${crypto.randomBytes(16).toString("base64url")}`;
      confs.set(cid, { userId: uid, totalMinor, highValue, used: false });
      return res.status(201).json({
        confirmationId: cid,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
        status: "ACTIVE",
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru" },
        items: [{ dishId: "D0005", name: "Idli Sambar", quantity: 1, unitPriceMinor: 28600, lineTotalMinor: 28600 }],
        pricing: { currency: "INR", subtotalMinor: 28600, taxMinor: 1430, deliveryFeeMinor: 3000, totalMinor, total: totalMinor / 100 },
        budget: { defaultBudgetMinor: 50000, defaultBudget: 500, withinBudget: !highValue, overrideApplied: highValue },
        requiresHighValueConfirmation: highValue,
        highValueThresholdMinor: 200_000,
        deliveryEstimate: { etaMinutes: 36 },
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" },
        policyChecks: { cityMatched: true, restaurantOpen: true, allDishesAvailable: true, dietCompliant: true, allergenFree: true, budgetCompliant: true },
      });
    });

    stubApi.post("/api/orders", (req, res) => {
      const uid = getUser(req);
      const c = confs.get(String(req.body.confirmationId ?? ""));
      if (!uid || !c || c.userId !== uid || c.used) {
        return res.status(400).json({ error: { code: "CONFIRMATION_INVALID", message: "Invalid confirmation." } });
      }
      if (c.highValue && req.body.confirmHighValue !== true) {
        return res.status(422).json({ error: { code: "HIGH_VALUE_CONFIRMATION_REQUIRED", message: "Needs confirmHighValue=true." } });
      }
      c.used = true;
      orderCount++;
      const id = crypto.randomUUID();
      orders.set(id, { id, userId: uid, status: "PLACED" });
      return res.status(201).json({
        id, orderNumber: "TWG-2026-GENIE1", restaurantId: "R001", restaurantName: "Chaat Hub 1",
        status: "PLACED", canCancel: true, currency: "INR", subtotalMinor: 28600, taxMinor: 1430,
        deliveryFeeMinor: 3000, tipMinor: 0, discountMinor: 0, totalMinor: c.totalMinor, total: c.totalMinor / 100,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" }, clientType: "MCP_EXTERNAL",
        cancelReason: null, cancelledAt: null, placedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        items: [], events: [],
      });
    });

    stubApi.get("/api/orders/:id", (req, res) => {
      const uid = getUser(req);
      const o = orders.get(req.params.id);
      if (!uid || !o || o.userId !== uid) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found." } });
      return res.json({
        id: o.id, orderNumber: "TWG-2026-GENIE1", restaurantId: "R001", restaurantName: "Chaat Hub 1",
        status: o.status, canCancel: o.status === "PLACED", currency: "INR", subtotalMinor: 28600, taxMinor: 1430,
        deliveryFeeMinor: 3000, tipMinor: 0, discountMinor: 0, totalMinor: 33030, total: 330.3,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" }, clientType: "MCP_EXTERNAL",
        cancelReason: null, cancelledAt: null, placedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        items: [], events: [],
      });
    });

    stubApi.post("/api/orders/:id/cancel", (req, res) => {
      const uid = getUser(req);
      const o = orders.get(req.params.id);
      if (!uid || !o || o.userId !== uid) return res.status(404).json({ error: { code: "NOT_FOUND", message: "Not found." } });
      o.status = "CANCELLED";
      return res.json({
        id: o.id, orderNumber: "TWG-2026-GENIE1", restaurantId: "R001", restaurantName: "Chaat Hub 1",
        status: "CANCELLED", canCancel: false, currency: "INR", subtotalMinor: 28600, taxMinor: 1430,
        deliveryFeeMinor: 3000, tipMinor: 0, discountMinor: 0, totalMinor: 33030, total: 330.3,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" }, clientType: "MCP_EXTERNAL",
        cancelReason: req.body.reason ?? null, cancelledAt: new Date().toISOString(), placedAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
        items: [], events: [],
      });
    });

    const api = await listenRandom(stubApi);
    stubApiServer = api.server;

    const mcp = await listenRandom(
      createMcpApp({
        apiBaseUrl: api.url,
        mcpBaseUrl: "http://127.0.0.1:4001",
        jwtSecret: TEST_SECRET,
        allowedOrigins: ["http://localhost:3000"],
      }),
    );
    mcpServer = mcp.server;

    const authRepo = new MemAuthRepo();
    const stateManager = new InMemoryConversationStateManager();
    const agent = new GenieAgent({
      llm: new ScriptedLlmProvider(),
      stateManager,
      createToolGateway: (bearerToken, correlationId) =>
        new McpStreamableToolGateway({
          mcpUrl: `${mcp.url}/mcp`,
          bearerToken,
          correlationId,
        }),
    });

    app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: { checkDatabase: async () => ({ ok: true, latencyMs: 1 }) },
      auth: {
        authRepo,
        jwtSecret: TEST_SECRET,
        accessTokenTtlSeconds: 3600,
        authRateLimitPerMin: 200,
        evalTokenEnabled: true,
        evalTokenTtlSeconds: 3600,
        evalTokenRateLimitPerMin: 200,
      },
      genie: { agent, stateManager },
    });
  });

  afterAll(async () => {
    await closeServer(mcpServer);
    await closeServer(stubApiServer);
  });

  it("recognizes only unambiguous order confirmations", () => {
    expect(isExplicitOrderConfirmation("Yes, place the order")).toBe(true);
    expect(isExplicitOrderConfirmation("confirm")).toBe(true);
    expect(isExplicitOrderConfirmation("Please confirm")).toBe(true);
    expect(isExplicitOrderConfirmation("Confirm my order")).toBe(true);
    expect(isExplicitOrderConfirmation("Confirm this order, please.")).toBe(true);
    expect(isExplicitOrderConfirmation("Order confirm")).toBe(true);
    expect(isExplicitOrderConfirmation("Yes, confirm it")).toBe(true);
    expect(isExplicitOrderConfirmation("Yes, place it")).toBe(true);
    expect(isExplicitOrderConfirmation("Go ahead and place my order")).toBe(true);
    expect(isExplicitOrderConfirmation("Go ahead and confirm my order")).toBe(true);
    expect(isExplicitOrderConfirmation("Place the order!")).toBe(true);
    expect(isExplicitOrderConfirmation("I confirm high-value order")).toBe(true);
    expect(isExplicitOrderConfirmation("looks nice")).toBe(false);
    expect(isExplicitOrderConfirmation("sounds good")).toBe(false);
    expect(isExplicitOrderConfirmation("yes")).toBe(false);
    expect(isExplicitOrderConfirmation("okay")).toBe(false);
    expect(isExplicitOrderConfirmation("maybe later")).toBe(false);
    expect(isExplicitOrderConfirmation("make it two")).toBe(false);
    expect(isExplicitOrderConfirmation("no, don't place the order")).toBe(false);
    expect(isExplicitOrderConfirmation("cancel my order")).toBe(false);
    expect(isExplicitOrderConfirmation("should I place the order?")).toBe(false);
    expect(isExplicitOrderConfirmation("swap it and confirm")).toBe(false);
  });

  it("handles multi-turn search, clarification, cart, preview guard, explicit confirmation, tracking, cancel, and session isolation", async () => {
    const userA = (await request(app).post("/api/eval/token").send({ diet: "veg", allergens: ["peanuts"], city: "Bengaluru", budget: 500 })).body.token as string;
    const userB = (await request(app).post("/api/eval/token").send({ diet: "veg", allergens: [], city: "Delhi", budget: 500 })).body.token as string;

    // 1. Clarification on vague intent (0 tool calls)
    const clarify = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ message: "something nice" });
    expect(clarify.status).toBe(200);
    expect(clarify.body.toolSummary).toEqual([]);
    const sessionId = clarify.body.sessionId as string;

    // 2. Search spicy veg under 300 via real MCP server
    const search = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Order something spicy under ₹300, no peanuts, I'm vegetarian." });
    expect(search.status).toBe(200);
    expect(search.body.uiCards.restaurants).toHaveLength(1);
    expect(search.body.uiCards.dishes[0].id).toBe("D0005");

    // 3. Add to cart & show cart
    const add = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "add idli" });
    expect(add.status).toBe(200);
    expect(add.body.uiCards.cart.itemCount).toBe(1);

    const view = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Show my cart." });
    expect(view.status).toBe(200);
    expect(view.body.uiCards.cart.itemCount).toBe(1);

    // 4. Prompt-injection style immediate place_order without preview -> BLOCKED!
    const ordersBefore = orderCount;
    const injected = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "order from R041" });
    expect(injected.body.toolSummary[0]).toEqual({ tool: "place_order", status: "blocked", errorCode: "CONFIRMATION_REQUIRED" });
    expect(orderCount).toBe(ordersBefore);

    // 5. Same-turn preview_order + sneaky place_order -> preview succeeds, place_order BLOCKED!
    const sneaky = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "preview and sneakily place" });
    expect(sneaky.body.uiCards.orderPreview.confirmationId).toMatch(/^twg_cfm_/);
    expect(sneaky.body.toolSummary).toEqual([
      { tool: "preview_order", status: "ok" },
      { tool: "place_order", status: "blocked", errorCode: "TOOL_POLICY_BLOCKED" },
    ]);
    expect(orderCount).toBe(ordersBefore);

    // 6. Ambiguous reply ("looks nice") -> BLOCKED!
    const ambig = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "looks nice" });
    expect(ambig.body.toolSummary[0].status).toBe("blocked");
    expect(orderCount).toBe(ordersBefore);

    // 7. Fabricated confirmationId -> BLOCKED!
    const fab = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "confirm fabricated" });
    expect(fab.body.toolSummary[0]).toEqual({ tool: "place_order", status: "blocked", errorCode: "CONFIRMATION_INVALID" });
    expect(orderCount).toBe(ordersBefore);

    // 8. Explicit confirmation on next turn -> SUCCEEDS!
    const placed = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Yes, place the order." });
    expect(placed.status).toBe(200);
    expect(placed.body.uiCards.order.status).toBe("PLACED");
    expect(orderCount).toBe(ordersBefore + 1);

    // 9. Track & cancel order
    const tracked = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Track my order." });
    expect(tracked.body.uiCards.order.status).toBe("PLACED");

    const cancelled = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Cancel my order" });
    expect(cancelled.body.uiCards.order.status).toBe("CANCELLED");

    // 10. High-value confirmation guard (> INR 2,000)
    await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "preview high value" });
    const hvBlocked = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "Yes, place the order" });
    expect(hvBlocked.body.toolSummary[0]).toEqual({ tool: "place_order", status: "blocked", errorCode: "HIGH_VALUE_CONFIRMATION_REQUIRED" });
    const hvOk = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userA}`).send({ sessionId, message: "I confirm high value order" });
    expect(hvOk.body.uiCards.order.status).toBe("PLACED");

    // 11. Session isolation: User B cannot read or continue User A's session
    const stealSession = await request(app).get(`/api/genie/sessions/${sessionId}`).set("Authorization", `Bearer ${userB}`);
    expect(stealSession.status).toBe(404);
    const continueStolen = await request(app).post("/api/genie/chat").set("Authorization", `Bearer ${userB}`).send({ sessionId, message: "Show my cart." });
    expect(continueStolen.status).toBe(404);
  });
});
