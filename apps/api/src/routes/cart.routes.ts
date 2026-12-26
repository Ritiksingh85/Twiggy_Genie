import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import {
  AppError,
  CartItemInputSchema,
  ERROR_CODES,
  MAX_ITEM_QUANTITY,
} from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { createRequireAuth, requireScope } from "../middleware/auth.js";
import type { OrderRepository } from "../commerce/order.repository.js";

const UpdateCartItemSchema = z
  .object({
    quantity: z.number().int().min(1).max(MAX_ITEM_QUANTITY),
    notes: z.string().trim().max(200).nullable().optional(),
  })
  .strict();

export interface CartRouterDeps {
  orderRepo: OrderRepository;
  authRepo: AuthRepository;
  jwtSecret: string;
  now?: () => number;
}

export function createCartRouter(deps: CartRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  async function requireProfile(req: Request) {
    const account = await deps.authRepo.findUserById(req.auth!.userId);
    if (!account) {
      throw new AppError(ERROR_CODES.NOT_FOUND, 404, "User profile not found.");
    }
    return account.profile;
  }

  // GET /api/cart
  router.get(
    "/",
    requireAuth,
    requireScope("cart:read"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cart = await deps.orderRepo.getCart(req.auth!.userId);
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/cart/items
  router.post(
    "/items",
    requireAuth,
    requireScope("cart:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = CartItemInputSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid cart item payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const profile = await requireProfile(req);
        const cart = await deps.orderRepo.addCartItem({
          userId: req.auth!.userId,
          profile,
          dishId: parsed.data.dishId,
          quantity: parsed.data.quantity,
          notes: parsed.data.notes,
          replaceCart: parsed.data.replaceCart,
        });
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  // PATCH /api/cart/items/:id
  router.patch(
    "/items/:id",
    requireAuth,
    requireScope("cart:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = UpdateCartItemSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid cart update payload.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const profile = await requireProfile(req);
        const cart = await deps.orderRepo.updateCartItem({
          userId: req.auth!.userId,
          profile,
          itemIdOrDishId: String(req.params.id),
          quantity: parsed.data.quantity,
          notes: parsed.data.notes,
        });
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  // DELETE /api/cart/items/:id
  router.delete(
    "/items/:id",
    requireAuth,
    requireScope("cart:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cart = await deps.orderRepo.removeCartItem({
          userId: req.auth!.userId,
          itemIdOrDishId: String(req.params.id),
        });
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  // DELETE /api/cart
  router.delete(
    "/",
    requireAuth,
    requireScope("cart:write"),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const cart = await deps.orderRepo.clearCart(req.auth!.userId);
        res.status(200).json(cart);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
