import crypto from "node:crypto";
import { AppError, ERROR_CODES } from "@twiggy/shared";

export const TOKEN_ISSUER = "twiggy-genie";
export const TOKEN_AUDIENCE = "twiggy-mcp";

export interface McpAuthContext {
  userId: string;
  jti: string;
  scopes: string[];
  tokenType: string;
  /** Held strictly in memory per request to forward to Commerce API; NEVER log. */
  bearerToken: string;
}

function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signHmac(signingInput: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
}

export function authenticateMcpBearerHeader(
  authorizationHeader: string | undefined,
  jwtSecret: string,
  nowMs: number = Date.now(),
): McpAuthContext {
  if (!authorizationHeader) {
    throw new AppError(ERROR_CODES.UNAUTHORIZED, 401, "Missing Authorization header.");
  }

  const [scheme, rawToken, ...rest] = authorizationHeader.trim().split(/\s+/);
  if (!scheme || scheme.toLowerCase() !== "bearer" || !rawToken || rest.length > 0) {
    throw new AppError(
      ERROR_CODES.INVALID_TOKEN,
      401,
      "Authorization header must use Bearer <USER_TOKEN> format.",
    );
  }

  const segments = rawToken.split(".");
  if (segments.length !== 3) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Malformed bearer token.");
  }
  const [headerSeg, payloadSeg, sigSeg] = segments;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Malformed bearer token.");
  }

  const expectedSig = signHmac(`${headerSeg}.${payloadSeg}`, jwtSecret);
  if (!constantTimeEqual(sigSeg, expectedSig)) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Invalid bearer token signature.");
  }

  let header: { alg?: string };
  let claims: {
    sub?: unknown;
    jti?: unknown;
    iss?: unknown;
    aud?: unknown;
    exp?: unknown;
    scope?: unknown;
    typ?: unknown;
  };
  try {
    header = JSON.parse(Buffer.from(headerSeg, "base64url").toString("utf8")) as { alg?: string };
    claims = JSON.parse(Buffer.from(payloadSeg, "base64url").toString("utf8")) as typeof claims;
  } catch {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Unable to decode bearer token.");
  }

  if (header.alg !== "HS256") {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Unsupported token algorithm.");
  }
  if (
    typeof claims.sub !== "string" ||
    claims.sub.trim().length === 0 ||
    typeof claims.jti !== "string" ||
    claims.jti.trim().length === 0 ||
    typeof claims.exp !== "number" ||
    typeof claims.scope !== "string" ||
    claims.iss !== TOKEN_ISSUER ||
    claims.aud !== TOKEN_AUDIENCE
  ) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Invalid bearer token claims.");
  }

  if (claims.exp <= Math.floor(nowMs / 1000)) {
    throw new AppError(ERROR_CODES.TOKEN_EXPIRED, 401, "Bearer token has expired.");
  }

  return {
    userId: claims.sub,
    jti: claims.jti,
    scopes: claims.scope.split(/\s+/).filter(Boolean),
    tokenType: typeof claims.typ === "string" ? claims.typ : "access",
    bearerToken: rawToken,
  };
}
