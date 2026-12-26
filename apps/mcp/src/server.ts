import { loadMcpEnv } from "./env.js";
import { createMcpApp } from "./app.js";

function startMcpServer(): void {
  const env = loadMcpEnv();

  const app = createMcpApp({
    apiBaseUrl: env.API_BASE_URL,
    mcpBaseUrl: env.MCP_BASE_URL,
    jwtSecret: env.JWT_ACCESS_SECRET,
    allowedOrigins: env.MCP_ALLOWED_ORIGINS,
    apiTimeoutMs: env.MCP_API_TIMEOUT_MS,
  });

  const server = app.listen(env.MCP_PORT, () => {
    console.log(
      JSON.stringify({
        event: "mcp_server_started",
        service: "twiggy-mcp",
        transport: "streamable-http",
        port: env.MCP_PORT,
        endpoint: `${env.MCP_BASE_URL.replace(/\/+$/, "")}/mcp`,
        timestamp: new Date().toISOString(),
      }),
    );
  });

  const shutdown = (signal: string) => {
    console.log(JSON.stringify({ event: "mcp_server_stopping", signal }));
    server.close(() => process.exit(0));
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

startMcpServer();
