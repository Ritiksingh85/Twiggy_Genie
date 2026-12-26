import crypto from "node:crypto";
import express, { type NextFunction, type Request, type Response } from "express";
import cors from "cors";
import helmet from "helmet";
import { AppError, ERROR_CODES } from "@twiggy/shared";
import type { AuthRepository } from "./auth/repository.js";
import type { CatalogRepository } from "./commerce/catalog.repository.js";
import type { OrderRepository } from "./commerce/order.repository.js";
import type { OrderStatusSimulator } from "./commerce/order-simulator.js";
import type { GenieAgent } from "./genie/genie-agent.js";
import type { ConversationStateManager } from "./genie/state-manager.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createProfileRouter } from "./routes/profile.routes.js";
import { createEvalRouter } from "./routes/eval.routes.js";
import { createCatalogRouter } from "./routes/catalog.routes.js";
import { createCartRouter } from "./routes/cart.routes.js";
import { createOrderRouter } from "./routes/order.routes.js";
import { createGenieRouter } from "./routes/genie.routes.js";
import { createVoiceRouter, type SarvamVoiceConfig } from "./routes/voice.routes.js";

export interface HealthChecker {
  checkDatabase: () => Promise<{ ok: boolean; latencyMs: number; error?: string }>;
}

export interface AuthConfig {
  authRepo: AuthRepository;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  authRateLimitPerMin: number;
  evalTokenEnabled: boolean;
  evalTokenSecret?: string;
  evalTokenTtlSeconds: number;
  evalTokenRateLimitPerMin: number;
  now?: () => number;
}

export interface OrderConfig {
  orderRepo: OrderRepository;
  previewTtlSeconds?: number;
  highValueThresholdMinor?: number;
  simulator?: OrderStatusSimulator;
  enableDemoOrderProgression?: boolean;
}

export interface GenieConfig {
  agent: GenieAgent;
  stateManager: ConversationStateManager;
}

export interface CreateAppOptions {
  allowedOrigins: string[];
  healthChecker: HealthChecker;
  auth?: AuthConfig;
  catalogRepo?: CatalogRepository;
  orders?: OrderConfig;
  genie?: GenieConfig;
  voice?: SarvamVoiceConfig;
}

export function createApp(options: CreateAppOptions): express.Express {
  const app = express();

  app.disable("x-powered-by");
  app.use(helmet());
  app.use(express.json({ limit: "256kb" }));

  // Correlation ID propagation
  app.use((req: Request, res: Response, next: NextFunction) => {
    const inbound = req.header("x-correlation-id");
    const correlationId = inbound && inbound.length <= 128 ? inbound : crypto.randomUUID();
    res.locals.correlationId = correlationId;
    res.setHeader("X-Correlation-Id", correlationId);
    next();
  });

  // Strict CORS allowlist
  app.use(
    cors({
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        if (options.allowedOrigins.includes(origin)) return callback(null, true);
        return callback(
          new AppError(ERROR_CODES.FORBIDDEN, 403, `Origin '${origin}' is not allowed`),
        );
      },
      credentials: true,
    }),
  );

  // Liveness probe — no external dependencies
  app.get("/health/live", (_req: Request, res: Response) => {
    res.status(200).json({
      status: "ok",
      service: "twiggy-api",
      timestamp: new Date().toISOString(),
    });
  });

  // Readiness probe — verifies PostgreSQL connectivity
  app.get("/health/ready", async (_req: Request, res: Response) => {
    const dbStatus = await options.healthChecker.checkDatabase();
    const statusCode = dbStatus.ok ? 200 : 503;
    res.status(statusCode).json({
      status: dbStatus.ok ? "ready" : "not_ready",
      service: "twiggy-api",
      timestamp: new Date().toISOString(),
      checks: {
        database: {
          ok: dbStatus.ok,
          latencyMs: dbStatus.latencyMs,
          ...(dbStatus.error ? { error: dbStatus.error } : {}),
        },
      },
    });
  });

  // Root info endpoint (Commerce routes added in next phase)
  app.get("/api/v1", (_req: Request, res: Response) => {
    res.status(200).json({
      service: "twiggy-commerce-api",
      version: "v1",
      status: "auth_and_profiles_ready",
    });
  });

  // Phase 3: Auth, Profile, and Evaluation Token routes
  if (options.auth) {
    app.use(
      "/api/auth",
      createAuthRouter({
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        accessTokenTtlSeconds: options.auth.accessTokenTtlSeconds,
        rateLimitPerMin: options.auth.authRateLimitPerMin,
        now: options.auth.now,
      }),
    );
    app.use(
      "/api/profile",
      createProfileRouter({
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        now: options.auth.now,
      }),
    );
    app.use(
      "/api/eval",
      createEvalRouter({
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        enabled: options.auth.evalTokenEnabled,
        sharedSecret: options.auth.evalTokenSecret,
        tokenTtlSeconds: options.auth.evalTokenTtlSeconds,
        rateLimitPerMin: options.auth.evalTokenRateLimitPerMin,
        now: options.auth.now,
      }),
    );
  }

  // Phase 4: Twiggy Commerce Catalog routes
  if (options.catalogRepo) {
    app.use(
      "/api",
      createCatalogRouter({
        catalogRepo: options.catalogRepo,
        authRepo: options.auth?.authRepo,
        jwtSecret: options.auth?.jwtSecret,
        now: options.auth?.now,
      }),
    );
  }

  // Phase 5: Cart & Order Lifecycle routes
  if (options.orders && options.auth) {
    app.use(
      "/api/cart",
      createCartRouter({
        orderRepo: options.orders.orderRepo,
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        now: options.auth.now,
      }),
    );
    app.use(
      "/api/orders",
      createOrderRouter({
        orderRepo: options.orders.orderRepo,
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        previewTtlSeconds: options.orders.previewTtlSeconds,
        highValueThresholdMinor: options.orders.highValueThresholdMinor,
        simulator: options.orders.simulator,
        enableDemoOrderProgression: options.orders.enableDemoOrderProgression,
        now: options.auth.now,
      }),
    );
  }

  // Phase 8: Genie AI Food Ordering Agent routes
  if (options.genie && options.auth) {
    app.use(
      "/api/genie",
      createGenieRouter({
        agent: options.genie.agent,
        stateManager: options.genie.stateManager,
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        now: options.auth.now,
      }),
    );
  }

  // Sarvam AI Voice routes (STT + TTS; gracefully returns 503 if SARVAM_API_KEY is unset)
  if (options.voice && options.auth) {
    app.use(
      "/api/voice",
      createVoiceRouter({
        voice: options.voice,
        authRepo: options.auth.authRepo,
        jwtSecret: options.auth.jwtSecret,
        now: options.auth.now,
      }),
    );
  }

  // 404 handler
  app.use((req: Request, res: Response) => {
    res.status(404).json({
      error: {
        code: ERROR_CODES.NOT_FOUND,
        message: `Route not found: ${req.method} ${req.path}`,
        correlationId: res.locals.correlationId,
      },
    });
  });

  // Global error handler (no stack traces leaked)
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof AppError) {
      res.status(err.statusCode).json({
        error: {
          code: err.code,
          message: err.message,
          ...(err.details !== undefined ? { details: err.details } : {}),
          correlationId: res.locals.correlationId,
        },
      });
      return;
    }

    const safeErr = err as { name?: unknown; code?: unknown; message?: unknown } | null;
    console.error(
      JSON.stringify({
        event: "unhandled_api_error",
        correlationId: res.locals.correlationId,
        errorName: typeof safeErr?.name === "string" ? safeErr.name : "UnknownError",
        errorCode: typeof safeErr?.code === "string" ? safeErr.code : undefined,
        message:
          typeof safeErr?.message === "string"
            ? safeErr.message.slice(0, 300)
            : "Unknown internal error",
      }),
    );

    res.status(500).json({
      error: {
        code: ERROR_CODES.INTERNAL_ERROR,
        message: "An unexpected internal error occurred.",
        correlationId: res.locals.correlationId,
      },
    });
  });

  return app;
}
