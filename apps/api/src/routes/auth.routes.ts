import { Router, type Request, type Response, type NextFunction } from "express";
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

  return router;
}
