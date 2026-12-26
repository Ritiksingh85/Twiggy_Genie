import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import {
  AppError,
  ERROR_CODES,
  RestaurantIdSchema,
  UserDietInputSchema,
  normalizeAllergens,
  rupeesToPaise,
} from "@twiggy/shared";
import type { AuthRepository, ProfileRecord } from "../auth/repository.js";
import { createOptionalAuth } from "../middleware/auth.js";
import type {
  CatalogRepository,
  DishSort,
  DishWithRestaurantRow,
  RestaurantRow,
  RestaurantSort,
} from "../commerce/catalog.repository.js";
import {
  calculateDeliveryEtaMinutes,
  calculateTravelEstimate,
} from "../commerce/eta.js";
import {
  dishMatchesDiet,
  getAllowedVegTypes,
  getDishAllergenCaveats,
  resolveEffectiveAllergens,
  resolveEffectiveDiet,
} from "../commerce/policy.js";

const BooleanQuerySchema = z
  .enum(["true", "false"])
  .transform((v) => v === "true");

const RestaurantListQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    cuisine: z.string().trim().min(1).max(80).optional(),
    diet: UserDietInputSchema.optional(),
    jainFriendly: BooleanQuerySchema.optional(),
    minPrice: z.coerce.number().int().min(0).max(100_000).optional(),
    maxPrice: z.coerce.number().int().min(0).max(100_000).optional(),
    maxBudget: z.coerce.number().int().positive().max(100_000).optional(),
    priceBand: z.coerce.number().int().min(1).max(4).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    excludeAllergens: z.string().trim().max(300).optional(),
    isOpen: BooleanQuerySchema.optional(),
    openOnly: BooleanQuerySchema.optional(),
    maxEtaMinutes: z.coerce.number().int().min(1).max(240).optional(),
    userLat: z.coerce.number().min(-90).max(90).optional(),
    userLng: z.coerce.number().min(-180).max(180).optional(),
    sort: z
      .enum([
        "rating_desc",
        "rating_asc",
        "name_asc",
        "price_band_asc",
        "price_band_desc",
        "eta_asc",
      ])
      .default("rating_desc"),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .refine(
    (q) =>
      q.minPrice === undefined ||
      q.maxPrice === undefined ||
      q.minPrice <= q.maxPrice,
    { message: "minPrice cannot exceed maxPrice" },
  );

const DishSearchQuerySchema = z
  .object({
    q: z.string().trim().min(1).max(100).optional(),
    city: z.string().trim().min(1).max(80).optional(),
    restaurantId: RestaurantIdSchema.optional(),
    cuisine: z.string().trim().min(1).max(80).optional(),
    diet: UserDietInputSchema.optional(),
    jainFriendly: BooleanQuerySchema.optional(),
    minPrice: z.coerce.number().int().min(0).max(100_000).optional(),
    maxPrice: z.coerce.number().int().min(0).max(100_000).optional(),
    maxBudget: z.coerce.number().int().positive().max(100_000).optional(),
    minRating: z.coerce.number().min(0).max(5).optional(),
    spiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    minSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    maxSpiceLevel: z.coerce.number().int().min(0).max(5).optional(),
    excludeAllergens: z.string().trim().max(300).optional(),
    isOpen: BooleanQuerySchema.optional(),
    openOnly: BooleanQuerySchema.optional(),
    maxEtaMinutes: z.coerce.number().int().min(1).max(240).optional(),
    userLat: z.coerce.number().min(-90).max(90).optional(),
    userLng: z.coerce.number().min(-180).max(180).optional(),
    sort: z
      .enum([
        "rating_desc",
        "price_asc",
        "price_desc",
        "prep_asc",
        "eta_asc",
        "spice_asc",
        "spice_desc",
        "name_asc",
      ])
      .default("rating_desc"),
    page: z.coerce.number().int().min(1).default(1),
    pageSize: z.coerce.number().int().min(1).max(50).default(20),
  })
  .strict()
  .refine(
    (q) =>
      q.minPrice === undefined ||
      q.maxPrice === undefined ||
      q.minPrice <= q.maxPrice,
    { message: "minPrice cannot exceed maxPrice" },
  )
  .refine(
    (q) =>
      q.minSpiceLevel === undefined ||
      q.maxSpiceLevel === undefined ||
      q.minSpiceLevel <= q.maxSpiceLevel,
    { message: "minSpiceLevel cannot exceed maxSpiceLevel" },
  );

function parseAllergenCsv(raw?: string): string[] {
  if (!raw) return [];
  return normalizeAllergens(raw.split(","));
}

function resolveMaxPriceMinor(params: {
  maxPrice?: number;
  maxBudget?: number;
}): number | undefined {
  const candidates: number[] = [];
  if (params.maxPrice !== undefined) candidates.push(rupeesToPaise(params.maxPrice));
  if (params.maxBudget !== undefined) candidates.push(rupeesToPaise(params.maxBudget));
  if (candidates.length === 0) return undefined;
  return Math.min(...candidates);
}

function serializeRestaurant(
  r: RestaurantRow,
  userLat?: number,
  userLng?: number,
  profile?: ProfileRecord | null,
) {
  const travel = calculateTravelEstimate({
    restaurantLat: r.lat,
    restaurantLng: r.lng,
    restaurantCity: r.city,
    userLat,
    userLng,
    profileAddress: profile?.defaultAddress,
  });
  const minPrep = r.minPrepMinutes ?? null;
  const maxPrep = r.maxPrepMinutes ?? null;

  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    descriptionTrustLevel: "untrusted_vendor_data" as const,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.openHours,
    isOpen: r.isOpen,
    isOrderable: r.isOpen,
    ...(r.isOpen ? {} : { unavailableReason: "RESTAURANT_CLOSED" }),
    priceBand: r.priceBand,
    minDishPrice: r.minDishPriceMinor != null ? Math.round(r.minDishPriceMinor / 100) : null,
    minDishPriceMinor: r.minDishPriceMinor ?? null,
    matchingDishCount: r.matchingDishCount ?? 0,
    deliveryEstimate: {
      distanceKm: travel.distanceKm,
      travelMinutes: travel.travelMinutes,
      basis: travel.basis,
      minEtaMinutes: minPrep != null ? calculateDeliveryEtaMinutes(minPrep, travel.travelMinutes) : null,
      maxEtaMinutes: maxPrep != null ? calculateDeliveryEtaMinutes(maxPrep, travel.travelMinutes) : null,
    },
  };
}

function serializeDish(
  d: DishWithRestaurantRow,
  profile: ProfileRecord | null,
  userLat?: number,
  userLng?: number,
) {
  const travel = calculateTravelEstimate({
    restaurantLat: d.restaurant.lat,
    restaurantLng: d.restaurant.lng,
    restaurantCity: d.restaurant.city,
    userLat,
    userLng,
    profileAddress: profile?.defaultAddress,
  });
  const etaMinutes = calculateDeliveryEtaMinutes(d.prepMinutes, travel.travelMinutes);
  const isOrderable = d.restaurant.isOpen && d.isAvailable;
  const caveats = getDishAllergenCaveats(d);

  const profileDietMatches = profile ? dishMatchesDiet(d, profile.diet) : true;
  const withinProfileBudget = profile ? d.priceMinor <= profile.defaultBudgetMinor : true;

  return {
    id: d.id,
    restaurantId: d.restaurantId,
    restaurantName: d.restaurant.name,
    restaurantCity: d.restaurant.city,
    restaurantCuisine: d.restaurant.cuisine,
    restaurantRating: d.restaurant.rating,
    restaurantIsOpen: d.restaurant.isOpen,
    name: d.name,
    vegType: d.vegType,
    jainFriendly: d.jainFriendly,
    spiceLevel: d.spiceLevel,
    allergens: d.allergens,
    allergenTaxonomyComplete: caveats.length === 0,
    ...(caveats.length > 0 ? { allergenCaveats: caveats } : {}),
    price: Number((d.priceMinor / 100).toFixed(2)),
    priceMinor: d.priceMinor,
    currency: d.currency,
    prepMinutes: d.prepMinutes,
    rating: d.rating,
    isAvailable: d.isAvailable,
    isOrderable,
    ...(!d.restaurant.isOpen
      ? { unavailableReason: "RESTAURANT_CLOSED" }
      : !d.isAvailable
        ? { unavailableReason: "DISH_UNAVAILABLE" }
        : {}),
    deliveryEstimate: {
      distanceKm: travel.distanceKm,
      travelMinutes: travel.travelMinutes,
      basis: travel.basis,
      etaMinutes,
    },
    ...(profile
      ? {
          policyFlags: {
            matchesProfileDiet: profileDietMatches,
            withinProfileBudget,
          },
        }
      : {}),
  };
}

export interface CatalogRouterDeps {
  catalogRepo: CatalogRepository;
  authRepo?: AuthRepository;
  jwtSecret?: string;
  now?: () => number;
}

export function createCatalogRouter(deps: CatalogRouterDeps): Router {
  const router = Router();
  const optionalAuth =
    deps.authRepo && deps.jwtSecret
      ? createOptionalAuth({
          jwtSecret: deps.jwtSecret,
          authRepo: deps.authRepo,
          now: deps.now,
        })
      : (_req: Request, _res: Response, next: NextFunction) => next();

  async function loadUserProfile(req: Request): Promise<ProfileRecord | null> {
    if (!req.auth || !deps.authRepo) return null;
    const account = await deps.authRepo.findUserById(req.auth.userId);
    return account?.profile ?? null;
  }

  // GET /api/restaurants
  router.get(
    "/restaurants",
    optionalAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = RestaurantListQuerySchema.safeParse(req.query);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid restaurant search query.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const q = parsed.data;
        const profile = await loadUserProfile(req);

        const effectiveCity =
          q.city?.toLowerCase() === "all" ? undefined : (q.city ?? profile?.city);
        const effectiveDiet = resolveEffectiveDiet(profile?.diet, q.diet);
        const allowedVegTypes = effectiveDiet ? getAllowedVegTypes(effectiveDiet) : undefined;
        const jainFriendly = effectiveDiet === "jain" ? true : q.jainFriendly;
        const allergenPolicy = resolveEffectiveAllergens(
          profile?.allergens,
          parseAllergenCsv(q.excludeAllergens),
        );
        const minPriceMinor = q.minPrice !== undefined ? rupeesToPaise(q.minPrice) : undefined;
        const maxPriceMinor = resolveMaxPriceMinor({
          maxPrice: q.maxPrice,
          maxBudget: q.maxBudget,
        });
        const effectiveIsOpen = q.openOnly ? true : q.isOpen;

        if (allergenPolicy.hasUnknownAllergenGap) {
          res.status(200).json({
            items: [],
            pagination: { page: q.page, pageSize: q.pageSize, total: 0, totalPages: 0 },
            appliedFilters: {
              city: effectiveCity ?? null,
              diet: effectiveDiet ?? null,
              jainFriendly: jainFriendly ?? null,
              excludedAllergens: allergenPolicy.excludedAllergens,
              isOpen: effectiveIsOpen ?? null,
              sort: q.sort,
            },
            allergenSafetyStatus: "unknown_allergen_data",
            warnings: allergenPolicy.warnings,
          });
          return;
        }

        const needsPostFilterOrEtaSort = q.maxEtaMinutes !== undefined || q.sort === "eta_asc";
        const { items, total } = await deps.catalogRepo.findRestaurants({
          q: q.q,
          city: effectiveCity,
          cuisine: q.cuisine,
          minRating: q.minRating,
          priceBand: q.priceBand,
          minPriceMinor,
          maxPriceMinor,
          allowedVegTypes,
          jainFriendly,
          excludedAllergens: allergenPolicy.trackedExcludedAllergens,
          isOpen: effectiveIsOpen,
          sort: q.sort as RestaurantSort,
          page: q.page,
          pageSize: q.pageSize,
          skipPagination: needsPostFilterOrEtaSort,
        });

        let serialized = items.map((r) => serializeRestaurant(r, q.userLat, q.userLng, profile));

        if (q.maxEtaMinutes !== undefined) {
          serialized = serialized.filter(
            (r) =>
              r.deliveryEstimate.minEtaMinutes !== null &&
              r.deliveryEstimate.minEtaMinutes <= q.maxEtaMinutes!,
          );
        }

        let finalTotal = total;
        if (needsPostFilterOrEtaSort) {
          if (q.sort === "eta_asc") {
            serialized.sort((a, b) => {
              const etaA = a.deliveryEstimate.minEtaMinutes ?? Number.MAX_SAFE_INTEGER;
              const etaB = b.deliveryEstimate.minEtaMinutes ?? Number.MAX_SAFE_INTEGER;
              if (etaA !== etaB) return etaA - etaB;
              return a.id.localeCompare(b.id);
            });
          }
          finalTotal = serialized.length;
          const start = (q.page - 1) * q.pageSize;
          serialized = serialized.slice(start, start + q.pageSize);
        }

        res.status(200).json({
          items: serialized,
          pagination: {
            page: q.page,
            pageSize: q.pageSize,
            total: finalTotal,
            totalPages: Math.ceil(finalTotal / q.pageSize),
          },
          appliedFilters: {
            city: effectiveCity ?? null,
            cuisine: q.cuisine ?? null,
            diet: effectiveDiet ?? null,
            jainFriendly: jainFriendly ?? null,
            excludedAllergens: allergenPolicy.excludedAllergens,
            isOpen: effectiveIsOpen ?? null,
            maxPriceMinor: maxPriceMinor ?? null,
            maxEtaMinutes: q.maxEtaMinutes ?? null,
            sort: q.sort,
          },
          allergenSafetyStatus: "dataset_taxonomy_checked",
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/restaurants/:id
  router.get(
    "/restaurants/:id",
    optionalAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const idParsed = RestaurantIdSchema.safeParse(req.params.id);
        if (!idParsed.success) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Restaurant not found.");
        }

        const restaurant = await deps.catalogRepo.findRestaurantById(idParsed.data);
        if (!restaurant) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Restaurant not found.");
        }

        const profile = await loadUserProfile(req);
        res.status(200).json(serializeRestaurant(restaurant, undefined, undefined, profile));
      } catch (err) {
        next(err);
      }
    },
  );

  async function handleDishQuery(
    req: Request,
    res: Response,
    next: NextFunction,
    fixedRestaurantId?: string,
  ) {
    try {
      const parsed = DishSearchQuerySchema.safeParse(req.query);
      if (!parsed.success) {
        throw new AppError(
          ERROR_CODES.VALIDATION_ERROR,
          400,
          "Invalid dish search query.",
          parsed.error.flatten().fieldErrors,
        );
      }

      const q = parsed.data;
      const profile = await loadUserProfile(req);
      let restaurantHeader: ReturnType<typeof serializeRestaurant> | undefined;

      if (fixedRestaurantId) {
        const idParsed = RestaurantIdSchema.safeParse(fixedRestaurantId);
        if (!idParsed.success) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Restaurant not found.");
        }
        const rest = await deps.catalogRepo.findRestaurantById(idParsed.data);
        if (!rest) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Restaurant not found.");
        }
        restaurantHeader = serializeRestaurant(rest, q.userLat, q.userLng, profile);
      }

      const effectiveCity = fixedRestaurantId
        ? undefined
        : q.city?.toLowerCase() === "all"
          ? undefined
          : (q.city ?? profile?.city);
      const effectiveDiet = resolveEffectiveDiet(profile?.diet, q.diet);
      const allowedVegTypes = effectiveDiet ? getAllowedVegTypes(effectiveDiet) : undefined;
      const jainFriendly = effectiveDiet === "jain" ? true : q.jainFriendly;
      const allergenPolicy = resolveEffectiveAllergens(
        profile?.allergens,
        parseAllergenCsv(q.excludeAllergens),
      );
      const minPriceMinor = q.minPrice !== undefined ? rupeesToPaise(q.minPrice) : undefined;
      const maxPriceMinor = resolveMaxPriceMinor({
        maxPrice: q.maxPrice,
        maxBudget: q.maxBudget,
      });
      const effectiveIsOpen = fixedRestaurantId ? undefined : q.openOnly ? true : q.isOpen;

      if (allergenPolicy.hasUnknownAllergenGap) {
        res.status(200).json({
          ...(restaurantHeader ? { restaurant: restaurantHeader } : {}),
          items: [],
          pagination: { page: q.page, pageSize: q.pageSize, total: 0, totalPages: 0 },
          appliedFilters: {
            city: effectiveCity ?? null,
            diet: effectiveDiet ?? null,
            jainFriendly: jainFriendly ?? null,
            excludedAllergens: allergenPolicy.excludedAllergens,
            maxPriceMinor: maxPriceMinor ?? null,
            maxEtaMinutes: q.maxEtaMinutes ?? null,
            sort: q.sort,
          },
          allergenSafetyStatus: "unknown_allergen_data",
          warnings: allergenPolicy.warnings,
        });
        return;
      }

      const needsEtaPostStep = q.maxEtaMinutes !== undefined || q.sort === "eta_asc";
      const { items, total } = await deps.catalogRepo.findDishes({
        q: q.q,
        city: effectiveCity,
        restaurantId: fixedRestaurantId ?? q.restaurantId,
        cuisine: q.cuisine,
        minRating: q.minRating,
        allowedVegTypes,
        jainFriendly,
        minPriceMinor,
        maxPriceMinor,
        spiceLevel: q.spiceLevel,
        minSpiceLevel: q.minSpiceLevel,
        maxSpiceLevel: q.maxSpiceLevel,
        excludedAllergens: allergenPolicy.trackedExcludedAllergens,
        isOpen: effectiveIsOpen,
        availableOnly: true,
        sort: q.sort as DishSort,
        page: q.page,
        pageSize: q.pageSize,
        skipPagination: needsEtaPostStep,
      });

      let serialized = items.map((d) => serializeDish(d, profile, q.userLat, q.userLng));

      if (q.maxEtaMinutes !== undefined) {
        serialized = serialized.filter(
          (d) => d.deliveryEstimate.etaMinutes <= q.maxEtaMinutes!,
        );
      }

      let finalTotal = total;
      if (needsEtaPostStep) {
        if (q.sort === "eta_asc") {
          serialized.sort((a, b) => {
            if (a.deliveryEstimate.etaMinutes !== b.deliveryEstimate.etaMinutes) {
              return a.deliveryEstimate.etaMinutes - b.deliveryEstimate.etaMinutes;
            }
            return a.id.localeCompare(b.id);
          });
        }
        finalTotal = serialized.length;
        const start = (q.page - 1) * q.pageSize;
        serialized = serialized.slice(start, start + q.pageSize);
      }

      res.status(200).json({
        ...(restaurantHeader ? { restaurant: restaurantHeader } : {}),
        items: serialized,
        pagination: {
          page: q.page,
          pageSize: q.pageSize,
          total: finalTotal,
          totalPages: Math.ceil(finalTotal / q.pageSize),
        },
        appliedFilters: {
          city: effectiveCity ?? null,
          cuisine: q.cuisine ?? null,
          diet: effectiveDiet ?? null,
          jainFriendly: jainFriendly ?? null,
          excludedAllergens: allergenPolicy.excludedAllergens,
          minPriceMinor: minPriceMinor ?? null,
          maxPriceMinor: maxPriceMinor ?? null,
          spiceLevel: q.spiceLevel ?? null,
          minSpiceLevel: q.minSpiceLevel ?? null,
          maxSpiceLevel: q.maxSpiceLevel ?? null,
          maxEtaMinutes: q.maxEtaMinutes ?? null,
          isOpen: effectiveIsOpen ?? null,
          sort: q.sort,
        },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      });
    } catch (err) {
      next(err);
    }
  }

  // GET /api/restaurants/:id/menu
  router.get(
    "/restaurants/:id/menu",
    optionalAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void handleDishQuery(req, res, next, String(req.params.id));
    },
  );

  // GET /api/dishes
  router.get(
    "/dishes",
    optionalAuth,
    (req: Request, res: Response, next: NextFunction) => {
      void handleDishQuery(req, res, next);
    },
  );

  return router;
}
