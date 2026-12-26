import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import {
  AddressInputSchema,
  AppError,
  ERROR_CODES,
  HIGH_VALUE_ORDER_THRESHOLD_MINOR,
  ORDER_CONFIRMATION_TTL_SECONDS,
  ORDER_STATUSES,
  normalizeAddressInput,
} from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { createRequireAuth, requireScope } from "../middleware/auth.js";
import type { OrderRepository } from "../commerce/order.repository.js";
import { computeRequestHash } from "../commerce/pricing.js";
import type { OrderStatusSimulator } from "../commerce/order-simulator.js";

const PreviewOrderSchema = z
  .object({
    deliveryAddress: AddressInputSchema.optional(),
    tipMinor: z.number().int().min(0).max(500_000).default(0),
    allowBudgetOverride: z.boolean().default(false),
  })
  .strict();

const PlaceOrderSchema = z
  .object({
    confirmationId: z.string().trim().min(1, "confirmationId is required").max(200),
    confirmHighValue: z.boolean().default(false),
  })
  .strict();

const CancelOrderSchema = z
  .object({
    reason: z.string().trim().max(250).optional(),
  })
  .strict();

const AdvanceStatusSchema = z
  .object({
    targetStatus: z.enum(ORDER_STATUSES).optional(),
  })
  .strict();

export interface OrderRouterDeps {
  orderRepo: OrderRepository;
  authRepo: AuthRepository;
  jwtSecret: string;
  previewTtlSeconds?: number;
  highValueThresholdMinor?: number;
  simulator?: OrderStatusSimulator;
  enableDemoOrderProgression?: boolean;
  now?: () => number;
}

export function createOrderRouter(deps: OrderRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  function currentDate(): Date {
    return new Date(deps.now ? deps.now() : Date.now());
  }

  async function requireProfile(req: Request) {
    const account = await deps.authRepo.findUserById(req.auth!.userId);
    if (!account) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, "User profile not found.");
    }
    return account.profile;
  }

  // POST /api/orders/preview
  router.post(
    "/preview",
    requireAuth,
    requireScope("orders:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = PreviewOrderSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid order preview payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const profile = await requireProfile(req);
        const deliveryAddress = parsed.data.deliveryAddress
          ? normalizeAddressInput(parsed.data.deliveryAddress, profile.city)
          : undefined;

        const preview = await deps.orderRepo.previewOrder({
          userId: req.auth!.userId,
          profile,
          deliveryAddress,
          tipMinor: parsed.data.tipMinor,
          allowBudgetOverride: parsed.data.allowBudgetOverride,
          ttlSeconds: deps.previewTtlSeconds ?? ORDER_CONFIRMATION_TTL_SECONDS,
          highValueThresholdMinor:
            deps.highValueThresholdMinor ?? HIGH_VALUE_ORDER_THRESHOLD_MINOR,
          correlationId: String(res.locals.correlationId ?? ""),
          clientType: req.auth!.tokenType === "eval" ? "MCP_EXTERNAL" : "WEB",
          now: currentDate(),
        });

        res.status(201).json(preview);
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/orders — requires valid, unexpired, unconsumed confirmationId
  router.post(
    "/",
    requireAuth,
    requireScope("orders:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const clientType = req.auth!.tokenType === "eval" ? "MCP_EXTERNAL" : "WEB";
        const correlationId = String(res.locals.correlationId ?? "");

        if (
          !req.body ||
          typeof req.body.confirmationId !== "string" ||
          req.body.confirmationId.trim().length === 0
        ) {
          await deps.authRepo
            .writeAuditLog({
              correlationId,
              userId: req.auth!.userId,
              clientType,
              action: "ORDER_CONFIRMATION_REJECTED",
              resourceType: "ORDER_CONFIRMATION",
              outcome: "BLOCKED",
              errorCode: ERROR_CODES.CONFIRMATION_REQUIRED,
            })
            .catch(() => {});
          throw new AppError(
            ERROR_CODES.CONFIRMATION_REQUIRED,
            400,
            "confirmationId from POST /api/orders/preview is required.",
          );
        }

        const parsed = PlaceOrderSchema.safeParse(req.body);
        if (!parsed.success) {
          await deps.authRepo
            .writeAuditLog({
              correlationId,
              userId: req.auth!.userId,
              clientType,
              action: "ORDER_CONFIRMATION_REJECTED",
              resourceType: "ORDER_CONFIRMATION",
              outcome: "BLOCKED",
              errorCode: ERROR_CODES.VALIDATION_ERROR,
            })
            .catch(() => {});
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid order placement payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const rawIdemp = req.header("idempotency-key");
        const idempotencyKey =
          rawIdemp && rawIdemp.trim().length > 0 && rawIdemp.trim().length <= 128
            ? rawIdemp.trim()
            : undefined;

        const profile = await requireProfile(req);
        try {
          const { order, replayed } = await deps.orderRepo.placeOrder({
            userId: req.auth!.userId,
            profile,
            confirmationId: parsed.data.confirmationId,
            confirmHighValue: parsed.data.confirmHighValue,
            clientType,
            idempotencyKey,
            requestHash: computeRequestHash(parsed.data),
            correlationId,
            now: currentDate(),
          });

          res.status(replayed ? 200 : 201).json(order);
        } catch (orderErr) {
          if (orderErr instanceof AppError) {
            await deps.authRepo
              .writeAuditLog({
                correlationId,
                userId: req.auth!.userId,
                clientType,
                action: "ORDER_CONFIRMATION_REJECTED",
                resourceType: "ORDER_CONFIRMATION",
                outcome: "BLOCKED",
                errorCode: orderErr.code,
              })
              .catch(() => {});
          }
          throw orderErr;
        }
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/orders — list authenticated user's own orders (newest first)
  router.get(
    "/",
    requireAuth,
    requireScope("orders:read"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const rawItems = deps.orderRepo.listOrdersByUser
          ? await deps.orderRepo.listOrdersByUser(req.auth!.userId, 25)
          : [];
        const items =
          deps.enableDemoOrderProgression && deps.simulator
            ? await Promise.all(
                rawItems.map((order) => deps.simulator!.advanceOrderIfDue(order, currentDate())),
              )
            : rawItems;
        res.status(200).json({ items });
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/orders/:id
  router.get(
    "/:id",
    requireAuth,
    requireScope("orders:read"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const idCheck = z.string().uuid().safeParse(req.params.id);
        if (!idCheck.success) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        }
        const found = await deps.orderRepo.getOrderById(req.auth!.userId, idCheck.data);
        if (!found) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        }
        const order =
          deps.enableDemoOrderProgression && deps.simulator
            ? await deps.simulator.advanceOrderIfDue(found, currentDate())
            : found;
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/orders/:id/cancel
  router.post(
    "/:id/cancel",
    requireAuth,
    requireScope("orders:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const idCheck = z.string().uuid().safeParse(req.params.id);
        if (!idCheck.success) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        }
        const parsed = CancelOrderSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid cancel order payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const order = await deps.orderRepo.cancelOrder({
          userId: req.auth!.userId,
          orderId: idCheck.data,
          reason: parsed.data.reason,
          correlationId: String(res.locals.correlationId ?? ""),
          now: currentDate(),
        });
        res.status(200).json(order);
      } catch (err) {
        next(err);
      }
    },
  );

  // Demo-only status simulator endpoint (feature-flagged off by default)
  router.post(
    "/:id/advance-status",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        if (!deps.enableDemoOrderProgression || !deps.simulator) {
          throw new AppError(
            ERROR_CODES.FORBIDDEN,
            403,
            "Order status simulation is disabled in this environment.",
          );
        }
        const idCheck = z.string().uuid().safeParse(req.params.id);
        if (!idCheck.success) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        }
        const owned = await deps.orderRepo.getOrderById(
          req.auth!.userId,
          idCheck.data,
        );
        if (!owned) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Order not found.");
        }

        const parsed = AdvanceStatusSchema.safeParse(req.body ?? {});
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid advance-status payload.",
          );
        }

        const updated = await deps.simulator.advanceOrder(
          owned.id,
          parsed.data.targetStatus,
        );
        res.status(200).json(updated);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
