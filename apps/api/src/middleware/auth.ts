import type { NextFunction, Request, RequestHandler, Response } from "express";
import { AppError, ERROR_CODES, type Scope } from "@twiggy/shared";
import type { AuthRepository, UserWithProfile } from "../auth/repository.js";
import {
  hashToken,
  verifyBearerToken,
  type BearerTokenType,
} from "../auth/tokens.js";

export interface AuthenticatedContext {
  userId: string;
  jti: string;
  scopes: string[];
  tokenType: BearerTokenType;
  tokenHash: string;
}

declare global {
  namespace Express {
    interface Request {
      auth?: AuthenticatedContext;
      account?: UserWithProfile;
    }
  }
}

export function extractBearerToken(req: Request): string {
  const header = req.header("authorization");
  if (!header) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Missing Authorization header.");
  }
  const [scheme, token, ...rest] = header.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer" || !token || rest.length > 0) {
    throw new AppError(
      ERROR_CODES.INVALID_TOKEN,
      401,
      "Authorization header must use Bearer <token> format.",
    );
  }
  return token;
}

export function createRequireAuth(deps: {
  jwtSecret: string;
  authRepo: AuthRepository;
  now?: () => number;
}): RequestHandler {
  return async (req: Request, _res: Response, next: NextFunction) => {
    try {
      const rawToken = extractBearerToken(req);
      const nowMs = deps.now ? deps.now() : Date.now();
      const claims = verifyBearerToken(rawToken, deps.jwtSecret, nowMs);
      const tokenHash = hashToken(rawToken);

      const [storedToken, account] = await Promise.all([
        deps.authRepo.findAccessTokenByHash(tokenHash),
        deps.authRepo.findUserById(claims.sub),
      ]);
      if (!storedToken) {
        throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Token is not recognized.");
      }
      if (storedToken.userId !== claims.sub) {
        throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Token ownership mismatch.");
      }
      if (storedToken.revokedAt !== null) {
        throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Token has been revoked.");
      }
      if (storedToken.expiresAt.getTime() <= nowMs) {
        throw new AppError(ERROR_CODES.TOKEN_EXPIRED, 401, "Token has expired.");
      }

      if (!account || !account.user.isActive) {
        throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Account not found or inactive.");
      }

      req.auth = {
        userId: claims.sub,
        jti: claims.jti,
        scopes: storedToken.scopes,
        tokenType: claims.typ,
        tokenHash,
      };
      req.account = account;

      // Best-effort last-used timestamp update
      void deps.authRepo.touchAccessToken(storedToken.id).catch(() => { });
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function createOptionalAuth(deps: {
  jwtSecret: string;
  authRepo: AuthRepository;
  now?: () => number;
}): RequestHandler {
  const strict = createRequireAuth(deps);
  return (req: Request, res: Response, next: NextFunction) => {
    const header = req.header("authorization");
    if (!header) {
      next();
      return;
    }
    void strict(req, res, next);
  };
}

export function requireScope(scope: Scope): RequestHandler {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.auth) {
      next(new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Authentication required."));
      return;
    }
    if (!req.auth.scopes.includes(scope)) {
      next(
        new AppError(
          ERROR_CODES.INSUFFICIENT_SCOPE,
          403,
          `Missing required scope: ${scope}`,
        ),
      );
      return;
    }
    next();
  };
}

/**
 * Simple in-memory fixed-window rate limiter keyed by client IP.
 * Suitable for single-instance hackathon deployments; swap for Redis in multi-node prod.
 */
export function createRateLimiter(options: {
  maxRequests: number;
  windowMs: number;
  keyPrefix: string;
}): RequestHandler {
  const buckets = new Map<string, { count: number; resetAt: number }>();

  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    const ip = req.ip || req.socket.remoteAddress || "unknown";
    const key = `${options.keyPrefix}:${ip}`;
    const existing = buckets.get(key);

    if (!existing || existing.resetAt <= now) {
      buckets.set(key, { count: 1, resetAt: now + options.windowMs });
      next();
      return;
    }

    if (existing.count >= options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader("Retry-After", String(retryAfterSec));
      next(
        new AppError(
          ERROR_CODES.RATE_LIMITED,
          429,
          "Too many requests. Please try again later.",
        ),
      );
      return;
    }

    existing.count += 1;
    next();
  };
}
