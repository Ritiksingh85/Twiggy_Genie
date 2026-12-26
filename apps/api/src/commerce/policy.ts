import {
  KNOWN_ALLERGENS,
  normalizeAllergens,
  type UserDiet,
  type VegType,
} from "@twiggy/shared";

const KNOWN_ALLERGEN_SET = new Set<string>(KNOWN_ALLERGENS);

const DIET_STRICTNESS: Record<UserDiet, number> = {
  nonveg: 1,
  eggetarian: 2,
  veg: 3,
  jain: 4,
};

export function resolveEffectiveDiet(
  profileDiet?: UserDiet,
  requestedDiet?: UserDiet,
): UserDiet | undefined {
  if (!profileDiet) return requestedDiet;
  if (!requestedDiet) return profileDiet;
  return DIET_STRICTNESS[profileDiet] >= DIET_STRICTNESS[requestedDiet]
    ? profileDiet
    : requestedDiet;
}

export function getAllowedVegTypes(diet: UserDiet): VegType[] {
  switch (diet) {
    case "jain":
    case "veg":
      return ["veg"];
    case "eggetarian":
      return ["veg", "egg"];
    case "nonveg":
      return ["veg", "egg", "nonveg"];
  }
}

export function dishMatchesDiet(
  dish: { vegType: VegType; jainFriendly: boolean },
  diet?: UserDiet,
): boolean {
  if (!diet || diet === "nonveg") return true;
  if (diet === "jain") {
    return dish.vegType === "veg" && dish.jainFriendly === true;
  }
  if (diet === "veg") {
    return dish.vegType === "veg";
  }
  return dish.vegType === "veg" || dish.vegType === "egg";
}

export interface AllergenPolicyResult {
  excludedAllergens: string[];
  trackedExcludedAllergens: string[];
  unknownExcludedAllergens: string[];
  hasUnknownAllergenGap: boolean;
  warnings: Array<{ allergen: string; code: "ALLERGEN_DATA_INCOMPLETE"; message: string }>;
}

export function resolveEffectiveAllergens(
  profileAllergens: string[] = [],
  requestedAllergens: string[] = [],
): AllergenPolicyResult {
  const excludedAllergens = normalizeAllergens([...profileAllergens, ...requestedAllergens]);
  const trackedExcludedAllergens: string[] = [];
  const unknownExcludedAllergens: string[] = [];

  for (const allergen of excludedAllergens) {
    if (KNOWN_ALLERGEN_SET.has(allergen)) {
      trackedExcludedAllergens.push(allergen);
    } else {
      unknownExcludedAllergens.push(allergen);
    }
  }

  const warnings = unknownExcludedAllergens.map((allergen) => ({
    allergen,
    code: "ALLERGEN_DATA_INCOMPLETE" as const,
    message: `Allergen '${allergen}' is not tracked in the dataset taxonomy (${KNOWN_ALLERGENS.join(", ")}). Cannot certify dishes are free of '${allergen}'.`,
  }));

  return {
    excludedAllergens,
    trackedExcludedAllergens,
    unknownExcludedAllergens,
    hasUnknownAllergenGap: unknownExcludedAllergens.length > 0,
    warnings,
  };
}

export function getDishAllergenCaveats(dish: { name: string; allergens: string[] }): string[] {
  const caveats: string[] = [];
  if (/\bfish\b/i.test(dish.name) && !dish.allergens.includes("fish")) {
    caveats.push(
      "Dish name mentions fish, which is outside the dataset's 7-allergen taxonomy. Do not assume fish-free.",
    );
  }
  return caveats;
}
