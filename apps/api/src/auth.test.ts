import crypto from "node:crypto";
import { describe, it, expect, beforeEach } from "vitest";
import request from "supertest";
import type { Scope } from "@twiggy/shared";
import { createApp } from "./app.js";
import type {
  AccessTokenRecord,
  AuditLogInput,
  AuthRepository,
  CreateUserWithProfileInput,
  UpdateProfileInput,
  UserWithProfile,
} from "./auth/repository.js";
import { verifyBearerToken } from "./auth/tokens.js";

/**
 * In-memory implementation of AuthRepository strictly for unit/HTTP route testing.
 * Mirrors PrismaAuthRepository isolation, unique email, token revocation, and audit log behavior.
 */
class InMemoryAuthRepository implements AuthRepository {
  usersById = new Map<string, UserWithProfile>();
  usersByEmail = new Map<string, string>();
  tokensByHash = new Map<string, AccessTokenRecord>();
  auditLogs: AuditLogInput[] = [];
  invalidatedConfirmationsForUsers: string[] = [];

  async findUserByEmail(email: string): Promise<UserWithProfile | null> {
    const id = this.usersByEmail.get(email);
    return id ? (this.usersById.get(id) ?? null) : null;
  }

  async findUserById(userId: string): Promise<UserWithProfile | null> {
    return this.usersById.get(userId) ?? null;
  }

  async createUserWithProfile(input: CreateUserWithProfileInput): Promise<UserWithProfile> {
    const now = new Date();
    const userId = crypto.randomUUID();
    const profileId = crypto.randomUUID();
    const record: UserWithProfile = {
      user: {
        id: userId,
        email: input.email,
        passwordHash: input.passwordHash,
        fullName: input.fullName,
        isActive: true,
        createdAt: now,
        updatedAt: now,
      },
      profile: {
        id: profileId,
        userId,
        diet: input.diet,
        allergens: [...input.allergens],
        city: input.city,
        defaultAddress: { ...input.defaultAddress },
        defaultBudgetMinor: input.defaultBudgetMinor,
        currency: input.currency,
        createdAt: now,
        updatedAt: now,
      },
    };
    this.usersById.set(userId, record);
    this.usersByEmail.set(input.email, userId);
    return record;
  }

  async updateProfile(input: UpdateProfileInput): Promise<UserWithProfile> {
    const existing = this.usersById.get(input.userId);
    if (!existing) throw new Error("User not found");
    const now = new Date();
    if (input.fullName !== undefined) existing.user.fullName = input.fullName;
    if (input.diet !== undefined) existing.profile.diet = input.diet;
    if (input.allergens !== undefined) existing.profile.allergens = [...input.allergens];
    if (input.city !== undefined) existing.profile.city = input.city;
    if (input.defaultAddress !== undefined) {
      existing.profile.defaultAddress = { ...input.defaultAddress };
    }
    if (input.defaultBudgetMinor !== undefined) {
      existing.profile.defaultBudgetMinor = input.defaultBudgetMinor;
    }
    existing.user.updatedAt = now;
    existing.profile.updatedAt = now;
    this.invalidatedConfirmationsForUsers.push(input.userId);
    return existing;
  }

  async storeAccessToken(input: {
    userId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    scopes: readonly Scope[];
    expiresAt: Date;
  }): Promise<AccessTokenRecord> {
    const record: AccessTokenRecord = {
      id: crypto.randomUUID(),
      userId: input.userId,
      tokenHash: input.tokenHash,
      tokenPrefix: input.tokenPrefix,
      scopes: [...input.scopes],
      expiresAt: input.expiresAt,
      revokedAt: null,
    };
    this.tokensByHash.set(input.tokenHash, record);
    return record;
  }

  async findAccessTokenByHash(tokenHash: string): Promise<AccessTokenRecord | null> {
    return this.tokensByHash.get(tokenHash) ?? null;
  }

  async revokeAccessTokenByHash(tokenHash: string, userId: string): Promise<boolean> {
    const token = this.tokensByHash.get(tokenHash);
    if (!token || token.userId !== userId || token.revokedAt !== null) return false;
    token.revokedAt = new Date();
    return true;
  }

  async revokeAllUserTokens(userId: string): Promise<number> {
    let count = 0;
    for (const token of this.tokensByHash.values()) {
      if (token.userId === userId && token.revokedAt === null) {
        token.revokedAt = new Date();
        count++;
      }
    }
    return count;
  }

  async touchAccessToken(_tokenId: string): Promise<void> {}

  async writeAuditLog(entry: AuditLogInput): Promise<void> {
    this.auditLogs.push(entry);
  }
}

const TEST_SECRET = "unit-test-jwt-secret-key-at-least-32-chars!";

function buildTestApp(opts?: {
  repo?: InMemoryAuthRepository;
  now?: () => number;
  accessTokenTtlSeconds?: number;
  evalTokenEnabled?: boolean;
  evalTokenSecret?: string;
  rateLimitPerMin?: number;
}) {
  const repo = opts?.repo ?? new InMemoryAuthRepository();
  const app = createApp({
    allowedOrigins: ["http://localhost:3000"],
    healthChecker: {
      checkDatabase: async () => ({ ok: true, latencyMs: 1 }),
    },
    auth: {
      authRepo: repo,
      jwtSecret: TEST_SECRET,
      accessTokenTtlSeconds: opts?.accessTokenTtlSeconds ?? 900,
      authRateLimitPerMin: opts?.rateLimitPerMin ?? 100,
      evalTokenEnabled: opts?.evalTokenEnabled ?? true,
      evalTokenSecret: opts?.evalTokenSecret,
      evalTokenTtlSeconds: 1800,
      evalTokenRateLimitPerMin: opts?.rateLimitPerMin ?? 100,
      now: opts?.now,
    },
  });
  return { app, repo };
}

describe("Phase 3: Auth, Profile & Eval Token APIs", () => {
  let currentTimeMs: number;
  const now = () => currentTimeMs;

  beforeEach(() => {
    currentTimeMs = Date.UTC(2026, 11, 24, 18, 0, 0);
  });

  it("signs up a user with hashed password, normalizes allergens & diet, and never leaks secrets", async () => {
    const { app, repo } = buildTestApp({ now });

    const res = await request(app).post("/api/auth/signup").send({
      name: "Priya Sharma",
      email: "Priya@Example.COM",
      password: "SuperSecretPassword123!",
      city: "Bengaluru",
      address: "Indiranagar 100 Feet Road",
      diet: "eggetarian",
      allergens: ["Peanuts", "tree nuts"],
      defaultBudget: 500,
    });

    expect(res.status).toBe(201);
    expect(res.body.token).toBeTruthy();
    expect(res.body.tokenType).toBe("Bearer");
    expect(res.body.user.email).toBe("priya@example.com");
    expect(res.body.user.diet).toBe("eggetarian");
    expect(res.body.user.allergens).toEqual(["peanut", "tree_nut"]);
    expect(res.body.user.defaultBudget).toBe(500);
    expect(res.body.user.defaultBudgetMinor).toBe(50_000);
    expect(res.body.user.passwordHash).toBeUndefined();
    expect(res.body.user.password).toBeUndefined();

    // Password stored hashed with scrypt + salt, never plaintext
    const stored = await repo.findUserByEmail("priya@example.com");
    expect(stored?.user.passwordHash.startsWith("scrypt$")).toBe(true);
    expect(stored?.user.passwordHash).not.toContain("SuperSecretPassword123!");

    // Audit logs never contain raw password or token
    const serializedAudit = JSON.stringify(repo.auditLogs);
    expect(serializedAudit).not.toContain("SuperSecretPassword123!");
    expect(serializedAudit).not.toContain(res.body.token);

    // Duplicate email rejected
    const dup = await request(app).post("/api/auth/signup").send({
      name: "Priya Clone",
      email: "priya@example.com",
      password: "AnotherStrongPassword1!",
      city: "Bengaluru",
      diet: "veg",
    });
    expect(dup.status).toBe(409);
  });

  it("logs in with valid credentials and rejects invalid password or unknown email", async () => {
    const { app, repo } = buildTestApp({ now });

    await request(app).post("/api/auth/signup").send({
      name: "Arjun",
      email: "arjun@example.com",
      password: "ValidPassword#99",
      city: "Mumbai",
      diet: "jain",
      allergens: ["gluten"],
    });

    const ok = await request(app).post("/api/auth/login").send({
      email: "arjun@example.com",
      password: "ValidPassword#99",
    });
    expect(ok.status).toBe(200);
    expect(ok.body.token).toBeTruthy();
    expect(ok.body.user.diet).toBe("jain");

    const badPass = await request(app).post("/api/auth/login").send({
      email: "arjun@example.com",
      password: "WrongPassword!",
    });
    expect(badPass.status).toBe(401);
    expect(badPass.body.error.code).toBe("INVALID_TOKEN");

    const unknownEmail = await request(app).post("/api/auth/login").send({
      email: "nobody@example.com",
      password: "ValidPassword#99",
    });
    expect(unknownEmail.status).toBe(401);
    expect(unknownEmail.body.error.message).toBe(badPass.body.error.message);

    expect(repo.auditLogs.filter((l) => l.action === "AUTH_LOGIN_FAILED")).toHaveLength(2);
  });

  it("updates authenticated user profile, invalidates confirmations, and rejects spoofed fields", async () => {
    const { app, repo } = buildTestApp({ now });

    const signup = await request(app).post("/api/auth/signup").send({
      name: "Meera",
      email: "meera@example.com",
      password: "StrongPassword!42",
      city: "Pune",
      diet: "veg",
      allergens: ["dairy"],
      defaultBudget: 350,
    });
    const token = signup.body.token as string;
    const userId = signup.body.user.id as string;

    const updated = await request(app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({
        name: "Meera Nair",
        city: "Hyderabad",
        address: "Banjara Hills Road No 12",
        diet: "jain",
        allergens: ["peanuts", "dairy"],
        defaultBudget: 650,
      });

    expect(updated.status).toBe(200);
    expect(updated.body.name).toBe("Meera Nair");
    expect(updated.body.city).toBe("Hyderabad");
    expect(updated.body.address).toEqual({
      line1: "Banjara Hills Road No 12",
      city: "Hyderabad",
    });
    expect(updated.body.diet).toBe("jain");
    expect(updated.body.allergens).toEqual(["dairy", "peanut"]);
    expect(updated.body.defaultBudget).toBe(650);
    expect(updated.body.defaultBudgetMinor).toBe(65_000);
    expect(repo.invalidatedConfirmationsForUsers).toContain(userId);

    // Rejects userId / role / passwordHash spoofing via strict Zod schema
    const spoof = await request(app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ userId: crypto.randomUUID(), diet: "nonveg" });
    expect(spoof.status).toBe(400);
    expect(spoof.body.error.code).toBe("VALIDATION_ERROR");

    const spoofEmail = await request(app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${token}`)
      .send({ email: "admin@twiggy.local" });
    expect(spoofEmail.status).toBe(400);
  });

  it("enforces strict user profile isolation across concurrent users", async () => {
    const { app } = buildTestApp({ now });

    const userA = await request(app).post("/api/auth/signup").send({
      name: "Alice",
      email: "alice@example.com",
      password: "AlicePassword123!",
      city: "Bengaluru",
      diet: "veg",
      allergens: ["peanut"],
      defaultBudget: 300,
    });
    const userB = await request(app).post("/api/auth/signup").send({
      name: "Bob",
      email: "bob@example.com",
      password: "BobPassword123!",
      city: "Delhi",
      diet: "nonveg",
      allergens: ["shellfish"],
      defaultBudget: 900,
    });

    // Alice tries to query Bob's profile via query string — ignored, always returns Alice
    const getA = await request(app)
      .get(`/api/profile?userId=${userB.body.user.id}`)
      .set("Authorization", `Bearer ${userA.body.token}`);
    expect(getA.status).toBe(200);
    expect(getA.body.id).toBe(userA.body.user.id);
    expect(getA.body.email).toBe("alice@example.com");

    // Alice updates her own profile — Bob remains completely untouched
    await request(app)
      .put("/api/profile")
      .set("Authorization", `Bearer ${userA.body.token}`)
      .send({ diet: "jain", defaultBudget: 450 });

    const getB = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${userB.body.token}`);
    expect(getB.status).toBe(200);
    expect(getB.body.id).toBe(userB.body.user.id);
    expect(getB.body.diet).toBe("nonveg");
    expect(getB.body.allergens).toEqual(["shellfish"]);
    expect(getB.body.defaultBudget).toBe(900);
  });

  it("rejects expired, tampered, missing, and revoked bearer tokens", async () => {
    const { app } = buildTestApp({ now, accessTokenTtlSeconds: 120 });

    const missing = await request(app).get("/api/profile");
    expect(missing.status).toBe(401);
    expect(missing.body.error.code).toBe("UNAUTHORIZED");

    const signup = await request(app).post("/api/auth/signup").send({
      name: "Kiran",
      email: "kiran@example.com",
      password: "KiranPassword123!",
      city: "Chennai",
      diet: "veg",
    });
    const token = signup.body.token as string;

    // Tampered token signature rejected
    const tampered = `${token.slice(0, -2)}xx`;
    const tamperedRes = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${tampered}`);
    expect(tamperedRes.status).toBe(401);
    expect(tamperedRes.body.error.code).toBe("INVALID_TOKEN");

    // Valid token works before expiry
    const okRes = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${token}`);
    expect(okRes.status).toBe(200);

    // Revoking token via logout immediately invalidates it
    const logoutRes = await request(app)
      .post("/api/auth/logout")
      .set("Authorization", `Bearer ${token}`);
    expect(logoutRes.status).toBe(204);

    const revokedRes = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${token}`);
    expect(revokedRes.status).toBe(401);
    expect(revokedRes.body.error.code).toBe("INVALID_TOKEN");

    // Login again, then advance clock past TTL -> TOKEN_EXPIRED
    const login = await request(app).post("/api/auth/login").send({
      email: "kiran@example.com",
      password: "KiranPassword123!",
    });
    currentTimeMs += 121_000;
    const expiredRes = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${login.body.token}`);
    expect(expiredRes.status).toBe(401);
    expect(expiredRes.body.error.code).toBe("TOKEN_EXPIRED");
  });

  it("issues fresh isolated eval users via POST /api/eval/token usable for API & MCP", async () => {
    const { app } = buildTestApp({ now });

    const eval1 = await request(app).post("/api/eval/token").send({
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(eval1.status).toBe(201);
    expect(Object.keys(eval1.body)).toEqual(["token"]);

    const eval2 = await request(app).post("/api/eval/token").send({
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(eval2.status).toBe(201);
    expect(eval2.body.token).not.toBe(eval1.body.token);

    // Claims include MCP audience & full canonical scopes
    const claims1 = verifyBearerToken(eval1.body.token, TEST_SECRET, currentTimeMs);
    const claims2 = verifyBearerToken(eval2.body.token, TEST_SECRET, currentTimeMs);
    expect(claims1.sub).not.toBe(claims2.sub);
    expect(claims1.aud).toBe("twiggy-mcp");
    expect(claims1.typ).toBe("eval");
    expect(claims1.scope).toContain("catalog:read");
    expect(claims1.scope).toContain("orders:write");

    // Token works directly against GET /api/profile with normalized allergen & budget
    const profileRes = await request(app)
      .get("/api/profile")
      .set("Authorization", `Bearer ${eval1.body.token}`);
    expect(profileRes.status).toBe(200);
    expect(profileRes.body.diet).toBe("veg");
    expect(profileRes.body.allergens).toEqual(["peanut"]);
    expect(profileRes.body.city).toBe("Bengaluru");
    expect(profileRes.body.defaultBudget).toBe(500);
    expect(profileRes.body.defaultBudgetMinor).toBe(50_000);
  });

  it("protects POST /api/eval/token when disabled or when EVAL_TOKEN_SECRET is configured", async () => {
    const disabled = buildTestApp({ evalTokenEnabled: false });
    const resDisabled = await request(disabled.app).post("/api/eval/token").send({
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(resDisabled.status).toBe(403);
    expect(resDisabled.body.error.code).toBe("FORBIDDEN");

    const protectedApp = buildTestApp({
      evalTokenEnabled: true,
      evalTokenSecret: "competition-shared-secret-value",
    });
    const noSecret = await request(protectedApp.app).post("/api/eval/token").send({
      diet: "veg",
      allergens: ["peanuts"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(noSecret.status).toBe(401);

    const withSecret = await request(protectedApp.app)
      .post("/api/eval/token")
      .set("X-Eval-Secret", "competition-shared-secret-value")
      .send({
        diet: "veg",
        allergens: ["peanuts"],
        city: "Bengaluru",
        budget: 500,
      });
    expect(withSecret.status).toBe(201);
    expect(withSecret.body.token).toBeTruthy();
  });

  it("rate limits excessive auth requests with 429 RATE_LIMITED", async () => {
    const { app } = buildTestApp({ rateLimitPerMin: 5 });
    let lastStatus = 0;
    for (let i = 0; i < 6; i++) {
      const res = await request(app).post("/api/auth/login").send({
        email: "spam@example.com",
        password: "wrong",
      });
      lastStatus = res.status;
    }
    expect(lastStatus).toBe(429);
  });
});
