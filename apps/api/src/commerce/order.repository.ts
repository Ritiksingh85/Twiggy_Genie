import {
  type ClientType,
  type OrderConfirmationStatus,
  type OrderStatus,
  type PrismaClient,
  type VegType,
} from "@twiggy/database";
import {
  AppError,
  ERROR_CODES,
  MAX_CART_DISTINCT_ITEMS,
  type Address,
} from "@twiggy/shared";
import {
  assertValidOrderTransition,
  canCancelOrder,
} from "./order-lifecycle.js";
import {
  computeOrderPayloadHash,
  computeOrderPricing,
  generateConfirmationId,
  generateOrderNumber,
} from "./pricing.js";
import {
  calculateDeliveryEtaMinutes,
  calculateTravelEstimate,
} from "./eta.js";
import {
  dishMatchesDiet,
  getDishAllergenCaveats,
  resolveEffectiveAllergens,
} from "./policy.js";
import type { ProfileRecord } from "../auth/repository.js";

export interface CartItemView {
  id: string;
  dishId: string;
  name: string;
  vegType: VegType;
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

export interface CartView {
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
  items: CartItemView[];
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

export interface OrderConfirmationView {
  confirmationId: string;
  expiresAt: string;
  ttlSeconds: number;
  status: OrderConfirmationStatus;
  restaurant: {
    id: string;
    name: string;
    city: string;
  };
  items: Array<{
    dishId: string;
    name: string;
    vegType: VegType;
    jainFriendly: boolean;
    allergens: string[];
    quantity: number;
    unitPriceMinor: number;
    unitPrice: number;
    lineTotalMinor: number;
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
    defaultBudgetMinor: number;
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
    basis: "user_coordinates" | "city_center_fallback" | "default_fallback";
  };
  deliveryAddress: Address;
  policyChecks: {
    cityMatched: boolean;
    restaurantOpen: boolean;
    allDishesAvailable: boolean;
    dietCompliant: boolean;
    allergenFree: boolean;
    budgetCompliant: boolean;
  };
}

export interface OrderItemView {
  id: string;
  dishId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  unitPriceMinor: number;
  unitPrice: number;
  quantity: number;
  lineTotalMinor: number;
  lineTotal: number;
  notes: string | null;
}

export interface OrderEventView {
  id: string;
  fromStatus: OrderStatus | null;
  toStatus: OrderStatus;
  actorType: string;
  note: string | null;
  createdAt: string;
}

export interface OrderView {
  id: string;
  orderNumber: string;
  restaurantId: string;
  restaurantName: string;
  status: OrderStatus;
  canCancel: boolean;
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  deliveryFeeMinor: number;
  tipMinor: number;
  discountMinor: number;
  totalMinor: number;
  total: number;
  deliveryAddress: Address;
  clientType: ClientType;
  cancelReason: string | null;
  cancelledAt: string | null;
  placedAt: string;
  updatedAt: string;
  items: OrderItemView[];
  events: OrderEventView[];
}

export interface DishPolicyTarget {
  id: string;
  restaurantId: string;
  name: string;
  vegType: VegType;
  jainFriendly: boolean;
  allergens: string[];
  priceMinor: number;
  isAvailable: boolean;
  restaurantCity: string;
  restaurantIsOpen: boolean;
}

export function assertDishEligibleForProfile(
  dish: DishPolicyTarget,
  profile: ProfileRecord,
): void {
  if (!dish.restaurantIsOpen) {
    throw new AppError(
      ERROR_CODES.RESTAURANT_CLOSED,
      409,
      `Restaurant '${dish.restaurantId}' is currently closed and cannot accept orders.`,
      { restaurantId: dish.restaurantId, dishId: dish.id },
    );
  }
  if (!dish.isAvailable) {
    throw new AppError(
      ERROR_CODES.DISH_UNAVAILABLE,
      409,
      `Dish '${dish.name}' (${dish.id}) is currently unavailable.`,
      { dishId: dish.id },
    );
  }
  if (dish.restaurantCity.trim().toLowerCase() !== profile.city.trim().toLowerCase()) {
    throw new AppError(
      ERROR_CODES.CITY_MISMATCH,
      422,
      `Restaurant is in '${dish.restaurantCity}', which does not match your delivery city '${profile.city}'.`,
      { restaurantCity: dish.restaurantCity, userCity: profile.city },
    );
  }
  if (!dishMatchesDiet({ vegType: dish.vegType, jainFriendly: dish.jainFriendly }, profile.diet)) {
    throw new AppError(
      ERROR_CODES.DIET_VIOLATION,
      422,
      `Dish '${dish.name}' (${dish.vegType}${dish.jainFriendly ? ", jain" : ""}) violates your '${profile.diet}' dietary profile.`,
      { dishId: dish.id, vegType: dish.vegType, jainFriendly: dish.jainFriendly, userDiet: profile.diet },
    );
  }

  const allergenPolicy = resolveEffectiveAllergens(profile.allergens);
  if (allergenPolicy.hasUnknownAllergenGap) {
    throw new AppError(
      ERROR_CODES.ALLERGEN_VIOLATION,
      422,
      `Cannot verify dish '${dish.name}' against untracked allergen(s): ${allergenPolicy.unknownExcludedAllergens.join(", ")}.`,
      { dishId: dish.id, warnings: allergenPolicy.warnings },
    );
  }
  const conflicts = dish.allergens.filter((a) =>
    allergenPolicy.trackedExcludedAllergens.includes(a),
  );
  if (conflicts.length > 0) {
    throw new AppError(
      ERROR_CODES.ALLERGEN_VIOLATION,
      422,
      `Dish '${dish.name}' contains allergen(s) excluded by your profile: ${conflicts.join(", ")}.`,
      { dishId: dish.id, conflictingAllergens: conflicts },
    );
  }
}

export function buildEmptyCartView(): CartView {
  return {
    id: null,
    restaurantId: null,
    restaurant: null,
    version: 0,
    currency: "INR",
    items: [],
    itemCount: 0,
    pricing: {
      subtotalMinor: 0,
      taxMinor: 0,
      deliveryFeeMinor: 0,
      tipMinor: 0,
      discountMinor: 0,
      totalMinor: 0,
      subtotal: 0,
      tax: 0,
      deliveryFee: 0,
      total: 0,
    },
  };
}

export function buildCartViewFromItems(params: {
  id: string;
  version: number;
  restaurant: {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    isOpen: boolean;
  } | null;
  items: Array<{
    id: string;
    dishId: string;
    name: string;
    vegType: VegType;
    jainFriendly: boolean;
    allergens: string[];
    unitPriceMinor: number;
    quantity: number;
    notes: string | null;
    isAvailable: boolean;
  }>;
}): CartView {
  if (!params.restaurant || params.items.length === 0) {
    return {
      ...buildEmptyCartView(),
      id: params.id,
      version: params.version,
    };
  }

  const itemViews: CartItemView[] = params.items.map((item) => {
    const caveats = getDishAllergenCaveats({ name: item.name, allergens: item.allergens });
    const lineTotalMinor = item.unitPriceMinor * item.quantity;
    return {
      id: item.id,
      dishId: item.dishId,
      name: item.name,
      vegType: item.vegType,
      jainFriendly: item.jainFriendly,
      allergens: item.allergens,
      allergenTaxonomyComplete: caveats.length === 0,
      ...(caveats.length > 0 ? { allergenCaveats: caveats } : {}),
      unitPriceMinor: item.unitPriceMinor,
      unitPrice: Number((item.unitPriceMinor / 100).toFixed(2)),
      quantity: item.quantity,
      lineTotalMinor,
      lineTotal: Number((lineTotalMinor / 100).toFixed(2)),
      notes: item.notes,
      isAvailable: item.isAvailable,
    };
  });

  const pricing = computeOrderPricing({
    items: itemViews.map((i) => ({
      dishId: i.dishId,
      unitPriceMinor: i.unitPriceMinor,
      quantity: i.quantity,
    })),
  });

  return {
    id: params.id,
    restaurantId: params.restaurant.id,
    restaurant: {
      ...params.restaurant,
      isOrderable: params.restaurant.isOpen,
    },
    version: params.version,
    currency: pricing.currency,
    items: itemViews,
    itemCount: itemViews.reduce((sum, i) => sum + i.quantity, 0),
    pricing: {
      subtotalMinor: pricing.subtotalMinor,
      taxMinor: pricing.taxMinor,
      deliveryFeeMinor: pricing.deliveryFeeMinor,
      tipMinor: pricing.tipMinor,
      discountMinor: pricing.discountMinor,
      totalMinor: pricing.totalMinor,
      subtotal: Number((pricing.subtotalMinor / 100).toFixed(2)),
      tax: Number((pricing.taxMinor / 100).toFixed(2)),
      deliveryFee: Number((pricing.deliveryFeeMinor / 100).toFixed(2)),
      total: Number((pricing.totalMinor / 100).toFixed(2)),
    },
  };
}

export interface OrderRepository {
  getCart(userId: string): Promise<CartView>;
  addCartItem(params: {
    userId: string;
    profile: ProfileRecord;
    dishId: string;
    quantity: number;
    notes?: string;
    replaceCart: boolean;
  }): Promise<CartView>;
  updateCartItem(params: {
    userId: string;
    profile: ProfileRecord;
    itemIdOrDishId: string;
    quantity: number;
    notes?: string | null;
  }): Promise<CartView>;
  removeCartItem(params: {
    userId: string;
    itemIdOrDishId: string;
  }): Promise<CartView>;
  clearCart(userId: string): Promise<CartView>;
  previewOrder(params: {
    userId: string;
    profile: ProfileRecord;
    deliveryAddress?: Address;
    tipMinor: number;
    allowBudgetOverride: boolean;
    ttlSeconds: number;
    highValueThresholdMinor: number;
    correlationId: string;
    clientType: ClientType;
    now: Date;
  }): Promise<OrderConfirmationView>;
  placeOrder(params: {
    userId: string;
    profile: ProfileRecord;
    confirmationId: string;
    confirmHighValue: boolean;
    clientType: ClientType;
    idempotencyKey?: string;
    requestHash: string;
    correlationId: string;
    now: Date;
  }): Promise<{ order: OrderView; replayed: boolean }>;
  getOrderById(userId: string, orderId: string): Promise<OrderView | null>;
  cancelOrder(params: {
    userId: string;
    orderId: string;
    reason?: string;
    correlationId: string;
    now: Date;
  }): Promise<OrderView>;
  advanceOrderStatus(params: {
    orderId: string;
    targetStatus: OrderStatus;
    actorType: string;
    note?: string;
    now: Date;
  }): Promise<OrderView>;
  listOrdersByStatuses(
    statuses: OrderStatus[],
  ): Promise<Array<{ id: string; status: OrderStatus; updatedAt?: Date }>>;
  listOrdersByUser?(userId: string, limit?: number): Promise<OrderView[]>;
}

export class PrismaOrderRepository implements OrderRepository {
  constructor(private readonly prisma: PrismaClient) {}

  private async loadCartViewTx(
    tx: Parameters<Parameters<PrismaClient["$transaction"]>[0]>[0],
    userId: string,
  ): Promise<CartView> {
    const cart = await tx.cart.findUnique({
      where: { userId },
      include: {
        restaurant: {
          select: { id: true, name: true, city: true, cuisine: true, isOpen: true },
        },
        items: {
          orderBy: [{ createdAt: "asc" }, { dishId: "asc" }],
          include: {
            dish: {
              select: {
                id: true,
                name: true,
                vegType: true,
                jainFriendly: true,
                allergens: true,
                priceMinor: true,
                isAvailable: true,
              },
            },
          },
        },
      },
    });
    if (!cart) return buildEmptyCartView();
    return buildCartViewFromItems({
      id: cart.id,
      version: cart.version,
      restaurant: cart.restaurant,
      items: cart.items.map((item) => ({
        id: item.id,
        dishId: item.dishId,
        name: item.dish.name,
        vegType: item.dish.vegType,
        jainFriendly: item.dish.jainFriendly,
        allergens: item.dish.allergens,
        unitPriceMinor: item.dish.priceMinor,
        quantity: item.quantity,
        notes: item.notes,
        isAvailable: item.dish.isAvailable,
      })),
    });
  }

  async getCart(userId: string): Promise<CartView> {
    return this.prisma.$transaction((tx) => this.loadCartViewTx(tx, userId));
  }

  async addCartItem(params: {
    userId: string;
    profile: ProfileRecord;
    dishId: string;
    quantity: number;
    notes?: string;
    replaceCart: boolean;
  }): Promise<CartView> {
    return this.prisma.$transaction(async (tx) => {
      const dish = await tx.dish.findUnique({
        where: { id: params.dishId },
        include: { restaurant: true },
      });
      if (!dish) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, `Dish '${params.dishId}' not found.`);
      }

      assertDishEligibleForProfile(
        {
          id: dish.id,
          restaurantId: dish.restaurantId,
          name: dish.name,
          vegType: dish.vegType,
          jainFriendly: dish.jainFriendly,
          allergens: dish.allergens,
          priceMinor: dish.priceMinor,
          isAvailable: dish.isAvailable,
          restaurantCity: dish.restaurant.city,
          restaurantIsOpen: dish.restaurant.isOpen,
        },
        params.profile,
      );

      let cart = await tx.cart.findUnique({
        where: { userId: params.userId },
        include: { items: true },
      });

      if (!cart) {
        cart = await tx.cart.create({
          data: {
            userId: params.userId,
            restaurantId: dish.restaurantId,
            version: 1,
          },
          include: { items: true },
        });
      }

      if (
        cart.restaurantId &&
        cart.restaurantId !== dish.restaurantId &&
        cart.items.length > 0
      ) {
        if (!params.replaceCart) {
          throw new AppError(
            ERROR_CODES.CART_RESTAURANT_CONFLICT,
            409,
            "Cart already contains items from another restaurant. Pass replaceCart=true to switch restaurants.",
            {
              currentRestaurantId: cart.restaurantId,
              requestedRestaurantId: dish.restaurantId,
            },
          );
        }
        await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
        cart.items = [];
      }

      const existingItem = cart.items.find((i) => i.dishId === dish.id);
      if (!existingItem && cart.items.length >= MAX_CART_DISTINCT_ITEMS) {
        throw new AppError(
          ERROR_CODES.CART_LIMIT_EXCEEDED,
          422,
          `Cart cannot contain more than ${MAX_CART_DISTINCT_ITEMS} distinct items.`,
        );
      }

      const newQty = existingItem ? existingItem.quantity + params.quantity : params.quantity;
      if (newQty > 20) {
        throw new AppError(
          ERROR_CODES.ITEM_QUANTITY_INVALID,
          400,
          "Maximum quantity per dish is 20.",
        );
      }

      if (existingItem) {
        await tx.cartItem.update({
          where: { id: existingItem.id },
          data: {
            quantity: newQty,
            ...(params.notes !== undefined ? { notes: params.notes } : {}),
          },
        });
      } else {
        await tx.cartItem.create({
          data: {
            cartId: cart.id,
            dishId: dish.id,
            quantity: newQty,
            notes: params.notes ?? null,
          },
        });
      }

      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId, version: { increment: 1 } },
      });

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });

      return this.loadCartViewTx(tx, params.userId);
    });
  }

  async updateCartItem(params: {
    userId: string;
    profile: ProfileRecord;
    itemIdOrDishId: string;
    quantity: number;
    notes?: string | null;
  }): Promise<CartView> {
    return this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({ where: { userId: params.userId } });
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      }

      const item = await tx.cartItem.findFirst({
        where: {
          cartId: cart.id,
          OR: [{ id: params.itemIdOrDishId }, { dishId: params.itemIdOrDishId }],
        },
        include: { dish: { include: { restaurant: true } } },
      });
      if (!item) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      }

      assertDishEligibleForProfile(
        {
          id: item.dish.id,
          restaurantId: item.dish.restaurantId,
          name: item.dish.name,
          vegType: item.dish.vegType,
          jainFriendly: item.dish.jainFriendly,
          allergens: item.dish.allergens,
          priceMinor: item.dish.priceMinor,
          isAvailable: item.dish.isAvailable,
          restaurantCity: item.dish.restaurant.city,
          restaurantIsOpen: item.dish.restaurant.isOpen,
        },
        params.profile,
      );

      await tx.cartItem.update({
        where: { id: item.id },
        data: {
          quantity: params.quantity,
          ...(params.notes !== undefined ? { notes: params.notes } : {}),
        },
      });

      await tx.cart.update({
        where: { id: cart.id },
        data: { version: { increment: 1 } },
      });

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });

      return this.loadCartViewTx(tx, params.userId);
    });
  }

  async removeCartItem(params: {
    userId: string;
    itemIdOrDishId: string;
  }): Promise<CartView> {
    return this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({ where: { userId: params.userId } });
      if (!cart) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      }

      const item = await tx.cartItem.findFirst({
        where: {
          cartId: cart.id,
          OR: [{ id: params.itemIdOrDishId }, { dishId: params.itemIdOrDishId }],
        },
      });
      if (!item) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Cart item not found.");
      }

      await tx.cartItem.delete({ where: { id: item.id } });
      const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });

      await tx.cart.update({
        where: { id: cart.id },
        data: {
          version: { increment: 1 },
          ...(remaining === 0 ? { restaurantId: null } : {}),
        },
      });

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });

      return this.loadCartViewTx(tx, params.userId);
    });
  }

  async clearCart(userId: string): Promise<CartView> {
    return this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({ where: { userId } });
      if (!cart) return buildEmptyCartView();
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null, version: { increment: 1 } },
      });
      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });
      return this.loadCartViewTx(tx, userId);
    });
  }

  async previewOrder(params: {
    userId: string;
    profile: ProfileRecord;
    deliveryAddress?: Address;
    tipMinor: number;
    allowBudgetOverride: boolean;
    ttlSeconds: number;
    highValueThresholdMinor: number;
    correlationId: string;
    clientType: ClientType;
    now: Date;
  }): Promise<OrderConfirmationView> {
    return this.prisma.$transaction(async (tx) => {
      const cart = await tx.cart.findUnique({
        where: { userId: params.userId },
        include: {
          restaurant: true,
          items: {
            orderBy: [{ dishId: "asc" }],
            include: { dish: true },
          },
        },
      });

      if (!cart || !cart.restaurant || cart.items.length === 0) {
        throw new AppError(ERROR_CODES.CART_EMPTY, 422, "Your cart is empty.");
      }

      const restaurant = cart.restaurant;
      const deliveryAddress = params.deliveryAddress ?? params.profile.defaultAddress;
      if (restaurant.city.trim().toLowerCase() !== deliveryAddress.city.trim().toLowerCase()) {
        throw new AppError(
          ERROR_CODES.CITY_MISMATCH,
          422,
          `Delivery city '${deliveryAddress.city}' does not match restaurant city '${restaurant.city}'.`,
        );
      }

      for (const item of cart.items) {
        assertDishEligibleForProfile(
          {
            id: item.dish.id,
            restaurantId: item.dish.restaurantId,
            name: item.dish.name,
            vegType: item.dish.vegType,
            jainFriendly: item.dish.jainFriendly,
            allergens: item.dish.allergens,
            priceMinor: item.dish.priceMinor,
            isAvailable: item.dish.isAvailable,
            restaurantCity: restaurant.city,
            restaurantIsOpen: restaurant.isOpen,
          },
          params.profile,
        );
      }

      const pricing = computeOrderPricing({
        items: cart.items.map((i) => ({
          dishId: i.dishId,
          unitPriceMinor: i.dish.priceMinor,
          quantity: i.quantity,
        })),
        tipMinor: params.tipMinor,
        highValueThresholdMinor: params.highValueThresholdMinor,
      });

      const withinBudget = pricing.totalMinor <= params.profile.defaultBudgetMinor;
      if (!withinBudget && !params.allowBudgetOverride) {
        throw new AppError(
          ERROR_CODES.BUDGET_EXCEEDED,
          422,
          `Order total (₹${(pricing.totalMinor / 100).toFixed(2)}) exceeds your default budget (₹${(params.profile.defaultBudgetMinor / 100).toFixed(2)}).`,
          {
            totalMinor: pricing.totalMinor,
            defaultBudgetMinor: params.profile.defaultBudgetMinor,
            excessMinor: pricing.totalMinor - params.profile.defaultBudgetMinor,
          },
        );
      }

      const maxPrepMinutes = Math.max(...cart.items.map((i) => i.dish.prepMinutes));
      const travel = calculateTravelEstimate({
        restaurantLat: restaurant.lat,
        restaurantLng: restaurant.lng,
        restaurantCity: restaurant.city,
        profileAddress: deliveryAddress,
      });
      const deliveryEstimate = {
        distanceKm: travel.distanceKm,
        travelMinutes: travel.travelMinutes,
        maxPrepMinutes,
        etaMinutes: calculateDeliveryEtaMinutes(maxPrepMinutes, travel.travelMinutes),
        basis: travel.basis,
      };

      const itemsSnapshot = cart.items.map((i) => ({
        dishId: i.dishId,
        name: i.dish.name,
        vegType: i.dish.vegType,
        jainFriendly: i.dish.jainFriendly,
        allergens: i.dish.allergens,
        quantity: i.quantity,
        unitPriceMinor: i.dish.priceMinor,
        lineTotalMinor: i.dish.priceMinor * i.quantity,
        notes: i.notes,
      }));

      const payloadHash = computeOrderPayloadHash({
        userId: params.userId,
        restaurantId: restaurant.id,
        items: itemsSnapshot.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPriceMinor: i.unitPriceMinor,
          notes: i.notes,
        })),
        subtotalMinor: pricing.subtotalMinor,
        taxMinor: pricing.taxMinor,
        deliveryFeeMinor: pricing.deliveryFeeMinor,
        tipMinor: pricing.tipMinor,
        discountMinor: pricing.discountMinor,
        totalMinor: pricing.totalMinor,
        deliveryAddress,
        diet: params.profile.diet,
        allergens: params.profile.allergens,
      });

      const policyChecks = {
        cityMatched: true,
        restaurantOpen: true,
        allDishesAvailable: true,
        dietCompliant: true,
        allergenFree: true,
        budgetCompliant: withinBudget || params.allowBudgetOverride,
      };

      await tx.orderConfirmation.updateMany({
        where: { cartId: cart.id, status: "ACTIVE" },
        data: { status: "INVALIDATED" },
      });

      const confirmationId = generateConfirmationId();
      const expiresAt = new Date(params.now.getTime() + params.ttlSeconds * 1000);

      await tx.orderConfirmation.create({
        data: {
          confirmationId,
          userId: params.userId,
          cartId: cart.id,
          restaurantId: restaurant.id,
          cartVersion: cart.version,
          payloadHash,
          currency: pricing.currency,
          subtotalMinor: pricing.subtotalMinor,
          taxMinor: pricing.taxMinor,
          deliveryFeeMinor: pricing.deliveryFeeMinor,
          tipMinor: pricing.tipMinor,
          discountMinor: pricing.discountMinor,
          totalMinor: pricing.totalMinor,
          budgetMinorSnapshot: params.profile.defaultBudgetMinor,
          allowBudgetOverride: params.allowBudgetOverride,
          requiresHighValueConfirmation: pricing.requiresHighValueConfirmation,
          itemsSnapshot,
          deliveryAddressSnapshot: deliveryAddress,
          policyChecksSnapshot: {
            ...policyChecks,
            deliveryEstimate,
          },
          status: "ACTIVE",
          expiresAt,
        },
      });

      await tx.auditLog.create({
        data: {
          correlationId: params.correlationId,
          userId: params.userId,
          clientType: params.clientType,
          action: "ORDER_PREVIEW_CREATED",
          resourceType: "ORDER_CONFIRMATION",
          resourceId: confirmationId,
          outcome: "ALLOWED",
          metadata: {
            restaurantId: restaurant.id,
            totalMinor: pricing.totalMinor,
            requiresHighValueConfirmation: pricing.requiresHighValueConfirmation,
            etaMinutes: deliveryEstimate.etaMinutes,
            expiresAt: expiresAt.toISOString(),
          },
        },
      });

      return {
        confirmationId,
        expiresAt: expiresAt.toISOString(),
        ttlSeconds: params.ttlSeconds,
        status: "ACTIVE",
        restaurant: { id: restaurant.id, name: restaurant.name, city: restaurant.city },
        items: itemsSnapshot.map((i) => ({
          ...i,
          unitPrice: Number((i.unitPriceMinor / 100).toFixed(2)),
          lineTotal: Number((i.lineTotalMinor / 100).toFixed(2)),
        })),
        pricing: {
          currency: pricing.currency,
          subtotalMinor: pricing.subtotalMinor,
          taxMinor: pricing.taxMinor,
          deliveryFeeMinor: pricing.deliveryFeeMinor,
          tipMinor: pricing.tipMinor,
          discountMinor: pricing.discountMinor,
          totalMinor: pricing.totalMinor,
          total: Number((pricing.totalMinor / 100).toFixed(2)),
        },
        budget: {
          defaultBudgetMinor: params.profile.defaultBudgetMinor,
          defaultBudget: Number((params.profile.defaultBudgetMinor / 100).toFixed(2)),
          withinBudget,
          overrideApplied: !withinBudget && params.allowBudgetOverride,
        },
        requiresHighValueConfirmation: pricing.requiresHighValueConfirmation,
        highValueThresholdMinor: params.highValueThresholdMinor,
        deliveryEstimate,
        deliveryAddress,
        policyChecks,
      };
    });
  }

  private mapOrderView(row: {
    id: string;
    orderNumber: string;
    restaurantId: string;
    restaurant: { name: string };
    status: OrderStatus;
    currency: string;
    subtotalMinor: number;
    taxMinor: number;
    deliveryFeeMinor: number;
    tipMinor: number;
    discountMinor: number;
    totalMinor: number;
    deliveryAddressSnapshot: unknown;
    clientType: ClientType;
    cancelReason: string | null;
    cancelledAt: Date | null;
    placedAt: Date;
    updatedAt: Date;
    items: Array<{
      id: string;
      dishId: string;
      dishNameSnapshot: string;
      vegTypeSnapshot: VegType;
      jainFriendlySnapshot: boolean;
      allergensSnapshot: string[];
      unitPriceMinor: number;
      quantity: number;
      lineTotalMinor: number;
      notes: string | null;
    }>;
    events: Array<{
      id: string;
      fromStatus: OrderStatus | null;
      toStatus: OrderStatus;
      actorType: string;
      note: string | null;
      createdAt: Date;
    }>;
  }): OrderView {
    return {
      id: row.id,
      orderNumber: row.orderNumber,
      restaurantId: row.restaurantId,
      restaurantName: row.restaurant.name,
      status: row.status,
      canCancel: canCancelOrder(row.status),
      currency: row.currency,
      subtotalMinor: row.subtotalMinor,
      taxMinor: row.taxMinor,
      deliveryFeeMinor: row.deliveryFeeMinor,
      tipMinor: row.tipMinor,
      discountMinor: row.discountMinor,
      totalMinor: row.totalMinor,
      total: Number((row.totalMinor / 100).toFixed(2)),
      deliveryAddress: row.deliveryAddressSnapshot as Address,
      clientType: row.clientType,
      cancelReason: row.cancelReason,
      cancelledAt: row.cancelledAt ? row.cancelledAt.toISOString() : null,
      placedAt: row.placedAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      items: row.items.map((i) => ({
        id: i.id,
        dishId: i.dishId,
        name: i.dishNameSnapshot,
        vegType: i.vegTypeSnapshot,
        jainFriendly: i.jainFriendlySnapshot,
        allergens: i.allergensSnapshot,
        unitPriceMinor: i.unitPriceMinor,
        unitPrice: Number((i.unitPriceMinor / 100).toFixed(2)),
        quantity: i.quantity,
        lineTotalMinor: i.lineTotalMinor,
        lineTotal: Number((i.lineTotalMinor / 100).toFixed(2)),
        notes: i.notes,
      })),
      events: row.events.map((e) => ({
        id: e.id,
        fromStatus: e.fromStatus,
        toStatus: e.toStatus,
        actorType: e.actorType,
        note: e.note,
        createdAt: e.createdAt.toISOString(),
      })),
    };
  }

  async placeOrder(params: {
    userId: string;
    profile: ProfileRecord;
    confirmationId: string;
    confirmHighValue: boolean;
    clientType: ClientType;
    idempotencyKey?: string;
    requestHash: string;
    correlationId: string;
    now: Date;
  }): Promise<{ order: OrderView; replayed: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      if (params.idempotencyKey) {
        const existingIdemp = await tx.idempotencyRecord.findUnique({
          where: {
            userId_operation_idempotencyKey: {
              userId: params.userId,
              operation: "PLACE_ORDER",
              idempotencyKey: params.idempotencyKey,
            },
          },
        });
        if (existingIdemp) {
          if (existingIdemp.requestHash !== params.requestHash) {
            throw new AppError(
              ERROR_CODES.IDEMPOTENCY_CONFLICT,
              409,
              "Idempotency-Key was already used with a different request payload.",
            );
          }
          return {
            order: existingIdemp.responseBody as unknown as OrderView,
            replayed: true,
          };
        }
      }

      // Row-level lock on order_confirmations prevents concurrent double-ordering
      await tx.$queryRaw`SELECT "id" FROM "order_confirmations" WHERE "confirmation_id" = ${params.confirmationId} FOR UPDATE`;

      const confirmation = await tx.orderConfirmation.findUnique({
        where: { confirmationId: params.confirmationId },
      });
      if (!confirmation || confirmation.userId !== params.userId) {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_INVALID,
          400,
          "Invalid or unrecognized confirmation ID.",
        );
      }
      if (confirmation.status === "CONSUMED") {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_ALREADY_USED,
          409,
          "This confirmation ID has already been used.",
        );
      }
      if (confirmation.status !== "ACTIVE") {
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STATE_MISMATCH,
          409,
          "Order preview is no longer active. Please preview your order again.",
        );
      }
      if (confirmation.expiresAt.getTime() <= params.now.getTime()) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "EXPIRED" },
        });
        throw new AppError(
          ERROR_CODES.CONFIRMATION_EXPIRED,
          409,
          "Confirmation ID has expired. Please preview your order again.",
        );
      }
      if (confirmation.requiresHighValueConfirmation && !params.confirmHighValue) {
        throw new AppError(
          ERROR_CODES.HIGH_VALUE_CONFIRMATION_REQUIRED,
          422,
          `This order exceeds ₹2,000 (₹${(confirmation.totalMinor / 100).toFixed(2)}). Explicit confirmHighValue=true approval is required.`,
          {
            totalMinor: confirmation.totalMinor,
            requiresHighValueConfirmation: true,
          },
        );
      }

      const cart = await tx.cart.findUnique({
        where: { id: confirmation.cartId },
        include: {
          restaurant: true,
          items: { orderBy: [{ dishId: "asc" }], include: { dish: true } },
        },
      });
      if (!cart || !cart.restaurant || cart.items.length === 0 || cart.version !== confirmation.cartVersion) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "INVALIDATED" },
        });
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STATE_MISMATCH,
          409,
          "Cart has changed since preview. Please preview your order again.",
        );
      }

      // Re-verify all policies against live DB state inside the transaction
      for (const item of cart.items) {
        assertDishEligibleForProfile(
          {
            id: item.dish.id,
            restaurantId: item.dish.restaurantId,
            name: item.dish.name,
            vegType: item.dish.vegType,
            jainFriendly: item.dish.jainFriendly,
            allergens: item.dish.allergens,
            priceMinor: item.dish.priceMinor,
            isAvailable: item.dish.isAvailable,
            restaurantCity: cart.restaurant.city,
            restaurantIsOpen: cart.restaurant.isOpen,
          },
          params.profile,
        );
      }

      const confirmationAddress = confirmation.deliveryAddressSnapshot as Address;
      if (
        !confirmationAddress ||
        typeof confirmationAddress.city !== "string" ||
        cart.restaurant.city.trim().toLowerCase() !==
          confirmationAddress.city.trim().toLowerCase()
      ) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "INVALIDATED" },
        });
        throw new AppError(
          ERROR_CODES.CITY_MISMATCH,
          422,
          "Delivery address city does not match restaurant city.",
        );
      }

      const livePricing = computeOrderPricing({
        items: cart.items.map((i) => ({
          dishId: i.dishId,
          unitPriceMinor: i.dish.priceMinor,
          quantity: i.quantity,
        })),
        tipMinor: confirmation.tipMinor,
        discountMinor: confirmation.discountMinor,
      });

      if (
        !confirmation.allowBudgetOverride &&
        livePricing.totalMinor > params.profile.defaultBudgetMinor
      ) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "INVALIDATED" },
        });
        throw new AppError(
          ERROR_CODES.BUDGET_EXCEEDED,
          422,
          "Order total exceeds your current default budget.",
        );
      }

      const liveHash = computeOrderPayloadHash({
        userId: params.userId,
        restaurantId: cart.restaurant.id,
        items: cart.items.map((i) => ({
          dishId: i.dishId,
          quantity: i.quantity,
          unitPriceMinor: i.dish.priceMinor,
          notes: i.notes,
        })),
        subtotalMinor: livePricing.subtotalMinor,
        taxMinor: livePricing.taxMinor,
        deliveryFeeMinor: livePricing.deliveryFeeMinor,
        tipMinor: livePricing.tipMinor,
        discountMinor: livePricing.discountMinor,
        totalMinor: livePricing.totalMinor,
        deliveryAddress: confirmation.deliveryAddressSnapshot,
        diet: params.profile.diet,
        allergens: params.profile.allergens,
      });

      if (liveHash !== confirmation.payloadHash) {
        await tx.orderConfirmation.update({
          where: { id: confirmation.id },
          data: { status: "INVALIDATED" },
        });
        throw new AppError(
          ERROR_CODES.CONFIRMATION_STATE_MISMATCH,
          409,
          "Prices, items, or profile changed since preview. Please preview your order again.",
        );
      }

      await tx.orderConfirmation.update({
        where: { id: confirmation.id },
        data: { status: "CONSUMED", consumedAt: params.now },
      });

      const order = await tx.order.create({
        data: {
          orderNumber: generateOrderNumber(params.now),
          userId: params.userId,
          restaurantId: cart.restaurant.id,
          orderConfirmationId: confirmation.id,
          status: "PLACED",
          currency: confirmation.currency,
          subtotalMinor: confirmation.subtotalMinor,
          taxMinor: confirmation.taxMinor,
          deliveryFeeMinor: confirmation.deliveryFeeMinor,
          tipMinor: confirmation.tipMinor,
          discountMinor: confirmation.discountMinor,
          totalMinor: confirmation.totalMinor,
          deliveryAddressSnapshot: confirmation.deliveryAddressSnapshot as object,
          clientType: params.clientType,
          placedAt: params.now,
          items: {
            create: cart.items.map((i) => ({
              dishId: i.dish.id,
              dishNameSnapshot: i.dish.name,
              vegTypeSnapshot: i.dish.vegType,
              jainFriendlySnapshot: i.dish.jainFriendly,
              allergensSnapshot: i.dish.allergens,
              unitPriceMinor: i.dish.priceMinor,
              quantity: i.quantity,
              lineTotalMinor: i.dish.priceMinor * i.quantity,
              notes: i.notes,
            })),
          },
          events: {
            create: {
              fromStatus: null,
              toStatus: "PLACED",
              actorType: "USER",
              note: "Order placed after valid preview confirmation.",
              createdAt: params.now,
            },
          },
        },
        include: {
          restaurant: { select: { name: true } },
          items: { orderBy: { dishId: "asc" } },
          events: { orderBy: { createdAt: "asc" } },
        },
      });

      // Clear active cart after successful order creation
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null, version: { increment: 1 } },
      });

      const orderView = this.mapOrderView(order);

      if (params.idempotencyKey) {
        await tx.idempotencyRecord.create({
          data: {
            userId: params.userId,
            operation: "PLACE_ORDER",
            idempotencyKey: params.idempotencyKey,
            requestHash: params.requestHash,
            statusCode: 201,
            responseBody: orderView as unknown as object,
            expiresAt: new Date(params.now.getTime() + 24 * 60 * 60 * 1000),
          },
        });
      }

      await tx.auditLog.create({
        data: {
          correlationId: params.correlationId,
          userId: params.userId,
          clientType: params.clientType,
          action: "ORDER_PLACED",
          resourceType: "ORDER",
          resourceId: order.id,
          outcome: "ALLOWED",
          metadata: {
            orderNumber: order.orderNumber,
            restaurantId: order.restaurantId,
            totalMinor: order.totalMinor,
          },
        },
      });

      return { order: orderView, replayed: false };
    });
  }

  async getOrderById(userId: string, orderId: string): Promise<OrderView | null> {
    const row = await this.prisma.order.findFirst({
      where: { id: orderId, userId },
      include: {
        restaurant: { select: { name: true } },
        items: { orderBy: { dishId: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
      },
    });
    return row ? this.mapOrderView(row) : null;
  }

  async cancelOrder(params: {
    userId: string;
    orderId: string;
    reason?: string;
    correlationId: string;
    now: Date;
  }): Promise<OrderView> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.order.findFirst({
        where: { id: params.orderId, userId: params.userId },
      });
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
      }
      if (!canCancelOrder(existing.status)) {
        throw new AppError(
          ERROR_CODES.ORDER_NOT_CANCELLABLE,
          409,
          `Order in status '${existing.status}' cannot be cancelled.`,
          { status: existing.status },
        );
      }

      const updated = await tx.order.update({
        where: { id: existing.id },
        data: {
          status: "CANCELLED",
          cancelReason: params.reason ?? null,
          cancelledAt: params.now,
          events: {
            create: {
              fromStatus: existing.status,
              toStatus: "CANCELLED",
              actorType: "USER",
              note: params.reason ?? "Cancelled by user.",
              createdAt: params.now,
            },
          },
        },
        include: {
          restaurant: { select: { name: true } },
          items: { orderBy: { dishId: "asc" } },
          events: { orderBy: { createdAt: "asc" } },
        },
      });

      await tx.auditLog.create({
        data: {
          correlationId: params.correlationId,
          userId: params.userId,
          clientType: "WEB",
          action: "ORDER_CANCELLED",
          resourceType: "ORDER",
          resourceId: existing.id,
          outcome: "ALLOWED",
          metadata: { fromStatus: existing.status },
        },
      });

      return this.mapOrderView(updated);
    });
  }

  async advanceOrderStatus(params: {
    orderId: string;
    targetStatus: OrderStatus;
    actorType: string;
    note?: string;
    now: Date;
  }): Promise<OrderView> {
    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.order.findUnique({ where: { id: params.orderId } });
      if (!existing) {
        throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
      }
      assertValidOrderTransition(existing.status, params.targetStatus);

      const updated = await tx.order.update({
        where: { id: existing.id },
        data: {
          status: params.targetStatus,
          ...(params.targetStatus === "CANCELLED" ? { cancelledAt: params.now } : {}),
          events: {
            create: {
              fromStatus: existing.status,
              toStatus: params.targetStatus,
              actorType: params.actorType,
              note: params.note ?? `Status transitioned to ${params.targetStatus}.`,
              createdAt: params.now,
            },
          },
        },
        include: {
          restaurant: { select: { name: true } },
          items: { orderBy: { dishId: "asc" } },
          events: { orderBy: { createdAt: "asc" } },
        },
      });

      return this.mapOrderView(updated);
    });
  }

  async listOrdersByStatuses(statuses: OrderStatus[]) {
    return this.prisma.order.findMany({
      where: { status: { in: statuses } },
      select: { id: true, status: true, updatedAt: true },
    });
  }

  async listOrdersByUser(userId: string, limit = 25): Promise<OrderView[]> {
    const safeLimit = Math.min(Math.max(limit, 1), 50);
    const rows = await this.prisma.order.findMany({
      where: { userId },
      orderBy: { placedAt: "desc" },
      take: safeLimit,
      include: {
        restaurant: { select: { name: true } },
        items: { orderBy: { dishId: "asc" } },
        events: { orderBy: { createdAt: "asc" } },
      },
    });
    return rows.map((row) => this.mapOrderView(row));
  }
}
