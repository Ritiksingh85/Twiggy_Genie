import type { OrderStatus } from "@twiggy/shared";
import { getNextLifecycleStatus } from "./order-lifecycle.js";
import type { OrderRepository, OrderView } from "./order.repository.js";

export interface OrderSimulatorOptions {
  orderRepo: OrderRepository;
  intervalMs: number;
  now?: () => Date;
}

/**
 * Configurable demo order-status simulator advancing orders strictly through:
 *   PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
 * Disabled by default unless ENABLE_DEMO_ORDER_PROGRESSION=true.
 */
export class OrderStatusSimulator {
  private timer: NodeJS.Timeout | null = null;
  private running = false;

  constructor(private readonly options: OrderSimulatorOptions) { }

  async advanceOrder(orderId: string, targetStatus?: OrderStatus): Promise<OrderView> {
    const now = this.options.now ? this.options.now() : new Date();
    if (targetStatus) {
      return this.options.orderRepo.advanceOrderStatus({
        orderId,
        targetStatus,
        actorType: "DEMO_DRIVER",
        note: `Simulated transition to ${targetStatus}.`,
        now,
      });
    }

    const candidates = await this.options.orderRepo.listOrdersByStatuses([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
    ]);
    const current = candidates.find((c) => c.id === orderId);
    const next = current ? getNextLifecycleStatus(current.status) : null;
    if (!next) {
      // Delegate to repository to emit accurate 404/409 error
      return this.options.orderRepo.advanceOrderStatus({
        orderId,
        targetStatus: "DELIVERED",
        actorType: "DEMO_DRIVER",
        now,
      });
    }

    return this.options.orderRepo.advanceOrderStatus({
      orderId,
      targetStatus: next,
      actorType: "DEMO_DRIVER",
      note: `Simulated transition from ${current!.status} to ${next}.`,
      now,
    });
  }

  /**
   * Serverless-safe lazy progression: advances an active order strictly one step
   * per `intervalMs` elapsed since its last `updatedAt` timestamp (no background
   * setInterval required on Vercel / serverless hosts).
   */
  async advanceOrderIfDue(order: OrderView, nowInput?: Date): Promise<OrderView> {
    if (
      order.status === "DELIVERED" ||
      order.status === "CANCELLED" ||
      this.options.intervalMs <= 0
    ) {
      return order;
    }

    const now = nowInput ?? (this.options.now ? this.options.now() : new Date());
    const lastMs = Date.parse(order.updatedAt);
    if (!Number.isFinite(lastMs)) return order;

    const stepsDue = Math.floor((now.getTime() - lastMs) / this.options.intervalMs);
    if (stepsDue <= 0) return order;

    let current = order;
    const maxSteps = Math.min(stepsDue, 4);
    for (let i = 0; i < maxSteps; i++) {
      const next = getNextLifecycleStatus(current.status);
      if (!next) break;
      try {
        const stepTime = new Date(
          Math.min(now.getTime(), lastMs + (i + 1) * this.options.intervalMs),
        );
        current = await this.options.orderRepo.advanceOrderStatus({
          orderId: current.id,
          targetStatus: next,
          actorType: "DEMO_DRIVER",
          note: `Auto-simulator advanced order to ${next}.`,
          now: stepTime,
        });
      } catch {
        // Ignore concurrent transition race and return latest view
        break;
      }
    }
    return current;
  }

  async tick(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    let advanced = 0;
    try {
      const orders = await this.options.orderRepo.listOrdersByStatuses([
        "PLACED",
        "ACCEPTED",
        "PREPARING",
        "OUT_FOR_DELIVERY",
      ]);
      const now = this.options.now ? this.options.now() : new Date();
      for (const order of orders) {
        const next = getNextLifecycleStatus(order.status);
        if (!next) continue;
        // Wait at least intervalMs in the current status before auto-advancing
        if (
          order.updatedAt instanceof Date &&
          now.getTime() - order.updatedAt.getTime() < this.options.intervalMs
        ) {
          continue;
        }
        await this.options.orderRepo.advanceOrderStatus({
          orderId: order.id,
          targetStatus: next,
          actorType: "DEMO_DRIVER",
          note: `Auto-simulator advanced order to ${next}.`,
          now,
        });
        console.log(
          JSON.stringify({
            event: "order_status_auto_advanced",
            orderId: order.id,
            fromStatus: order.status,
            toStatus: next,
            timestamp: now.toISOString(),
          }),
        );
        advanced++;
      }
    } finally {
      this.running = false;
    }
    return advanced;
  }

  start(): void {
    if (this.timer) return;
    // Check frequently so each order advances shortly after reaching intervalMs in its current state
    const pollMs = Math.min(this.options.intervalMs, 15_000);
    this.timer = setInterval(() => {
      void this.tick().catch(() => { });
    }, pollMs);
    this.timer.unref?.();
  }

  stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}
