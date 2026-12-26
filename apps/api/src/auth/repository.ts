import {
  type ClientType,
  type PrismaClient,
  type UserDiet as DbUserDiet,
} from "@twiggy/database";
import type { Address, Scope, UserDiet } from "@twiggy/shared";

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProfileRecord {
  id: string;
  userId: string;
  diet: UserDiet;
  allergens: string[];
  city: string;
  defaultAddress: Address;
  defaultBudgetMinor: number;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface UserWithProfile {
  user: UserRecord;
  profile: ProfileRecord;
}

export interface AccessTokenRecord {
  id: string;
  userId: string;
  tokenHash: string;
  tokenPrefix: string;
  scopes: string[];
  expiresAt: Date;
  revokedAt: Date | null;
}

export interface AccessTokenSummary {
  id: string;
  name: string;
  tokenPrefix: string;
  tokenHash: string;
  scopes: string[];
  lastUsedAt: Date | null;
  expiresAt: Date;
  revokedAt: Date | null;
  createdAt: Date;
}

export interface CreateUserWithProfileInput {
  email: string;
  passwordHash: string;
  fullName: string;
  diet: UserDiet;
  allergens: string[];
  city: string;
  defaultAddress: Address;
  defaultBudgetMinor: number;
  currency: string;
}

export interface UpdateProfileInput {
  userId: string;
  fullName?: string;
  diet?: UserDiet;
  allergens?: string[];
  city?: string;
  defaultAddress?: Address;
  defaultBudgetMinor?: number;
}

export interface AuditLogInput {
  correlationId: string;
  userId?: string | null;
  clientType: ClientType;
  action: string;
  resourceType?: string;
  resourceId?: string;
  outcome: "ALLOWED" | "BLOCKED" | "ERROR";
  errorCode?: string;
  metadata?: Record<string, unknown>;
}

export interface AuthRepository {
  findUserByEmail(email: string): Promise<UserWithProfile | null>;
  findUserById(userId: string): Promise<UserWithProfile | null>;
  createUserWithProfile(input: CreateUserWithProfileInput): Promise<UserWithProfile>;
  updateProfile(input: UpdateProfileInput): Promise<UserWithProfile>;
  storeAccessToken(input: {
    userId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    scopes: readonly Scope[];
    expiresAt: Date;
  }): Promise<AccessTokenRecord>;
  findAccessTokenByHash(tokenHash: string): Promise<AccessTokenRecord | null>;
  listAccessTokensByUser?(userId: string): Promise<AccessTokenSummary[]>;
  revokeAccessTokenById?(tokenId: string, userId: string): Promise<boolean>;
  revokeAccessTokenByHash(tokenHash: string, userId: string): Promise<boolean>;
  revokeAllUserTokens(userId: string): Promise<number>;
  touchAccessToken(tokenId: string): Promise<void>;
  writeAuditLog(entry: AuditLogInput): Promise<void>;
}

function normalizeDbDietToApi(diet: DbUserDiet): UserDiet {
  if (diet === "egg") return "eggetarian";
  if (diet === "any") return "nonveg";
  return diet;
}

function mapPrismaUser(row: {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
  profile: {
    id: string;
    userId: string;
    diet: DbUserDiet;
    allergens: string[];
    city: string;
    defaultAddress: unknown;
    defaultBudgetMinor: number;
    currency: string;
    createdAt: Date;
    updatedAt: Date;
  } | null;
}): UserWithProfile | null {
  if (!row.profile) return null;
  return {
    user: {
      id: row.id,
      email: row.email,
      passwordHash: row.passwordHash,
      fullName: row.fullName,
      isActive: row.isActive,
      createdAt: row.createdAt,
      updatedAt: row.updatedAt,
    },
    profile: {
      id: row.profile.id,
      userId: row.profile.userId,
      diet: normalizeDbDietToApi(row.profile.diet),
      allergens: row.profile.allergens,
      city: row.profile.city,
      defaultAddress: row.profile.defaultAddress as Address,
      defaultBudgetMinor: row.profile.defaultBudgetMinor,
      currency: row.profile.currency,
      createdAt: row.profile.createdAt,
      updatedAt: row.profile.updatedAt,
    },
  };
}

export class PrismaAuthRepository implements AuthRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async findUserByEmail(email: string): Promise<UserWithProfile | null> {
    const row = await this.prisma.user.findUnique({
      where: { email },
      include: { profile: true },
    });
    return row ? mapPrismaUser(row) : null;
  }

  async findUserById(userId: string): Promise<UserWithProfile | null> {
    const row = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { profile: true },
    });
    return row ? mapPrismaUser(row) : null;
  }

  async createUserWithProfile(input: CreateUserWithProfileInput): Promise<UserWithProfile> {
    const row = await this.prisma.user.create({
      data: {
        email: input.email,
        passwordHash: input.passwordHash,
        fullName: input.fullName,
        isActive: true,
        profile: {
          create: {
            diet: input.diet,
            allergens: input.allergens,
            city: input.city,
            defaultAddress: input.defaultAddress,
            defaultBudgetMinor: input.defaultBudgetMinor,
            currency: input.currency,
          },
        },
      },
      include: { profile: true },
    });
    const mapped = mapPrismaUser(row);
    if (!mapped) throw new Error("Failed to create user profile.");
    return mapped;
  }

  async updateProfile(input: UpdateProfileInput): Promise<UserWithProfile> {
    const updated = await this.prisma.$transaction(async (tx) => {
      if (input.fullName !== undefined) {
        await tx.user.update({
          where: { id: input.userId },
          data: { fullName: input.fullName },
        });
      }

      await tx.userProfile.update({
        where: { userId: input.userId },
        data: {
          ...(input.diet !== undefined ? { diet: input.diet } : {}),
          ...(input.allergens !== undefined ? { allergens: input.allergens } : {}),
          ...(input.city !== undefined ? { city: input.city } : {}),
          ...(input.defaultAddress !== undefined ? { defaultAddress: input.defaultAddress } : {}),
          ...(input.defaultBudgetMinor !== undefined
            ? { defaultBudgetMinor: input.defaultBudgetMinor }
            : {}),
        },
      });

      // Invalidate any active order confirmations whenever profile preferences change
      await tx.orderConfirmation.updateMany({
        where: { userId: input.userId, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });

      return tx.user.findUniqueOrThrow({
        where: { id: input.userId },
        include: { profile: true },
      });
    });

    const mapped = mapPrismaUser(updated);
    if (!mapped) throw new Error("User profile missing after update.");
    return mapped;
  }

  async storeAccessToken(input: {
    userId: string;
    name: string;
    tokenPrefix: string;
    tokenHash: string;
    scopes: readonly Scope[];
    expiresAt: Date;
  }): Promise<AccessTokenRecord> {
    const row = await this.prisma.accessToken.create({
      data: {
        userId: input.userId,
        name: input.name,
        tokenPrefix: input.tokenPrefix,
        tokenHash: input.tokenHash,
        scopes: [...input.scopes],
        expiresAt: input.expiresAt,
      },
    });
    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      tokenPrefix: row.tokenPrefix,
      scopes: row.scopes,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
    };
  }

  async findAccessTokenByHash(tokenHash: string): Promise<AccessTokenRecord | null> {
    const row = await this.prisma.accessToken.findUnique({ where: { tokenHash } });
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      tokenPrefix: row.tokenPrefix,
      scopes: row.scopes,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
    };
  }

  async listAccessTokensByUser(userId: string): Promise<AccessTokenSummary[]> {
    const rows = await this.prisma.accessToken.findMany({
      where: { userId },
      orderBy: { createdAt: "desc" },
      take: 50,
    });
    return rows.map((row) => ({
      id: row.id,
      name: row.name,
      tokenPrefix: row.tokenPrefix,
      tokenHash: row.tokenHash,
      scopes: row.scopes,
      lastUsedAt: row.lastUsedAt,
      expiresAt: row.expiresAt,
      revokedAt: row.revokedAt,
      createdAt: row.createdAt,
    }));
  }

  async revokeAccessTokenById(tokenId: string, userId: string): Promise<boolean> {
    const res = await this.prisma.accessToken.updateMany({
      where: { id: tokenId, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count > 0;
  }

  async revokeAccessTokenByHash(tokenHash: string, userId: string): Promise<boolean> {
    const res = await this.prisma.accessToken.updateMany({
      where: { tokenHash, userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count > 0;
  }

  async revokeAllUserTokens(userId: string): Promise<number> {
    const res = await this.prisma.accessToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
    return res.count;
  }

  async touchAccessToken(tokenId: string): Promise<void> {
    await this.prisma.accessToken.update({
      where: { id: tokenId },
      data: { lastUsedAt: new Date() },
    });
  }

  async writeAuditLog(entry: AuditLogInput): Promise<void> {
    await this.prisma.auditLog.create({
      data: {
        correlationId: entry.correlationId,
        userId: entry.userId ?? null,
        clientType: entry.clientType,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId,
        outcome: entry.outcome,
        errorCode: entry.errorCode,
        metadata: (entry.metadata ?? undefined) as object | undefined,
      },
    });
  }
}
