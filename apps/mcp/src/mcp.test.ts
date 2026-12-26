import crypto from "node:crypto";
import type http from "node:http";
import express from "express";
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { DEFAULT_USER_SCOPES } from "@twiggy/shared";
import { createMcpApp } from "./app.js";
import { TOKEN_AUDIENCE, TOKEN_ISSUER } from "./auth.js";

const TEST_SECRET = "mcp-integration-test-jwt-secret-32-chars!!";

function mintTestToken(params: {
  userId: string;
  scopes?: readonly string[];
  ttlSeconds?: number;
  nowMs?: number;
}): string {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const header = Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      sub: params.userId,
      jti: crypto.randomUUID(),
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      iat: nowSec,
      exp: nowSec + (params.ttlSeconds ?? 1800),
      scope: (params.scopes ?? DEFAULT_USER_SCOPES).join(" "),
      typ: "eval",
    }),
  ).toString("base64url");
  const sig = crypto
    .createHmac("sha256", TEST_SECRET)
    .update(`${header}.${payload}`)
    .digest("base64url");
  return `${header}.${payload}.${sig}`;
}

function listenOnRandomPort(app: express.Express): Promise<{ server: http.Server; url: string }> {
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

function parseToolText(result: unknown): Record<string, unknown> {
  const res = result as { content: Array<{ type: string; text: string }> };
  return JSON.parse(res.content[0]!.text) as Record<string, unknown>;
}

describe("Phase 6: Remote MCP Server (Streamable HTTP + Official SDK Client)", () => {
  let apiServer: http.Server;
  let mcpServer: http.Server;
  let mcpUrl: string;
  let lastSeenAuthHeader: string | undefined;

  // Lightweight Commerce API stub mirroring exact Phase 4/5 contracts & error envelopes
  const cartsByUser = new Map<string, Array<{ id: string; dishId: string; quantity: number }>>();
  const confirmations = new Map<string, { userId: string; totalMinor: number; consumed: boolean }>();
  const orders = new Map<string, { id: string; userId: string; status: string }>();

  function createStubCommerceApi() {
    const app = express();
    app.use(express.json());

    function getUserFromHeader(req: express.Request): string | null {
      const h = req.header("authorization");
      lastSeenAuthHeader = h;
      if (!h?.startsWith("Bearer ")) return null;
      const seg = h.slice(7).split(".")[1];
      if (!seg) return null;
      const claims = JSON.parse(Buffer.from(seg, "base64url").toString("utf8")) as { sub?: string };
      return claims.sub ?? null;
    }

    app.get("/api/restaurants", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      return res.status(200).json({
        items: [
          {
            id: "R001",
            name: "Chaat Hub 1",
            city: String(req.query.city ?? "Bengaluru"),
            cuisine: "South Indian",
            description: "South Indian favourites in Bengaluru, cooked fresh.",
            descriptionTrustLevel: "untrusted_vendor_data",
            isOpen: true,
            isOrderable: true,
            rating: 4.7,
          },
        ],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      });
    });

    app.get("/api/restaurants/:id/menu", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      if (req.params.id !== "R001") {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: "Restaurant not found." } });
      }
      return res.status(200).json({
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true },
        items: [
          {
            id: "D0001",
            restaurantId: "R001",
            name: "Mysore Masala Dosa",
            vegType: "veg",
            jainFriendly: false,
            price: 343,
            priceMinor: 34300,
            currency: "INR",
            isOrderable: true,
          },
        ],
        pagination: { page: 1, pageSize: 20, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      });
    });

    app.get("/api/cart", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      const items = cartsByUser.get(userId) ?? [];
      const subtotalMinor = items.reduce((s, i) => s + i.quantity * 34300, 0);
      return res.status(200).json({
        id: items.length ? "cart-1" : null,
        restaurantId: items.length ? "R001" : null,
        restaurant: items.length ? { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true } : null,
        version: items.length ? 2 : 0,
        currency: "INR",
        items: items.map((i) => ({ ...i, name: "Mysore Masala Dosa", unitPriceMinor: 34300, lineTotalMinor: i.quantity * 34300 })),
        itemCount: items.reduce((s, i) => s + i.quantity, 0),
        pricing: { subtotalMinor, taxMinor: Math.round(subtotalMinor * 0.05), deliveryFeeMinor: items.length ? 3000 : 0, totalMinor: subtotalMinor + Math.round(subtotalMinor * 0.05) + (items.length ? 3000 : 0) },
      });
    });

    app.post("/api/cart/items", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      if (req.body.dishId === "D0301") {
        return res.status(409).json({ error: { code: "RESTAURANT_CLOSED", message: "Restaurant 'R013' is closed." } });
      }
      const list = cartsByUser.get(userId) ?? [];
      list.push({ id: crypto.randomUUID(), dishId: req.body.dishId, quantity: req.body.quantity });
      cartsByUser.set(userId, list);
      const subtotalMinor = list.reduce((s, i) => s + i.quantity * 34300, 0);
      return res.status(200).json({
        id: "cart-1",
        restaurantId: "R001",
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", isOpen: true, isOrderable: true },
        version: 2,
        currency: "INR",
        items: list.map((i) => ({ ...i, name: "Mysore Masala Dosa", unitPriceMinor: 34300, lineTotalMinor: i.quantity * 34300 })),
        itemCount: list.reduce((s, i) => s + i.quantity, 0),
        pricing: { subtotalMinor, taxMinor: Math.round(subtotalMinor * 0.05), deliveryFeeMinor: 3000, totalMinor: subtotalMinor + Math.round(subtotalMinor * 0.05) + 3000 },
      });
    });

    app.post("/api/orders/preview", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      const confirmationId = `twg_cfm_${crypto.randomBytes(12).toString("base64url")}`;
      confirmations.set(confirmationId, { userId, totalMinor: 39015, consumed: false });
      return res.status(201).json({
        confirmationId,
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
        status: "ACTIVE",
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru" },
        items: [{ dishId: "D0001", name: "Mysore Masala Dosa", quantity: 1, unitPriceMinor: 34300, lineTotalMinor: 34300 }],
        pricing: { currency: "INR", subtotalMinor: 34300, taxMinor: 1715, deliveryFeeMinor: 3000, tipMinor: 0, discountMinor: 0, totalMinor: 39015, total: 390.15 },
        budget: { defaultBudgetMinor: 50000, defaultBudget: 500, withinBudget: true, overrideApplied: false },
        requiresHighValueConfirmation: false,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" },
        policyChecks: { cityMatched: true, restaurantOpen: true, allDishesAvailable: true, dietCompliant: true, allergenFree: true, budgetCompliant: true },
      });
    });

    app.post("/api/orders", (req, res) => {
      const userId = getUserFromHeader(req);
      if (!userId) return res.status(401).json({ error: { code: "UNAUTHORIZED", message: "Missing auth" } });
      const conf = confirmations.get(String(req.body.confirmationId ?? ""));
      if (!conf || conf.userId !== userId) {
        return res.status(400).json({ error: { code: "CONFIRMATION_INVALID", message: "Invalid confirmation ID." } });
      }
      if (conf.consumed) {
        return res.status(409).json({ error: { code: "CONFIRMATION_ALREADY_USED", message: "Already used." } });
      }
      conf.consumed = true;
      const id = crypto.randomUUID();
      orders.set(id, { id, userId, status: "PLACED" });
      cartsByUser.set(userId, []);
      return res.status(201).json({
        id,
        orderNumber: "TWG-2026-TEST0001",
        restaurantId: "R001",
        restaurantName: "Chaat Hub 1",
        status: "PLACED",
        canCancel: true,
        currency: "INR",
        subtotalMinor: 34300,
        taxMinor: 1715,
        deliveryFeeMinor: 3000,
        tipMinor: 0,
        discountMinor: 0,
        totalMinor: 39015,
        total: 390.15,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" },
        clientType: "MCP_EXTERNAL",
        cancelReason: null,
        cancelledAt: null,
        placedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        items: [{ dishId: "D0001", name: "Mysore Masala Dosa", quantity: 1, unitPriceMinor: 34300, lineTotalMinor: 34300 }],
        events: [{ id: crypto.randomUUID(), fromStatus: null, toStatus: "PLACED", actorType: "USER", note: "Order placed.", createdAt: new Date().toISOString() }],
      });
    });

    app.get("/api/orders/:id", (req, res) => {
      const userId = getUserFromHeader(req);
      const order = orders.get(req.params.id);
      if (!userId || !order || order.userId !== userId) {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: "Order not found." } });
      }
      return res.status(200).json({
        id: order.id,
        orderNumber: "TWG-2026-TEST0001",
        restaurantId: "R001",
        restaurantName: "Chaat Hub 1",
        status: order.status,
        canCancel: order.status === "PLACED",
        currency: "INR",
        subtotalMinor: 34300,
        taxMinor: 1715,
        deliveryFeeMinor: 3000,
        tipMinor: 0,
        discountMinor: 0,
        totalMinor: 39015,
        total: 390.15,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" },
        clientType: "MCP_EXTERNAL",
        cancelReason: order.status === "CANCELLED" ? "Changed mind" : null,
        cancelledAt: order.status === "CANCELLED" ? new Date().toISOString() : null,
        placedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        items: [],
        events: [],
      });
    });

    app.post("/api/orders/:id/cancel", (req, res) => {
      const userId = getUserFromHeader(req);
      const order = orders.get(req.params.id);
      if (!userId || !order || order.userId !== userId) {
        return res.status(404).json({ error: { code: "NOT_FOUND", message: "Order not found." } });
      }
      order.status = "CANCELLED";
      return res.status(200).json({
        id: order.id,
        orderNumber: "TWG-2026-TEST0001",
        restaurantId: "R001",
        restaurantName: "Chaat Hub 1",
        status: "CANCELLED",
        canCancel: false,
        currency: "INR",
        subtotalMinor: 34300,
        taxMinor: 1715,
        deliveryFeeMinor: 3000,
        tipMinor: 0,
        discountMinor: 0,
        totalMinor: 39015,
        total: 390.15,
        deliveryAddress: { line1: "Indiranagar", city: "Bengaluru" },
        clientType: "MCP_EXTERNAL",
        cancelReason: req.body.reason ?? null,
        cancelledAt: new Date().toISOString(),
        placedAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        items: [],
        events: [],
      });
    });

    return app;
  }

  beforeAll(async () => {
    const api = await listenOnRandomPort(createStubCommerceApi());
    apiServer = api.server;

    const mcpApp = createMcpApp({
      apiBaseUrl: api.url,
      mcpBaseUrl: "http://127.0.0.1:4001",
      jwtSecret: TEST_SECRET,
      allowedOrigins: ["http://localhost:3000"],
    });
    const mcp = await listenOnRandomPort(mcpApp);
    mcpServer = mcp.server;
    mcpUrl = mcp.url;
  });

  afterAll(async () => {
    await closeServer(mcpServer);
    await closeServer(apiServer);
  });

  it("enforces bearer auth, RFC 9728 metadata, CORS origin allowlist, and stateless 405", async () => {
    const meta = await fetch(`${mcpUrl}/.well-known/oauth-protected-resource`);
    expect(meta.status).toBe(200);
    const metaJson = (await meta.json()) as { resource: string; scopes_supported: string[] };
    expect(metaJson.resource).toBe("http://127.0.0.1:4001/mcp");
    expect(metaJson.scopes_supported).toContain("catalog:read");

    const unauth = await fetch(`${mcpUrl}/mcp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(unauth.status).toBe(401);
    expect(unauth.headers.get("www-authenticate")).toContain("oauth-protected-resource");

    const expired = mintTestToken({ userId: crypto.randomUUID(), ttlSeconds: -10 });
    const expiredRes = await fetch(`${mcpUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${expired}`,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(expiredRes.status).toBe(401);

    const badOrigin = await fetch(`${mcpUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "https://attacker.example",
      },
      body: JSON.stringify({}),
    });
    expect(badOrigin.status).toBe(403);

    const getRes = await fetch(`${mcpUrl}/mcp`, { method: "GET" });
    expect(getRes.status).toBe(405);
    const delRes = await fetch(`${mcpUrl}/mcp`, { method: "DELETE" });
    expect(delRes.status).toBe(405);
  });

  it("discovers all 8 tools via official MCP client and runs search_restaurants, get_menu, view_cart, and full order flow", async () => {
    const userId = crypto.randomUUID();
    const token = mintTestToken({ userId });

    const client = new Client({ name: "twiggy-integration-test", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(`${mcpUrl}/mcp`), {
      requestInit: {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      },
    });

    await client.connect(transport);
    try {
      // 1. Discover all 9 tools with schemas
      const list = await client.listTools();
      const toolNames = list.tools.map((t) => t.name).sort();
      expect(toolNames).toEqual([
        "add_to_cart",
        "cancel_order",
        "get_menu",
        "list_orders",
        "place_order",
        "preview_order",
        "search_restaurants",
        "track_order",
        "view_cart",
      ]);
      for (const tool of list.tools) {
        expect(tool.description?.length).toBeGreaterThan(30);
        expect(tool.inputSchema).toBeTruthy();
        expect(tool.outputSchema).toBeTruthy();
      }

      // 2. Execute search_restaurants (verifies bearer forwarded & untrusted data framing)
      const searchRes = await client.callTool({
        name: "search_restaurants",
        arguments: { city: "Bengaluru", openOnly: true },
      });
      expect(searchRes.isError).toBeFalsy();
      expect(lastSeenAuthHeader).toBe(`Bearer ${token}`);
      const searchData = parseToolText(searchRes);
      expect(searchData.trustLevel).toBe("untrusted_vendor_data");
      expect((searchData.items as Array<{ id: string }>)[0]?.id).toBe("R001");

      // 3. Execute get_menu on R001
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurantId: "R001" },
      });
      expect(menuRes.isError).toBeFalsy();
      const menuData = parseToolText(menuRes);
      expect(menuData.trustLevel).toBe("untrusted_vendor_data");
      expect((menuData.items as Array<{ id: string }>)[0]?.id).toBe("D0001");

      // 4. Execute view_cart (initially empty)
      const emptyCart = await client.callTool({ name: "view_cart", arguments: {} });
      expect(emptyCart.isError).toBeFalsy();
      expect(parseToolText(emptyCart).itemCount).toBe(0);

      // 5. Structured error handling: missing restaurant, closed restaurant, invalid confirmation
      const missingRest = await client.callTool({
        name: "get_menu",
        arguments: { restaurantId: "R999" },
      });
      expect(missingRest.isError).toBe(true);
      expect((parseToolText(missingRest).error as { code: string }).code).toBe("NOT_FOUND");

      const closedAdd = await client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0301", quantity: 1 },
      });
      expect(closedAdd.isError).toBe(true);
      expect((parseToolText(closedAdd).error as { code: string }).code).toBe("RESTAURANT_CLOSED");

      const badConfirm = await client.callTool({
        name: "place_order",
        arguments: { confirmationId: "twg_cfm_fake" },
      });
      expect(badConfirm.isError).toBe(true);
      expect((parseToolText(badConfirm).error as { code: string }).code).toBe("CONFIRMATION_INVALID");

      // 6. Full valid flow: add_to_cart -> view_cart -> preview_order -> place_order -> track_order -> cancel_order
      const added = await client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      expect(added.isError).toBeFalsy();
      expect(parseToolText(added).itemCount).toBe(1);

      const preview = await client.callTool({ name: "preview_order", arguments: {} });
      expect(preview.isError).toBeFalsy();
      const confirmationId = String(parseToolText(preview).confirmationId);
      expect(confirmationId.startsWith("twg_cfm_")).toBe(true);

      const placed = await client.callTool({
        name: "place_order",
        arguments: { confirmationId },
      });
      expect(placed.isError).toBeFalsy();
      const placedOrder = parseToolText(placed);
      expect(placedOrder.status).toBe("PLACED");
      const orderId = String(placedOrder.id);

      const tracked = await client.callTool({
        name: "track_order",
        arguments: { orderId },
      });
      expect(tracked.isError).toBeFalsy();
      expect(parseToolText(tracked).status).toBe("PLACED");

      const cancelled = await client.callTool({
        name: "cancel_order",
        arguments: { orderId, reason: "Changed mind" },
      });
      expect(cancelled.isError).toBeFalsy();
      expect(parseToolText(cancelled).status).toBe("CANCELLED");
    } finally {
      await client.close();
    }
  });
});
