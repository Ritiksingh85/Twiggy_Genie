import { z } from "zod";

const PostgresUrlSchema = z
  .string()
  .min(1, "DATABASE_URL is required")
  .refine(
    (url) => url.startsWith("postgres://") || url.startsWith("postgresql://"),
    "Must be a valid PostgreSQL connection string",
  );

export const ApiEnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  API_PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: PostgresUrlSchema,
  /** Direct (unpooled) connection string required by Prisma migrations on Neon PostgreSQL. */
  DIRECT_URL: PostgresUrlSchema.optional(),
  CORS_ALLOWED_ORIGINS: z
    .string()
    .default("http://localhost:3000")
    .transform((val) =>
      val
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  JWT_ACCESS_SECRET: z
    .string()
    .min(16, "JWT_ACCESS_SECRET must be at least 16 characters"),
  JWT_ACCESS_TTL_SECONDS: z.coerce.number().int().min(60).max(86_400).default(900),
  EVAL_TOKEN_ENABLED: z.enum(["true", "false"]).optional(),
  EVAL_TOKEN_SECRET: z.string().optional(),
  EVAL_TOKEN_TTL_SECONDS: z.coerce.number().int().min(60).max(7_200).default(1_800),
  AUTH_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(5).max(1_000).default(30),
  EVAL_TOKEN_RATE_LIMIT_PER_MIN: z.coerce.number().int().min(5).max(1_000).default(60),
  DEFAULT_CURRENCY: z.string().length(3).default("INR"),
  ORDER_PREVIEW_TTL_SECONDS: z.coerce.number().int().min(30).max(3600).default(300),
  HIGH_VALUE_ORDER_THRESHOLD_MINOR: z.coerce.number().int().positive().default(200_000),
  ENABLE_DEMO_ORDER_PROGRESSION: z
    .enum(["true", "false"])
    .default("false")
    .transform((v) => v === "true"),
  /** Interval in ms per order status step when auto-progression is enabled (default: 2 minutes). */
  ORDER_PROGRESSION_INTERVAL_MS: z.coerce.number().int().min(1000).max(3_600_000).default(120_000),
  MCP_BASE_URL: z.string().url().default("http://localhost:4001"),
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-2.5-flash"),
  SARVAM_API_KEY: z.string().optional(),
  SARVAM_STT_MODEL: z.string().min(1).default("saaras:v4"),
  SARVAM_STT_MODE: z
    .enum(["transcribe", "translate", "verbatim", "translit", "codemix"])
    .default("translate"),
  SARVAM_TTS_MODEL: z.string().min(1).default("bulbul:v3"),
  SARVAM_TTS_SPEAKER: z.string().min(1).default("priya"),
  SARVAM_TTS_LANGUAGE: z
    .enum(["en-IN", "hi-IN", "bn-IN", "ta-IN", "te-IN", "gu-IN", "kn-IN", "ml-IN", "mr-IN", "pa-IN", "od-IN"])
    .default("en-IN"),
});

export type ApiEnv = Omit<z.infer<typeof ApiEnvSchema>, "EVAL_TOKEN_ENABLED"> & {
  EVAL_TOKEN_ENABLED: boolean;
};

export function loadApiEnv(rawEnv: NodeJS.ProcessEnv = process.env): ApiEnv {
  const result = ApiEnvSchema.safeParse(rawEnv);
  if (!result.success) {
    const issues = result.error.issues
      .map((i) => `  - ${i.path.join(".") || "env"}: ${i.message}`)
      .join("\n");
    throw new Error(`Invalid API startup environment configuration:\n${issues}`);
  }
  const evalEnabled =
    result.data.EVAL_TOKEN_ENABLED !== undefined
      ? result.data.EVAL_TOKEN_ENABLED === "true"
      : result.data.NODE_ENV !== "production";

  return {
    ...result.data,
    EVAL_TOKEN_ENABLED: evalEnabled,
  };
}
