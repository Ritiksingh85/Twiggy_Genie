import {
  ACTIVE_ORDER_LIFECYCLE,
  ALLOWED_ORDER_TRANSITIONS,
  AppError,
  CANCELLABLE_ORDER_STATUSES,
  ERROR_CODES,
  type OrderStatus,
} from "@twiggy/shared";

export function isValidOrderTransition(from: OrderStatus, to: OrderStatus): boolean {
  return ALLOWED_ORDER_TRANSITIONS[from].includes(to);
}

export function assertValidOrderTransition(from: OrderStatus, to: OrderStatus): void {
  if (!isValidOrderTransition(from, to)) {
    throw new AppError(
      ERROR_CODES.INVALID_STATUS_TRANSITION,
      409,
      `Invalid order status transition from '${from}' to '${to}'.`,
      { fromStatus: from, toStatus: to, allowedNext: ALLOWED_ORDER_TRANSITIONS[from] },
    );
  }
}

export function canCancelOrder(status: OrderStatus): boolean {
  return CANCELLABLE_ORDER_STATUSES.includes(status);
}

export function getNextLifecycleStatus(current: OrderStatus): OrderStatus | null {
  const idx = ACTIVE_ORDER_LIFECYCLE.indexOf(
    current as (typeof ACTIVE_ORDER_LIFECYCLE)[number],
  );
  if (idx === -1 || idx >= ACTIVE_ORDER_LIFECYCLE.length - 1) {
    return null;
  }
  return ACTIVE_ORDER_LIFECYCLE[idx + 1] ?? null;
}
