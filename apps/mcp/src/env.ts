import { z } from "zod";

export const McpEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  MCP_PORT: z.coerce.number().int().min(1).max(65535).default(4001),
  MCP_BASE_URL: z.string().url().default("http://localhost:4001"),
  API_BASE_URL: z.string().url().default("http://localhost:4000"),
  JWT_ACCESS_SECRET: z
    .string()
    .min(16, "JWT_ACCESS_SECRET must be at least 16 characters"),
  MCP_ALLOWED_ORIGINS: z
    .string()
    .default(
      "http://localhost:3000,http://localhost:4000,http://localhost:4001,http://localhost:6274,http://127.0.0.1:6274",
    )
    .transform((val) =>
      val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  MCP_API_TIMEOUT_MS: z.coerce.number().int().min(1000).max(30_000).default(10_000),
});

export type McpEnv = z.infer<typeof McpEnvSchema>;

export function loadMcpEnv(rawEnv: NodeJS.ProcessEnv = process.env): McpEnv {
  const result = McpEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "env"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid MCP server startup environment:\n${issues}`);
  }
  return result.data;
}
