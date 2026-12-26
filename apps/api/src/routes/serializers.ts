import type { UserWithProfile } from "../auth/repository.js";

/**
 * Projects a UserWithProfile into a safe public JSON payload.
 * Never exposes passwordHash, token hashes, or internal security metadata.
 */
export function serializeProfileResponse(account: UserWithProfile) {
  return {
    id: account.user.id,
    name: account.user.fullName,
    email: account.user.email,
    city: account.profile.city,
    address: account.profile.defaultAddress,
    diet: account.profile.diet,
    allergens: account.profile.allergens,
    defaultBudget: Number((account.profile.defaultBudgetMinor / 100).toFixed(2)),
    defaultBudgetMinor: account.profile.defaultBudgetMinor,
    currency: account.profile.currency,
    updatedAt: account.profile.updatedAt.toISOString(),
  };
}
