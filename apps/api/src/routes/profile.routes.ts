import { Router, type Request, type Response, type NextFunction } from "express";
import {
  AppError,
  ERROR_CODES,
  ProfileUpdateSchema,
  normalizeAddressInput,
  normalizeAllergens,
} from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { createRequireAuth, requireScope } from "../middleware/auth.js";
import { serializeProfileResponse } from "./serializers.js";

export interface ProfileRouterDeps {
  authRepo: AuthRepository;
  jwtSecret: string;
  now?: () => number;
}

export function createProfileRouter(deps: ProfileRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  // GET /api/profile — always scoped to verified req.auth.userId
  router.get(
    "/",
    requireAuth,
    requireScope("profile:read"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const userId = req.auth!.userId;
        const account = await deps.authRepo.findUserById(userId);
        if (!account) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Profile not found.");
        }
        res.status(200).json(serializeProfileResponse(account));
      } catch (err) {
        next(err);
      }
    },
  );

  // PUT /api/profile — strict Zod schema rejects spoofed userId/email/passwordHash/isActive
  router.put(
    "/",
    requireAuth,
    requireScope("profile:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = ProfileUpdateSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid profile update payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const userId = req.auth!.userId;
        const existing = await deps.authRepo.findUserById(userId);
        if (!existing) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Profile not found.");
        }

        const data = parsed.data;
        const targetCity = data.city ?? existing.profile.city;
        const rawAddress = data.address ?? data.defaultAddress;
        const defaultAddress = rawAddress
          ? normalizeAddressInput(rawAddress, targetCity)
          : undefined;
        const defaultBudgetMinor =
          data.defaultBudgetMinor !== undefined
            ? data.defaultBudgetMinor
            : data.defaultBudget !== undefined
              ? Math.round(data.defaultBudget * 100)
              : undefined;

        const updated = await deps.authRepo.updateProfile({
          userId,
          ...(data.name !== undefined ? { fullName: data.name } : {}),
          ...(data.city !== undefined ? { city: data.city } : {}),
          ...(defaultAddress !== undefined ? { defaultAddress } : {}),
          ...(data.diet !== undefined ? { diet: data.diet } : {}),
          ...(data.allergens !== undefined
            ? { allergens: normalizeAllergens(data.allergens) }
            : {}),
          ...(defaultBudgetMinor !== undefined ? { defaultBudgetMinor } : {}),
        });

        await deps.authRepo.writeAuditLog({
          correlationId: String(res.locals.correlationId ?? ""),
          userId,
          clientType: req.auth!.tokenType === "eval" ? "MCP_EXTERNAL" : "WEB",
          action: "PROFILE_UPDATED",
          resourceType: "USER_PROFILE",
          resourceId: updated.profile.id,
          outcome: "ALLOWED",
          metadata: { changedFields: Object.keys(data) },
        });

        res.status(200).json(serializeProfileResponse(updated));
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
