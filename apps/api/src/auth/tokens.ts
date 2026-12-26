import crypto from "node:crypto";
import { AppError, ERROR_CODES, type Scope } from "@twiggy/shared";

export const TOKEN_ISSUER = "twiggy-genie";
export const TOKEN_AUDIENCE = "twiggy-mcp";

export type BearerTokenType = "access" | "eval";

export interface JwtClaims {
  sub: string;
  jti: string;
  iss: string;
  aud: string;
  iat: number;
  exp: number;
  scope: string;
  typ: BearerTokenType;
}

export interface SignedTokenResult {
  token: string;
  tokenHash: string;
  tokenPrefix: string;
  jti: string;
  expiresAt: Date;
  expiresIn: number;
}

function base64UrlEncode(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

function base64UrlDecode(input: string): string {
  return Buffer.from(input, "base64url").toString("utf8");
}

export function hashToken(rawToken: string): string {
  return crypto.createHash("sha256").update(rawToken).digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function signHmac(signingInput: string, secret: string): string {
  return crypto.createHmac("sha256", secret).update(signingInput).digest("base64url");
}

export function signBearerToken(params: {
  userId: string;
  scopes: readonly Scope[];
  typ: BearerTokenType;
  ttlSeconds: number;
  secret: string;
  nowMs?: number;
}): SignedTokenResult {
  const nowSec = Math.floor((params.nowMs ?? Date.now()) / 1000);
  const jti = crypto.randomUUID();
  const header = base64UrlEncode(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64UrlEncode(
    JSON.stringify({
      sub: params.userId,
      jti,
      iss: TOKEN_ISSUER,
      aud: TOKEN_AUDIENCE,
      iat: nowSec,
      exp: nowSec + params.ttlSeconds,
      scope: params.scopes.join(" "),
      typ: params.typ,
    } satisfies JwtClaims),
  );

  const signingInput = `${header}.${payload}`;
  const signature = signHmac(signingInput, params.secret);
  const token = `${signingInput}.${signature}`;

  return {
    token,
    tokenHash: hashToken(token),
    tokenPrefix: `twg_${params.typ}_${jti.slice(0, 8)}`,
    jti,
    expiresAt: new Date((nowSec + params.ttlSeconds) * 1000),
    expiresIn: params.ttlSeconds,
  };
}

export function verifyBearerToken(
  token: string,
  secret: string,
  nowMs: number = Date.now(),
): JwtClaims {
  const segments = token.split(".");
  if (segments.length !== 3) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Malformed bearer token.");
  }

  const [headerSeg, payloadSeg, sigSeg] = segments;
  if (!headerSeg || !payloadSeg || !sigSeg) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Malformed bearer token.");
  }

  const expectedSig = signHmac(`${headerSeg}.${payloadSeg}`, secret);
  if (!constantTimeEqual(sigSeg, expectedSig)) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Invalid token signature.");
  }

  let header: { alg?: string; typ?: string };
  let claims: JwtClaims;
  try {
    header = JSON.parse(base64UrlDecode(headerSeg)) as { alg?: string; typ?: string };
    claims = JSON.parse(base64UrlDecode(payloadSeg)) as JwtClaims;
  } catch {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Unable to decode bearer token.");
  }

  if (header.alg !== "HS256") {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Unsupported token algorithm.");
  }

  if (
    !claims ||
    typeof claims.sub !== "string" ||
    claims.sub.trim().length === 0 ||
    typeof claims.jti !== "string" ||
    claims.jti.trim().length === 0 ||
    typeof claims.iat !== "number" ||
    typeof claims.exp !== "number" ||
    typeof claims.scope !== "string" ||
    claims.iss !== TOKEN_ISSUER ||
    claims.aud !== TOKEN_AUDIENCE
  ) {
    throw new AppError(ERROR_CODES.INVALID_TOKEN, 401, "Invalid token claims.");
  }

  const nowSec = Math.floor(nowMs / 1000);
  if (claims.exp <= nowSec) {
    throw new AppError(ERROR_CODES.TOKEN_EXPIRED, 401, "Bearer token has expired.");
  }

  return claims;
}
