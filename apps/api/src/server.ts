import { checkDatabaseConnection, disconnectDatabase, getPrismaClient } from "@twiggy/database";
import { loadApiEnv } from "./env.js";
import { createApp } from "./app.js";
import { PrismaAuthRepository } from "./auth/repository.js";
import { PrismaCatalogRepository } from "./commerce/catalog.repository.js";
import { PrismaOrderRepository } from "./commerce/order.repository.js";
import { OrderStatusSimulator } from "./commerce/order-simulator.js";
import { GenieAgent } from "./genie/genie-agent.js";
import { GeminiLlmProvider } from "./genie/gemini-provider.js";
import { McpStreamableToolGateway } from "./genie/mcp-gateway.js";
import { PrismaConversationStateManager } from "./genie/prisma-state-manager.js";

async function startServer(): Promise<void> {
  const env = loadApiEnv();

  // Startup DB connectivity check (retries accommodate Neon serverless cold starts)
  const dbCheck = await checkDatabaseConnection(undefined, {
    retries: 3,
    retryDelayMs: 1500,
  });
  if (!dbCheck.ok) {
    throw new Error(
      `Startup database connectivity check failed after ${dbCheck.attempts} attempt(s): ${dbCheck.error}`,
    );
  }
  if (env.DATABASE_URL.includes("-pooler.") && !env.DATABASE_URL.includes("sslmode=")) {
    console.warn(
      JSON.stringify({
        event: "neon_ssl_warning",
        message: "Neon pooled DATABASE_URL should include ?sslmode=require&pgbouncer=true",
      }),
    );
  }

  const prisma = getPrismaClient();
  const authRepo = new PrismaAuthRepository(prisma);
  const catalogRepo = new PrismaCatalogRepository(prisma);
  const orderRepo = new PrismaOrderRepository(prisma);
  const simulator = new OrderStatusSimulator({
    orderRepo,
    intervalMs: env.ORDER_PROGRESSION_INTERVAL_MS,
  });

  if (env.ENABLE_DEMO_ORDER_PROGRESSION) {
    simulator.start();
    console.log(
      JSON.stringify({
        event: "order_simulator_started",
        intervalMs: env.ORDER_PROGRESSION_INTERVAL_MS,
      }),
    );
  }

  let genieConfig: { agent: GenieAgent; stateManager: PrismaConversationStateManager } | undefined;
  if (env.GEMINI_API_KEY && env.GEMINI_API_KEY.trim().length > 0) {
    const stateManager = new PrismaConversationStateManager(prisma);
    const mcpEndpoint = `${env.MCP_BASE_URL.replace(/\/+$/, "")}/mcp`;
    const agent = new GenieAgent({
      llm: new GeminiLlmProvider({
        apiKey: env.GEMINI_API_KEY,
        model: env.GEMINI_MODEL,
      }),
      stateManager,
      createToolGateway: (bearerToken, correlationId) =>
        new McpStreamableToolGateway({
          mcpUrl: mcpEndpoint,
          bearerToken,
          correlationId,
        }),
    });
    genieConfig = { agent, stateManager };
  }

  const app = createApp({
    allowedOrigins: env.CORS_ALLOWED_ORIGINS,
    healthChecker: {
      checkDatabase: () => checkDatabaseConnection(),
    },
    auth: {
      authRepo,
      jwtSecret: env.JWT_ACCESS_SECRET,
      accessTokenTtlSeconds: env.JWT_ACCESS_TTL_SECONDS,
      authRateLimitPerMin: env.AUTH_RATE_LIMIT_PER_MIN,
      evalTokenEnabled: env.EVAL_TOKEN_ENABLED,
      evalTokenSecret: env.EVAL_TOKEN_SECRET,
      evalTokenTtlSeconds: env.EVAL_TOKEN_TTL_SECONDS,
      evalTokenRateLimitPerMin: env.EVAL_TOKEN_RATE_LIMIT_PER_MIN,
    },
    catalogRepo,
    orders: {
      orderRepo,
      previewTtlSeconds: env.ORDER_PREVIEW_TTL_SECONDS,
      highValueThresholdMinor: env.HIGH_VALUE_ORDER_THRESHOLD_MINOR,
      simulator,
      enableDemoOrderProgression: env.ENABLE_DEMO_ORDER_PROGRESSION,
    },
    genie: genieConfig,
    voice: {
      apiKey: env.SARVAM_API_KEY,
      sttModel: env.SARVAM_STT_MODEL,
      sttMode: env.SARVAM_STT_MODE,
      ttsModel: env.SARVAM_TTS_MODEL,
      ttsSpeaker: env.SARVAM_TTS_SPEAKER,
      ttsLanguage: env.SARVAM_TTS_LANGUAGE,
    },
  });

  const server = app.listen(env.API_PORT, () => {
    console.log(
      JSON.stringify({
        event: "server_started",
        service: "twiggy-api",
        port: env.API_PORT,
        env: env.NODE_ENV,
        timestamp: new Date().toISOString(),
      }),
    );
  });

  const shutdown = async (signal: string) => {
    console.log(JSON.stringify({ event: "server_stopping", signal }));
    simulator.stop();
    server.close(async () => {
      await disconnectDatabase();
      process.exit(0);
    });
  };

  process.on("SIGINT", () => void shutdown("SIGINT"));
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
}

startServer().catch((err) => {
  console.error("Failed to start Twiggy API:", err instanceof Error ? err.message : err);
  process.exit(1);
});
