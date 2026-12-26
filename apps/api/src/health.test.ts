import { describe, it, expect } from "vitest";
import request from "supertest";
import { createApp } from "./app.js";
import { loadApiEnv } from "./env.js";

describe("apps/api startup validation & health endpoints", () => {
  it("validates required DATABASE_URL and JWT_ACCESS_SECRET at startup", () => {
    expect(() => loadApiEnv({})).toThrow(/DATABASE_URL/);
    expect(() =>
      loadApiEnv({
        DATABASE_URL: "mysql://user:pass@localhost/db",
        JWT_ACCESS_SECRET: "test-secret-key-with-plenty-of-length",
      }),
    ).toThrow(/PostgreSQL/);
    expect(() =>
      loadApiEnv({
        DATABASE_URL: "postgresql://twiggy:pass@localhost:5432/twiggy_genie",
      }),
    ).toThrow(/JWT_ACCESS_SECRET/);

    const env = loadApiEnv({
      DATABASE_URL:
        "postgresql://user:pass@ep-cool-forest-123456-pooler.ap-southeast-1.aws.neon.tech/neondb?sslmode=require&pgbouncer=true&connect_timeout=15",
      DIRECT_URL:
        "postgresql://user:pass@ep-cool-forest-123456.ap-southeast-1.aws.neon.tech/neondb?sslmode=require",
      JWT_ACCESS_SECRET: "test-secret-key-with-plenty-of-length",
      API_PORT: "4100",
      CORS_ALLOWED_ORIGINS: "http://localhost:3000,http://localhost:4001",
    });
    expect(env.DIRECT_URL).toContain("neon.tech");
    expect(env.API_PORT).toBe(4100);
    expect(env.CORS_ALLOWED_ORIGINS).toEqual([
      "http://localhost:3000",
      "http://localhost:4001",
    ]);
    expect(env.ORDER_PREVIEW_TTL_SECONDS).toBe(300);
    expect(env.ENABLE_DEMO_ORDER_PROGRESSION).toBe(false);
    expect(env.EVAL_TOKEN_ENABLED).toBe(true);

    expect(() =>
      loadApiEnv({
        DATABASE_URL: "postgresql://twiggy:pass@localhost:5432/twiggy_genie",
        DIRECT_URL: "http://invalid-direct-url",
        JWT_ACCESS_SECRET: "test-secret-key-with-plenty-of-length",
      }),
    ).toThrow(/DIRECT_URL/);
  });

  it("returns 200 on /health/live with X-Correlation-Id", async () => {
    const app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: {
        checkDatabase: async () => ({ ok: true, latencyMs: 1 }),
      },
    });

    const res = await request(app).get("/health/live");
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("ok");
    expect(res.body.service).toBe("twiggy-api");
    expect(res.headers["x-correlation-id"]).toBeTruthy();
  });

  it("returns 200 on /health/ready when DB is healthy and 503 when DB is down", async () => {
    const healthyApp = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: {
        checkDatabase: async () => ({ ok: true, latencyMs: 2 }),
      },
    });
    const okRes = await request(healthyApp).get("/health/ready");
    expect(okRes.status).toBe(200);
    expect(okRes.body.status).toBe("ready");
    expect(okRes.body.checks.database.ok).toBe(true);

    const downApp = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: {
        checkDatabase: async () => ({ ok: false, latencyMs: 5, error: "Connection refused" }),
      },
    });
    const failRes = await request(downApp).get("/health/ready");
    expect(failRes.status).toBe(503);
    expect(failRes.body.status).toBe("not_ready");
    expect(failRes.body.checks.database.ok).toBe(false);
  });

  it("rejects disallowed CORS origins and returns canonical 404", async () => {
    const app = createApp({
      allowedOrigins: ["http://localhost:3000"],
      healthChecker: {
        checkDatabase: async () => ({ ok: true, latencyMs: 1 }),
      },
    });

    const corsRes = await request(app)
      .get("/health/live")
      .set("Origin", "https://evil.example");
    expect(corsRes.status).toBe(403);
    expect(corsRes.body.error.code).toBe("FORBIDDEN");

    const notFound = await request(app).get("/api/v1/does-not-exist");
    expect(notFound.status).toBe(404);
    expect(notFound.body.error.code).toBe("NOT_FOUND");
  });
});
