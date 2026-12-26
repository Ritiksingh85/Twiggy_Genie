export type UserDiet = "veg" | "jain" | "eggetarian" | "nonveg";

export interface Address {
  line1: string;
  city: string;
  line2?: string;
  landmark?: string;
  postalCode?: string;
}

export interface UserProfile {
  id: string;
  name: string;
  email: string;
  city: string;
  address: Address;
  diet: UserDiet;
  allergens: string[];
  defaultBudget: number;
  defaultBudgetMinor: number;
  currency: string;
  updatedAt: string;
}

export interface RestaurantItem {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  rating: number;
  openHours: string;
  isOpen: boolean;
  isOrderable: boolean;
  unavailableReason?: string;
  priceBand: number;
  minDishPrice: number | null;
  matchingDishCount: number;
  deliveryEstimate: {
    distanceKm: number;
    travelMinutes: number;
    basis: string;
    minEtaMinutes: number | null;
    maxEtaMinutes: number | null;
  };
}

export interface DishItem {
  id: string;
  restaurantId: string;
  restaurantName: string;
  restaurantCity: string;
  restaurantCuisine: string;
  restaurantRating: number;
  restaurantIsOpen: boolean;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  spiceLevel: number;
  allergens: string[];
  allergenTaxonomyComplete: boolean;
  allergenCaveats?: string[];
  price: number;
  priceMinor: number;
  currency: string;
  prepMinutes: number;
  rating: number;
  isAvailable: boolean;
  isOrderable: boolean;
  unavailableReason?: string;
  deliveryEstimate: {
    distanceKm: number;
    travelMinutes: number;
    basis: string;
    etaMinutes: number;
  };
}

export interface CartItem {
  id: string;
  dishId: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergens: string[];
  allergenTaxonomyComplete: boolean;
  allergenCaveats?: string[];
  unitPriceMinor: number;
  unitPrice: number;
  quantity: number;
  lineTotalMinor: number;
  lineTotal: number;
  notes: string | null;
  isAvailable: boolean;
}

export interface CartData {
  id: string | null;
  restaurantId: string | null;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    isOpen: boolean;
    isOrderable: boolean;
  } | null;
  version: number;
  currency: string;
  items: CartItem[];
  itemCount: number;
  pricing: {
    subtotalMinor: number;
    taxMinor: number;
    deliveryFeeMinor: number;
    tipMinor: number;
    discountMinor: number;
    totalMinor: number;
    subtotal: number;
    tax: number;
    deliveryFee: number;
    total: number;
  };
}

export interface OrderPreview {
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  status: string;
  restaurant: { id: string; name: string; city: string };
  items: Array<{
    dishId: string;
    name: string;
    vegType: string;
    jainFriendly: boolean;
    allergens: string[];
    quantity: number;
    unitPrice: number;
    lineTotal: number;
    notes: string | null;
  }>;
  pricing: {
    currency: string;
    subtotalMinor: number;
    taxMinor: number;
    deliveryFeeMinor: number;
    tipMinor: number;
    discountMinor: number;
    totalMinor: number;
    total: number;
  };
  budget: {
    defaultBudget: number;
    withinBudget: boolean;
    overrideApplied: boolean;
  };
  requiresHighValueConfirmation: boolean;
  highValueThresholdMinor: number;
  deliveryEstimate: {
    distanceKm: number;
    travelMinutes: number;
    maxPrepMinutes: number;
    etaMinutes: number;
    basis: string;
  };
  deliveryAddress: Address;
}

export interface OrderData {
  id: string;
  orderNumber: string;
  restaurantId: string;
  restaurantName: string;
  status: "PLACED" | "ACCEPTED" | "CONFIRMED" | "PREPARING" | "OUT_FOR_DELIVERY" | "DELIVERED" | "CANCELLED";
  canCancel: boolean;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  deliveryFeeMinor: number;
  totalMinor: number;
  total: number;
  deliveryAddress: Address;
  cancelReason: string | null;
  cancelledAt: string | null;
  placedAt: string;
  updatedAt: string;
  items: Array<{
    id: string;
    dishId: string;
    name: string;
    vegType: string;
    jainFriendly: boolean;
    allergens: string[];
    unitPrice: number;
    quantity: number;
    lineTotal: number;
    notes: string | null;
  }>;
  events: Array<{
    id: string;
    fromStatus: string | null;
    toStatus: string;
    actorType: string;
    note: string | null;
    createdAt: string;
  }>;
}

export interface ToolTraceItem {
  tool: string;
  status: "ok" | "error" | "blocked";
  errorCode?: string;
}

export interface GenieResponse {
  sessionId: string;
  message: {
    role: "assistant";
    content: string;
    createdAt: string;
  };
  uiCards: {
    restaurants: RestaurantItem[];
    dishes: DishItem[];
    cart: CartData | null;
    orderPreview: OrderPreview | null;
    order: OrderData | null;
  };
  toolSummary: ToolTraceItem[];
}
