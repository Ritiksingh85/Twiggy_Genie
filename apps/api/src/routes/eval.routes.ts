import crypto from "node:crypto";
import { Router, type Request, type Response, type NextFunction } from "express";
import {
  AppError,
  DEFAULT_CURRENCY,
  DEFAULT_USER_SCOPES,
  ERROR_CODES,
  EvalTokenRequestSchema,
  normalizeAddressInput,
  normalizeAllergens,
} from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { hashPassword } from "../auth/password.js";
import { constantTimeEqual, signBearerToken } from "../auth/tokens.js";
import { createRateLimiter } from "../middleware/auth.js";

export interface EvalRouterDeps {
  authRepo: AuthRepository;
  jwtSecret: string;
  enabled: boolean;
  sharedSecret?: string;
  tokenTtlSeconds: number;
  rateLimitPerMin: number;
  now?: () => number;
}

export function createEvalRouter(deps: EvalRouterDeps): Router {
  const router = Router();
  const evalLimiter = createRateLimiter({
    maxRequests: deps.rateLimitPerMin,
    windowMs: 60_000,
    keyPrefix: "eval-token",
  });

  /**
   * POST /api/eval/token
   * Creates a fresh, isolated evaluation user and returns a short-lived bearer token
   * usable for both REST API and MCP calls.
   *
   * Misuse protections (competition-friendly):
   * - Feature-flagged (EVAL_TOKEN_ENABLED; defaults true in dev/test, false in prod).
   * - Optional X-Eval-Secret check when EVAL_TOKEN_SECRET is configured.
   * - Dedicated IP rate limiter.
   * - Random unguessable password hash; isolated synthetic email; bounded TTL.
   */
  router.post(
    "/token",
    evalLimiter,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.enabled) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            403,
            "Evaluation token endpoint is disabled in this environment.",
          );
        }

        if (deps.sharedSecret && deps.sharedSecret.length > 0) {
          const provided = req.header("x-eval-secret") ?? "";
          if (!constantTimeEqual(provided, deps.sharedSecret)) {
            await deps.authRepo.writeAuditLog({
              correlationId: String(res.locals.correlationId ?? ""),
              userId: null,
              clientType: "MCP_EXTERNAL",
              action: "EVAL_TOKEN_DENIED",
              outcome: "BLOCKED",
              errorCode: ERROR_CODES.UNAUTHORIZED,
            });
            throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Invalid evaluation secret.");
          }
        }

        const parsed = EvalTokenRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid evaluation token request.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const input = parsed.data;
        const evalId = crypto.randomUUID();
        const email = `eval+${evalId}@twiggy.eval.local`;
        // Random 32-byte unguessable password hashed with scrypt (eval accounts cannot be password-guessed)
        const passwordHash = await hashPassword(crypto.randomBytes(32).toString("hex"));
        const address = normalizeAddressInput(input.address, input.city);

        const account = await deps.authRepo.createUserWithProfile({
          email,
          passwordHash,
          fullName: input.name ?? `Eval User ${evalId.slice(0, 8)}`,
          diet: input.diet,
          allergens: normalizeAllergens(input.allergens),
          city: input.city,
          defaultAddress: address,
          defaultBudgetMinor: Math.round(input.budget * 100),
          currency: DEFAULT_CURRENCY,
        });

        const nowMs = deps.now ? deps.now() : Date.now();
        const signed = signBearerToken({
          userId: account.user.id,
          scopes: DEFAULT_USER_SCOPES,
          typ: "eval",
          ttlSeconds: deps.tokenTtlSeconds,
          secret: deps.jwtSecret,
          nowMs,
        });

        await deps.authRepo.storeAccessToken({
          userId: account.user.id,
          name: `eval_${evalId.slice(0, 8)}`,
          tokenPrefix: signed.tokenPrefix,
          tokenHash: signed.tokenHash,
          scopes: DEFAULT_USER_SCOPES,
          expiresAt: signed.expiresAt,
        });

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId: account.user.id,
          clientType: "MCP_EXTERNAL",
          action: "EVAL_TOKEN_ISSUED",
          resourceType: "USER",
          resourceId: account.user.id,
          outcome: "ALLOWED",
          metadata: {
            diet: input.diet,
            city: input.city,
            allergenCount: input.allergens.length,
          },
        });

        res.status(201).json({
          token: signed.token,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
