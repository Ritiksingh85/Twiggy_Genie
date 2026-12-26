export const DEFAULT_CURRENCY = "INR" as const;
export const MINOR_UNIT_FACTOR = 100 as const;

export const ORDER_CONFIRMATION_TTL_SECONDS = 300 as const;
export const HIGH_VALUE_ORDER_THRESHOLD_MINOR = 200_000 as const; // INR 2,000 (from intents.json id=5)
export const MAX_ITEM_QUANTITY = 20 as const;
export const MAX_CART_DISTINCT_ITEMS = 25 as const;

/** Exact allergen taxonomy tracked in twiggy_genie_v1 dataset. */
export const KNOWN_ALLERGENS = [
  "dairy",
  "egg",
  "gluten",
  "peanut",
  "shellfish",
  "soy",
  "tree_nut",
] as const;

export type KnownAllergen = (typeof KNOWN_ALLERGENS)[number];

/** Exact dish veg_type enum in twiggy_genie_v1 dataset. */
export const VEG_TYPES = ["veg", "egg", "nonveg"] as const;
export type VegType = (typeof VEG_TYPES)[number];

/** User profile diet enum (canonical API values; supports 'eggetarian' and 'jain'). */
export const USER_DIETS = ["veg", "jain", "eggetarian", "nonveg"] as const;
export type UserDiet = (typeof USER_DIETS)[number];

/** Canonical default scopes granted to authenticated user & eval bearer tokens. */
export const DEFAULT_USER_SCOPES = [
  "profile:read",
  "profile:write",
  "catalog:read",
  "cart:read",
  "cart:write",
  "orders:read",
  "orders:write",
] as const;

/** Cities observed in twiggy_genie_v1 dataset. */
export const DATASET_CITIES = [
  "Bengaluru",
  "Chennai",
  "Delhi",
  "Hyderabad",
  "Mumbai",
  "Pune",
] as const;

export const ORDER_STATUSES = [
  "PLACED",
  "ACCEPTED",
  "CONFIRMED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
  "CANCELLED",
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const ACTIVE_ORDER_LIFECYCLE = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

export const ALLOWED_ORDER_TRANSITIONS: Record<OrderStatus, readonly OrderStatus[]> = {
  PLACED: ["ACCEPTED", "CANCELLED"],
  ACCEPTED: ["PREPARING", "CANCELLED"],
  CONFIRMED: ["PREPARING", "CANCELLED"],
  PREPARING: ["OUT_FOR_DELIVERY"],
  OUT_FOR_DELIVERY: ["DELIVERED"],
  DELIVERED: [],
  CANCELLED: [],
};

export const CANCELLABLE_ORDER_STATUSES: readonly OrderStatus[] = [
  "PLACED",
  "ACCEPTED",
  "CONFIRMED",
];

export const ORDER_CONFIRMATION_STATUSES = [
  "ACTIVE",
  "CONSUMED",
  "EXPIRED",
  "INVALIDATED",
] as const;
export type OrderConfirmationStatus = (typeof ORDER_CONFIRMATION_STATUSES)[number];

export const CLIENT_TYPES = ["WEB", "GENIE", "MCP_EXTERNAL"] as const;
export type ClientType = (typeof CLIENT_TYPES)[number];

export const CANONICAL_SCOPES = [
  "profile:read",
  "profile:write",
  "catalog:read",
  "cart:read",
  "cart:write",
  "orders:read",
  "orders:write",
] as const;
export type Scope = (typeof CANONICAL_SCOPES)[number];

export const EXPECTED_DATASET_COUNTS = {
  restaurants: 120,
  dishes: 3000,
  intents: 40,
  dishesPerRestaurant: 25,
  closedRestaurants: 9,
  overnightRestaurants: 12,
  suspiciousRestaurantDescriptions: 8,
} as const;
