import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { AppError, CANONICAL_SCOPES, ERROR_CODES } from "@twiggy/shared";
import { authenticateMcpBearerHeader } from "./auth.js";
import { CommerceApiClient } from "./commerce-client.js";
import { createTwiggyMcpServer } from "./tools.js";

export interface CreateMcpAppOptions {
  apiBaseUrl: string;
  mcpBaseUrl: string;
  jwtSecret: string;
  allowedOrigins: string[];
  apiTimeoutMs?: number;
  now?: () => number;
}

export function createMcpApp(options: CreateMcpAppOptions): express.Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "256kb" }));

  // Correlation ID propagation (never logs tokens or sensitive profile data)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const inbound = req.header("x-correlation-id");
    const correlationId = inbound && inbound.length <= 128 ? inbound : crypto.randomUUID();
    res.locals.correlationId = correlationId;
    res.setHeader("X-Correlation-Id", correlationId);
    next();
  });

  // Strict Origin / CORS allowlist for Streamable HTTP clients (DNS rebinding defense)
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (options.allowedOrigins.includes(origin)) return callback(null, true);
        return callback(
          new AppError(ERROR_CODES.FORBIDDEN, 403, `Origin '${origin}' is not allowed.`),
        );
      },
      allowedHeaders: [
        "Authorization",
        "Content-Type",
        "Accept",
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "Last-Event-ID",
        "Idempotency-Key",
        "X-Correlation-Id",
      ],
      exposedHeaders: [
        "Mcp-Session-Id",
        "MCP-Protocol-Version",
        "X-Correlation-Id",
        "WWW-Authenticate",
      ],
      methods: ["GET", "POST", "DELETE", "OPTIONS"],
      credentials: false,
    }),
  );

  // Liveness endpoint
  app.get("/health/live", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      service: "twiggy-mcp",
      transport: "streamable-http",
      timestamp: new Date().toISOString(),
    });
  });

  // MCP Protected Resource Metadata (RFC 9728 / MCP Auth Spec)
  app.get("/.well-known/oauth-protected-resource", (_req: Request, res: Response) => {
    const normalizedMcpBase = options.mcpBaseUrl.replace(/\/+$/, "");
    const normalizedApiBase = options.apiBaseUrl.replace(/\/+$/, "");
    res.status(200).json({
      resource: `${normalizedMcpBase}/mcp`,
      authorization_servers: [normalizedApiBase],
      scopes_supported: [...CANONICAL_SCOPES],
      bearer_methods_supported: ["header"],
    });
  });

  // Remote Streamable HTTP MCP Endpoint (stateless JSON-response mode: zero cross-user session leakage)
  app.post("/mcp", async (req: Request, res: Response) => {
    const correlationId = String(res.locals.correlationId ?? crypto.randomUUID());
    const normalizedMcpBase = options.mcpBaseUrl.replace(/\/+$/, "");

    let auth;
    try {
      auth = authenticateMcpBearerHeader(
        req.header("authorization"),
        options.jwtSecret,
        options.now ? options.now() : Date.now(),
      );
    } catch (err) {
      const appErr =
        err instanceof AppError
          ? err
          : new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Authentication required.");
      res.setHeader(
        "WWW-Authenticate",
        `Bearer resource_metadata="${normalizedMcpBase}/.well-known/oauth-protected-resource"`,
      );
      res.status(appErr.statusCode).json({
        error: {
          code: appErr.code,
          message: appErr.message,
          correlationId,
        },
      });
      return;
    }

    const apiClient = new CommerceApiClient({
      apiBaseUrl: options.apiBaseUrl,
      bearerToken: auth.bearerToken,
      correlationId,
      timeoutMs: options.apiTimeoutMs,
    });

    const server = createTwiggyMcpServer({
      auth,
      apiClient,
      correlationId,
    });

    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch {
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: { code: -32603, message: "Internal MCP server error" },
          id: null,
        });
      }
    }
  });

  // Stateless mode: SSE GET and session DELETE return 405 cleanly per Streamable HTTP spec
  app.get("/mcp", (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method Not Allowed: this MCP server runs in stateless Streamable HTTP mode.",
      },
      id: null,
    });
  });

  app.delete("/mcp", (_req: Request, res: Response) => {
    res.setHeader("Allow", "POST");
    res.status(405).json({
      jsonrpc: "2.0",
      error: {
        code: -32000,
        message: "Method Not Allowed: no persistent sessions to terminate.",
      },
      id: null,
    });
  });

  // Global error handler (handles CORS 403 and invalid JSON without leaking stacks)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          correlationId: res.locals.correlationId,
        },
      });
      return;
    }
    res.status(500).json({
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "Internal server error.",
        correlationId: res.locals.correlationId,
      },
    });
  });

  return app;
}
