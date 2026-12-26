import crypto from "node:crypto";
import { DEFAULT_CURRENCY, HIGH_VALUE_ORDER_THRESHOLD_MINOR } from "@twiggy/shared";

/**
 * Platform pricing configuration (explicit assumptions, NOT dataset fields).
 * All calculations use integer minor units (INR paise) to avoid float drift.
 */
export const DEFAULT_TAX_RATE = 0.05; // 5% GST
export const DEFAULT_DELIVERY_FEE_MINOR = 3_000; // INR 30.00

export interface PricingLineInput {
  dishId: string;
  unitPriceMinor: number;
  quantity: number;
}

export interface ComputedPricing {
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  deliveryFeeMinor: number;
  tipMinor: number;
  discountMinor: number;
  totalMinor: number;
  requiresHighValueConfirmation: boolean;
}

export function computeOrderPricing(params: {
  items: PricingLineInput[];
  tipMinor?: number;
  discountMinor?: number;
  currency?: string;
  highValueThresholdMinor?: number;
  taxRate?: number;
  deliveryFeeMinor?: number;
}): ComputedPricing {
  const subtotalMinor = params.items.reduce(
    (sum, item) => sum + item.unitPriceMinor * item.quantity,
    0,
  );
  const taxRate = params.taxRate ?? DEFAULT_TAX_RATE;
  const taxMinor = Math.round(subtotalMinor * taxRate);
  const deliveryFeeMinor =
    subtotalMinor > 0 ? (params.deliveryFeeMinor ?? DEFAULT_DELIVERY_FEE_MINOR) : 0;
  const tipMinor = Math.max(0, Math.trunc(params.tipMinor ?? 0));
  const discountMinor = Math.max(0, Math.min(subtotalMinor, Math.trunc(params.discountMinor ?? 0)));
  const totalMinor = subtotalMinor + taxMinor + deliveryFeeMinor + tipMinor - discountMinor;
  const threshold = params.highValueThresholdMinor ?? HIGH_VALUE_ORDER_THRESHOLD_MINOR;

  return {
    currency: params.currency ?? DEFAULT_CURRENCY,
    subtotalMinor,
    taxMinor,
    deliveryFeeMinor,
    tipMinor,
    discountMinor,
    totalMinor,
    requiresHighValueConfirmation: totalMinor > threshold,
  };
}

export function generateConfirmationId(): string {
  return `twg_cfm_${crypto.randomBytes(24).toString("base64url")}`;
}

export function generateOrderNumber(now: Date = new Date()): string {
  const year = now.getUTCFullYear();
  const suffix = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `TWG-${year}-${suffix}`;
}

/**
 * Deterministic SHA-256 hash binding an order confirmation to exact cart items,
 * unit prices, totals, delivery address, restaurant, and user policy snapshot.
 */
export function computeOrderPayloadHash(payload: {
  userId: string;
  restaurantId: string;
  items: Array<{ dishId: string; quantity: number; unitPriceMinor: number; notes: string | null }>;
  subtotalMinor: number;
  taxMinor: number;
  deliveryFeeMinor: number;
  tipMinor: number;
  discountMinor: number;
  totalMinor: number;
  deliveryAddress: unknown;
  diet: string;
  allergens: string[];
}): string {
  const canonical = {
    userId: payload.userId,
    restaurantId: payload.restaurantId,
    items: [...payload.items]
      .map((i) => ({
        dishId: i.dishId,
        quantity: i.quantity,
        unitPriceMinor: i.unitPriceMinor,
        notes: i.notes ?? null,
      }))
      .sort((a, b) => a.dishId.localeCompare(b.dishId)),
    subtotalMinor: payload.subtotalMinor,
    taxMinor: payload.taxMinor,
    deliveryFeeMinor: payload.deliveryFeeMinor,
    tipMinor: payload.tipMinor,
    discountMinor: payload.discountMinor,
    totalMinor: payload.totalMinor,
    deliveryAddress: payload.deliveryAddress,
    diet: payload.diet,
    allergens: [...payload.allergens].sort(),
  };
  return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

export function computeRequestHash(body: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(body ?? {})).digest("hex");
}
