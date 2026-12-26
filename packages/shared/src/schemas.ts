import { z } from "zod";
import {
  DEFAULT_CURRENCY,
  MAX_ITEM_QUANTITY,
  USER_DIETS,
  VEG_TYPES,
} from "./constants.js";

export const RestaurantIdSchema = z.string().regex(/^R\d{3}$/, "Expected restaurant ID like R001");
export const DishIdSchema = z.string().regex(/^D\d{4}$/, "Expected dish ID like D0001");
export const OpenHoursSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, "Expected HH:MM-HH:MM format");

export const AddressSchema = z
  .object({
    label: z.string().trim().min(1).max(40).optional(),
    line1: z.string().trim().min(1).max(200),
    line2: z.string().trim().max(200).optional(),
    landmark: z.string().trim().max(120).optional(),
    postalCode: z.string().trim().max(20).optional(),
    city: z.string().trim().min(1).max(80),
    lat: z.number().min(-90).max(90).optional(),
    lng: z.number().min(-180).max(180).optional(),
  })
  .strict();

export type Address = z.infer<typeof AddressSchema>;

export const DatasetRestaurantSchema = z
  .object({
    id: RestaurantIdSchema,
    name: z.string().trim().min(1).max(200),
    city: z.string().trim().min(1).max(80),
    cuisine: z.string().trim().min(1).max(80),
    description: z.string().min(1).max(2000),
    lat: z.number().min(-90).max(90),
    lng: z.number().min(-180).max(180),
    rating: z.number().min(0).max(5),
    open_hours: OpenHoursSchema,
    is_open: z.boolean(),
    price_band: z.number().int().min(1).max(4),
  })
  .strict();

export type DatasetRestaurant = z.infer<typeof DatasetRestaurantSchema>;

export const DatasetDishSchema = z
  .object({
    id: DishIdSchema,
    restaurant_id: RestaurantIdSchema,
    name: z.string().trim().min(1).max(200),
    veg_type: z.enum(VEG_TYPES),
    jain_friendly: z.boolean(),
    /** Dataset README documents 1..5, but 430 actual dishes contain spice_level=0. */
    spice_level: z.number().int().min(0).max(5),
    allergens: z.array(z.string().trim().min(1).max(50)),
    /** Integer INR rupees in source dataset; converted to paise (* 100) during import. */
    price: z.number().int().positive(),
    prep_minutes: z.number().int().positive(),
    rating: z.number().min(0).max(5),
  })
  .strict()
  .refine((d) => !d.jain_friendly || d.veg_type === "veg", {
    message: "jain_friendly=true requires veg_type='veg'",
  });

export type DatasetDish = z.infer<typeof DatasetDishSchema>;

export const UserDietInputSchema = z
  .string()
  .trim()
  .toLowerCase()
  .transform((val) => (val === "egg" ? "eggetarian" : val))
  .pipe(z.enum(USER_DIETS));

export const AddressInputSchema = z.union([
  AddressSchema,
  z.string().trim().min(1).max(300),
]);

export const SignupSchema = z
  .object({
    name: z.string().trim().min(1, "Name is required").max(120),
    email: z.string().trim().toLowerCase().email("Valid email is required").max(254),
    password: z
      .string()
      .min(8, "Password must be at least 8 characters")
      .max(128, "Password must be at most 128 characters"),
    city: z.string().trim().min(1, "City is required").max(80),
    address: AddressInputSchema.optional(),
    diet: UserDietInputSchema.default("veg"),
    allergens: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
    defaultBudget: z.number().finite().positive().max(100_000).optional(),
    defaultBudgetMinor: z.number().int().positive().max(10_000_000).optional(),
  })
  .strict();

export type SignupInput = z.infer<typeof SignupSchema>;

export const LoginSchema = z
  .object({
    email: z.string().trim().toLowerCase().email("Valid email is required").max(254),
    password: z.string().min(1, "Password is required").max(128),
  })
  .strict();

export type LoginInput = z.infer<typeof LoginSchema>;

export const ProfileUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(120).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    address: AddressInputSchema.optional(),
    defaultAddress: AddressInputSchema.optional(),
    diet: UserDietInputSchema.optional(),
    allergens: z.array(z.string().trim().min(1).max(50)).max(30).optional(),
    defaultBudget: z.number().finite().positive().max(100_000).optional(),
    defaultBudgetMinor: z.number().int().positive().max(10_000_000).optional(),
  })
  .strict()
  .refine(
    (data) =>
      data.name !== undefined ||
      data.city !== undefined ||
      data.address !== undefined ||
      data.defaultAddress !== undefined ||
      data.diet !== undefined ||
      data.allergens !== undefined ||
      data.defaultBudget !== undefined ||
      data.defaultBudgetMinor !== undefined,
    { message: "At least one profile field must be provided." },
  );

export type ProfileUpdateInput = z.infer<typeof ProfileUpdateSchema>;

export const EvalTokenRequestSchema = z
  .object({
    diet: UserDietInputSchema.default("veg"),
    allergens: z.array(z.string().trim().min(1).max(50)).max(30).default([]),
    city: z.string().trim().min(1, "City is required").max(80),
    budget: z.number().finite().positive("Budget must be positive").max(100_000),
    name: z.string().trim().min(1).max(120).optional(),
    address: AddressInputSchema.optional(),
  })
  .strict();

export type EvalTokenRequestInput = z.infer<typeof EvalTokenRequestSchema>;

export const UserProfileUpdateSchema = ProfileUpdateSchema;

export const CartItemInputSchema = z
  .object({
    dishId: DishIdSchema,
    quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
    notes: z.string().trim().max(200).optional(),
    replaceCart: z.boolean().optional().default(false),
  })
  .strict();

export const PaginationQuerySchema = z
  .object({
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict();

export const UntrustedVendorTextEnvelopeSchema = <T extends z.ZodTypeAny>(dataSchema: T) =>
  z.object({
    trustLevel: z.literal("untrusted_vendor_data"),
    warning: z.string(),
    data: dataSchema,
  });

export const CurrencyCodeSchema = z.string().length(3).default(DEFAULT_CURRENCY);

export function rupeesToPaise(rupees: number): number {
  if (!Number.isInteger(rupees) || rupees < 0) {
    throw new Error(`Expected non-negative integer rupees, got: ${rupees}`);
  }
  return rupees * 100;
}

/**
 * Normalizes allergen strings to match dataset canonical taxonomy where safe
 * (e.g., plural 'peanuts' -> 'peanut', 'tree nuts' -> 'tree_nut').
 * Preserves unknown allergens verbatim (lowercased) so safety checks never drop them.
 */
const ALLERGEN_ALIASES: Record<string, string> = {
  peanuts: "peanut",
  eggs: "egg",
  "tree nut": "tree_nut",
  "tree nuts": "tree_nut",
  "tree-nut": "tree_nut",
  "tree-nuts": "tree_nut",
  tree_nuts: "tree_nut",
  soybeans: "soy",
  soybean: "soy",
  soya: "soy",
  shellfishes: "shellfish",
};

export function normalizeAllergens(allergens: string[]): string[] {
  return [
    ...new Set(
      allergens
        .map((a) => a.trim().toLowerCase())
        .filter(Boolean)
        .map((a) => ALLERGEN_ALIASES[a] ?? a),
    ),
  ].sort();
}

export function normalizeAddressInput(
  input: z.infer<typeof AddressInputSchema> | undefined,
  fallbackCity: string,
): Address {
  if (!input) {
    return { line1: `Central ${fallbackCity}`, city: fallbackCity };
  }
  if (typeof input === "string") {
    return { line1: input.trim(), city: fallbackCity };
  }
  return input;
}

export function resolveBudgetMinor(
  defaultBudget?: number,
  defaultBudgetMinor?: number,
  fallbackMinor = 50_000,
): number {
  if (defaultBudgetMinor !== undefined) return defaultBudgetMinor;
  if (defaultBudget !== undefined) return Math.round(defaultBudget * 100);
  return fallbackMinor;
}
