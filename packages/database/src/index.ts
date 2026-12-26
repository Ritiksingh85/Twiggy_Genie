import { PrismaClient } from "@prisma/client";

export * from "@prisma/client";
export * from "./dataset-loader.js";

const globalForPrisma = globalThis as unknown as {
  __twiggyPrisma?: PrismaClient;
};

export function getPrismaClient(): PrismaClient {
  if (!globalForPrisma.__twiggyPrisma) {
    globalForPrisma.__twiggyPrisma = new PrismaClient({
      log: process.env.NODE_ENV === "development" ? ["warn", "error"] : ["error"],
      transactionOptions: {
        maxWait: 10_000,
        timeout: 25_000,
      },
    });
  }
  return globalForPrisma.__twiggyPrisma;
}

export interface CheckDatabaseOptions {
  /** Number of extra retries after a failed attempt (useful for Neon serverless cold starts). */
  retries?: number;
  retryDelayMs?: number;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export async function checkDatabaseConnection(
  client: PrismaClient = getPrismaClient(),
  options: CheckDatabaseOptions = {},
): Promise<{ ok: boolean; latencyMs: number; attempts: number; error?: string }> {
  const maxAttempts = 1 + Math.max(0, options.retries ?? 0);
  const retryDelayMs = options.retryDelayMs ?? 1500;
  const start = Date.now();
  let lastError: string | undefined;

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      await client.$queryRaw`SELECT 1`;
      return { ok: true, latencyMs: Date.now() - start, attempts: attempt };
    } catch (err) {
      lastError = err instanceof Error ? err.message : "Unknown database error";
      if (attempt < maxAttempts) {
        await sleep(retryDelayMs);
      }
    }
  }

  return {
    ok: false,
    latencyMs: Date.now() - start,
    attempts: maxAttempts,
    error: lastError ?? "Unknown database error",
  };
}

export async function disconnectDatabase(
  client: PrismaClient = globalForPrisma.__twiggyPrisma ?? getPrismaClient(),
): Promise<void> {
  await client.$disconnect();
}
