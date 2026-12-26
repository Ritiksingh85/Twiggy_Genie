import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import {
  AppError,
  DEFAULT_CURRENCY,
  DEFAULT_USER_SCOPES,
  ERROR_CODES,
  LoginSchema,
  SignupSchema,
  normalizeAddressInput,
  normalizeAllergens,
  resolveBudgetMinor,
} from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { hashPassword, verifyPassword } from "../auth/password.js";
import { signBearerToken } from "../auth/tokens.js";
import { createRateLimiter, createRequireAuth } from "../middleware/auth.js";
import { serializeProfileResponse } from "./serializers.js";

export interface AuthRouterDeps {
  authRepo: AuthRepository;
  jwtSecret: string;
  accessTokenTtlSeconds: number;
  rateLimitPerMin: number;
  now?: () => number;
}

const CreateAccessTokenSchema = z
  .object({
    name: z.string().trim().min(1, "Token name is required.").max(60),
    ttlHours: z.number().int().min(1).max(24 * 90).default(24),
  })
  .strict();

const TokenIdParamSchema = z.string().uuid();

export function createAuthRouter(deps: AuthRouterDeps): Router {
  const router = Router();
  const authLimiter = createRateLimiter({
    maxRequests: deps.rateLimitPerMin,
    windowMs: 60_000,
    keyPrefix: "auth",
  });
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  // POST /api/auth/signup
  router.post(
    "/signup",
    authLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = SignupSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid signup payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const input = parsed.data;
        const existing = await deps.authRepo.findUserByEmail(input.email);
        if (existing) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            409,
            "An account with this email already exists.",
          );
        }

        const passwordHash = await hashPassword(input.password);
        const normalizedAllergens = normalizeAllergens(input.allergens);
        const address = normalizeAddressInput(input.address, input.city);
        const defaultBudgetMinor = resolveBudgetMinor(
          input.defaultBudget,
          input.defaultBudgetMinor,
          50_000, // INR 500 default
        );

        const account = await deps.authRepo.createUserWithProfile({
          email: input.email,
          passwordHash,
          fullName: input.name,
          diet: input.diet,
          allergens: normalizedAllergens,
          city: input.city,
          defaultAddress: address,
          defaultBudgetMinor,
          currency: DEFAULT_CURRENCY,
        });

        const nowMs = deps.now ? deps.now() : Date.now();
        const signed = signBearerToken({
          userId: account.user.id,
          scopes: DEFAULT_USER_SCOPES,
          typ: "access",
          ttlSeconds: deps.accessTokenTtlSeconds,
          secret: deps.jwtSecret,
          nowMs,
        });

        await deps.authRepo.storeAccessToken({
          userId: account.user.id,
          name: "web_signup",
          tokenPrefix: signed.tokenPrefix,
          tokenHash: signed.tokenHash,
          scopes: DEFAULT_USER_SCOPES,
          expiresAt: signed.expiresAt,
        });

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: account.user.id,
          clientType: "WEB",
          action: "AUTH_SIGNUP_SUCCESS",
          resourceType: "USER",
          resourceId: account.user.id,
          outcome: "ALLOWED",
        });

        res.status(201).json({
          token: signed.token,
          tokenType: "Bearer",
          expiresIn: signed.expiresIn,
          user: serializeProfileResponse(account),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/auth/login
  router.post(
    "/login",
    authLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = LoginSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid login payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const { email, password } = parsed.data;
        const account = await deps.authRepo.findUserByEmail(email);
        const valid = account ? await verifyPassword(password, account.user.passwordHash) : false;

        if (!account || !account.user.isActive || !valid) {
          await deps.authRepo.writeAuditLog({
            correlationId: String(res.locals.correlationId ?? ""),
            userId: account?.user.id ?? null,
            clientType: "WEB",
            action: "AUTH_LOGIN_FAILED",
            resourceType: "USER",
            resourceId: account?.user.id,
            outcome: "BLOCKED",
            errorCode: ERROR_CODES.INVALID_TOKEN,
          });
          throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Invalid email or password.");
        }

        const nowMs = deps.now ? deps.now() : Date.now();
        const signed = signBearerToken({
          userId: account.user.id,
          scopes: DEFAULT_USER_SCOPES,
          typ: "access",
          ttlSeconds: deps.accessTokenTtlSeconds,
          secret: deps.jwtSecret,
          nowMs,
        });

        await deps.authRepo.storeAccessToken({
          userId: account.user.id,
          name: "web_login",
          tokenPrefix: signed.tokenPrefix,
          tokenHash: signed.tokenHash,
          scopes: DEFAULT_USER_SCOPES,
          expiresAt: signed.expiresAt,
        });

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: account.user.id,
          clientType: "WEB",
          action: "AUTH_LOGIN_SUCCESS",
          resourceType: "USER",
          resourceId: account.user.id,
          outcome: "ALLOWED",
        });

        res.status(200).json({
          token: signed.token,
          tokenType: "Bearer",
          expiresIn: signed.expiresIn,
          user: serializeProfileResponse(account),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/auth/logout — immediately revokes the presented bearer token
  router.post(
    "/logout",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const auth = req.auth!;
        await deps.authRepo.revokeAccessTokenByHash(auth.tokenHash, auth.userId);
        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: auth.userId,
          clientType: auth.tokenType === "eval" ? "MCP_EXTERNAL" : "WEB",
          action: "AUTH_LOGOUT",
          resourceType: "ACCESS_TOKEN",
          outcome: "ALLOWED",
        });
        res.status(204).send();
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/auth/tokens — list current user's bearer tokens (never returns hashes or raw secrets)
  router.get(
    "/tokens",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.authRepo.listAccessTokensByUser) {
          throw new AppError(
            ERROR_CODES.INTERNAL_ERROR,
            501,
            "Token listing is not supported by this repository.",
          );
        }
        const nowMs = deps.now ? deps.now() : Date.now();
        const rows = await deps.authRepo.listAccessTokensByUser(req.auth!.userId);
        const items = rows.map((row) => {
          const status = row.revokedAt
            ? "revoked"
            : row.expiresAt.getTime() <= nowMs
              ? "expired"
              : "active";
          return {
            id: row.id,
            name: row.name,
            tokenPrefix: row.tokenPrefix,
            scopes: row.scopes,
            status,
            isCurrent: row.tokenHash === req.auth!.tokenHash,
            lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
            expiresAt: row.expiresAt.toISOString(),
            revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
            createdAt: row.createdAt.toISOString(),
          };
        });
        res.status(200).json({ items });
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/auth/tokens — generate a revocable Personal Access Token for MCP / API clients
  router.post(
    "/tokens",
    requireAuth,
    authLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = CreateAccessTokenSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid token creation request.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const nowMs = deps.now ? deps.now() : Date.now();
        const ttlSeconds = parsed.data.ttlHours * 3600;
        const signed = signBearerToken({
          userId: req.auth!.userId,
          scopes: DEFAULT_USER_SCOPES,
          typ: "access",
          ttlSeconds,
          secret: deps.jwtSecret,
          nowMs,
        });

        const stored = await deps.authRepo.storeAccessToken({
          userId: req.auth!.userId,
          name: parsed.data.name,
          tokenPrefix: signed.tokenPrefix,
          tokenHash: signed.tokenHash,
          scopes: DEFAULT_USER_SCOPES,
          expiresAt: signed.expiresAt,
        });

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: req.auth!.userId,
          clientType: "WEB",
          action: "ACCESS_TOKEN_CREATED",
          resourceType: "ACCESS_TOKEN",
          resourceId: stored.id,
          outcome: "ALLOWED",
          metadata: { name: parsed.data.name, ttlHours: parsed.data.ttlHours },
        });

        res.status(201).json({
          id: stored.id,
          name: parsed.data.name,
          token: signed.token,
          tokenType: "Bearer",
          tokenPrefix: signed.tokenPrefix,
          scopes: DEFAULT_USER_SCOPES,
          expiresAt: signed.expiresAt.toISOString(),
          expiresIn: signed.expiresIn,
          createdAt: new Date(nowMs).toISOString(),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // DELETE /api/auth/tokens/:id — revoke a specific bearer token owned by the authenticated user
  router.delete(
    "/tokens/:id",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.authRepo.revokeAccessTokenById) {
          throw new AppError(
            ERROR_CODES.INTERNAL_ERROR,
            501,
            "Token revocation is not supported by this repository.",
          );
        }
        const parsedId = TokenIdParamSchema.safeParse(req.params.id);
        if (!parsedId.success) {
          throw new AppError(ERROR_CODES.VALIDATION_ERROR, 400, "Invalid token ID.");
        }

        const revoked = await deps.authRepo.revokeAccessTokenById(
          parsedId.data,
          req.auth!.userId,
        );
        if (!revoked) {
          throw new AppError(
            ERROR_CODES.NOT_FOUND,
            404,
            "Token not found or already revoked.",
          );
        }

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: req.auth!.userId,
          clientType: "WEB",
          action: "ACCESS_TOKEN_REVOKED",
          resourceType: "ACCESS_TOKEN",
          resourceId: parsedId.data,
          outcome: "ALLOWED",
        });

        res.status(204).send();
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
