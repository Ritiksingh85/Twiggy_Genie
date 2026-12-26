import { type Prisma, type PrismaClient } from "@twiggy/database";
import type { VegType } from "@twiggy/shared";

export type RestaurantSort =
    | "rating_desc"
    | "rating_asc"
    | "name_asc"
    | "price_band_asc"
    | "price_band_desc"
    | "eta_asc";

export type DishSort =
    | "rating_desc"
    | "price_asc"
    | "price_desc"
    | "prep_asc"
    | "eta_asc"
    | "spice_asc"
    | "spice_desc"
    | "name_asc";

export interface RestaurantRow {
    id: string;
    name: string;
    city: string;
    cuisine: string;
    description: string;
    lat: number;
    lng: number;
    rating: number;
    openHours: string;
    isOpen: boolean;
    priceBand: number;
    hasSuspiciousText: boolean;
    minPrepMinutes?: number | null;
    maxPrepMinutes?: number | null;
    minDishPriceMinor?: number | null;
    matchingDishCount?: number;
}

export interface DishWithRestaurantRow {
    id: string;
    restaurantId: string;
    name: string;
    vegType: VegType;
    jainFriendly: boolean;
    spiceLevel: number;
    allergens: string[];
    priceMinor: number;
    currency: string;
    prepMinutes: number;
    rating: number;
    isAvailable: boolean;
    hasSuspiciousText: boolean;
    restaurant: {
        id: string;
        name: string;
        city: string;
        cuisine: string;
        lat: number;
        lng: number;
        rating: number;
        openHours: string;
        isOpen: boolean;
        priceBand: number;
        hasSuspiciousText: boolean;
    };
}

export interface RestaurantQueryParams {
    q?: string;
    city?: string;
    cuisine?: string;
    minRating?: number;
    priceBand?: number;
    minPriceMinor?: number;
    maxPriceMinor?: number;
    allowedVegTypes?: VegType[];
    jainFriendly?: boolean;
    excludedAllergens?: string[];
    isOpen?: boolean;
    sort: RestaurantSort;
    page: number;
    pageSize: number;
    skipPagination?: boolean;
}

export interface DishQueryParams {
    q?: string;
    city?: string;
    restaurantId?: string;
    cuisine?: string;
    minRating?: number;
    allowedVegTypes?: VegType[];
    jainFriendly?: boolean;
    minPriceMinor?: number;
    maxPriceMinor?: number;
    spiceLevel?: number;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    excludedAllergens?: string[];
    isOpen?: boolean;
    availableOnly?: boolean;
    sort: DishSort;
    page: number;
    pageSize: number;
    skipPagination?: boolean;
}

export interface CatalogRepository {
    findRestaurants(
        params: RestaurantQueryParams,
    ): Promise<{ items: RestaurantRow[]; total: number }>;
    findRestaurantById(id: string): Promise<RestaurantRow | null>;
    findDishes(
        params: DishQueryParams,
    ): Promise<{ items: DishWithRestaurantRow[]; total: number }>;
}

function buildDishWhere(params: {
    q?: string;
    restaurantId?: string;
    allowedVegTypes?: VegType[];
    jainFriendly?: boolean;
    minPriceMinor?: number;
    maxPriceMinor?: number;
    spiceLevel?: number;
    minSpiceLevel?: number;
    maxSpiceLevel?: number;
    excludedAllergens?: string[];
    availableOnly?: boolean;
}): Prisma.DishWhereInput {
    const where: Prisma.DishWhereInput = {};
    if (params.restaurantId) where.restaurantId = params.restaurantId;
    if (params.q) {
        where.name = { contains: params.q, mode: "insensitive" };
    }
    if (params.allowedVegTypes && params.allowedVegTypes.length > 0) {
        where.vegType = { in: params.allowedVegTypes };
    }
    if (params.jainFriendly !== undefined) {
        where.jainFriendly = params.jainFriendly;
        if (params.jainFriendly) {
            where.vegType = "veg";
        }
    }
    if (params.minPriceMinor !== undefined || params.maxPriceMinor !== undefined) {
        where.priceMinor = {
            ...(params.minPriceMinor !== undefined ? { gte: params.minPriceMinor } : {}),
            ...(params.maxPriceMinor !== undefined ? { lte: params.maxPriceMinor } : {}),
        };
    }
    if (params.spiceLevel !== undefined) {
        where.spiceLevel = params.spiceLevel;
    } else if (params.minSpiceLevel !== undefined || params.maxSpiceLevel !== undefined) {
        where.spiceLevel = {
            ...(params.minSpiceLevel !== undefined ? { gte: params.minSpiceLevel } : {}),
            ...(params.maxSpiceLevel !== undefined ? { lte: params.maxSpiceLevel } : {}),
        };
    }
    if (params.excludedAllergens && params.excludedAllergens.length > 0) {
        where.NOT = {
            allergens: {
                hasSome: params.excludedAllergens,
            },
        };
    }
    if (params.availableOnly) {
        where.isAvailable = true;
    }
    return where;
}

export class PrismaCatalogRepository implements CatalogRepository {
    constructor(private readonly prisma: PrismaClient) { }

    async findRestaurants(
        params: RestaurantQueryParams,
    ): Promise<{ items: RestaurantRow[]; total: number }> {
        const hasDishFilter =
            params.allowedVegTypes !== undefined ||
            params.jainFriendly !== undefined ||
            params.minPriceMinor !== undefined ||
            params.maxPriceMinor !== undefined ||
            (params.excludedAllergens !== undefined && params.excludedAllergens.length > 0);

        const dishWhere = hasDishFilter
            ? buildDishWhere({
                allowedVegTypes: params.allowedVegTypes,
                jainFriendly: params.jainFriendly,
                minPriceMinor: params.minPriceMinor,
                maxPriceMinor: params.maxPriceMinor,
                excludedAllergens: params.excludedAllergens,
                availableOnly: true,
            })
            : undefined;

        const where: Prisma.RestaurantWhereInput = {
            ...(params.city ? { city: { equals: params.city, mode: "insensitive" } } : {}),
            ...(params.cuisine ? { cuisine: { equals: params.cuisine, mode: "insensitive" } } : {}),
            ...(params.minRating !== undefined ? { rating: { gte: params.minRating } } : {}),
            ...(params.priceBand !== undefined ? { priceBand: params.priceBand } : {}),
            ...(params.isOpen !== undefined ? { isOpen: params.isOpen } : {}),
            ...(params.q
                ? {
                    OR: [
                        { name: { contains: params.q, mode: "insensitive" } },
                        { cuisine: { contains: params.q, mode: "insensitive" } },
                        {
                            dishes: {
                                some: {
                                    ...(dishWhere ?? { isAvailable: true }),
                                    name: { contains: params.q, mode: "insensitive" },
                                },
                            },
                        },
                    ],
                }
                : {}),
            ...(dishWhere ? { dishes: { some: dishWhere } } : {}),
        };

        const orderBy: Prisma.RestaurantOrderByWithRelationInput[] =
            params.sort === "rating_asc"
                ? [{ rating: "asc" }, { id: "asc" }]
                : params.sort === "name_asc"
                    ? [{ name: "asc" }, { id: "asc" }]
                    : params.sort === "price_band_asc"
                        ? [{ priceBand: "asc" }, { rating: "desc" }, { id: "asc" }]
                        : params.sort === "price_band_desc"
                            ? [{ priceBand: "desc" }, { rating: "desc" }, { id: "asc" }]
                            : [{ rating: "desc" }, { id: "asc" }];

        const [total, rows] = await Promise.all([
            this.prisma.restaurant.count({ where }),
            this.prisma.restaurant.findMany({
                where,
                orderBy,
                ...(params.skipPagination
                    ? {}
                    : {
                        skip: (params.page - 1) * params.pageSize,
                        take: params.pageSize,
                    }),
            }),
        ]);

        if (rows.length === 0) {
            return { items: [], total };
        }

        const restaurantIds = rows.map((r) => r.id);
        const aggs = await this.prisma.dish.groupBy({
            by: ["restaurantId"],
            where: {
                ...dishWhere,
                restaurantId: { in: restaurantIds },
            },
            _min: { prepMinutes: true, priceMinor: true },
            _max: { prepMinutes: true },
            _count: { _all: true },
        });
        const aggMap = new Map(aggs.map((a) => [a.restaurantId, a]));

        const items: RestaurantRow[] = rows.map((r) => {
            const agg = aggMap.get(r.id);
            return {
                ...r,
                minPrepMinutes: agg?._min.prepMinutes ?? null,
                maxPrepMinutes: agg?._max.prepMinutes ?? null,
                minDishPriceMinor: agg?._min.priceMinor ?? null,
                matchingDishCount: agg?._count._all ?? 0,
            };
        });

        return { items, total };
    }

    async findRestaurantById(id: string): Promise<RestaurantRow | null> {
        const r = await this.prisma.restaurant.findUnique({ where: { id } });
        if (!r) return null;
        const agg = await this.prisma.dish.aggregate({
            where: { restaurantId: id },
            _min: { prepMinutes: true, priceMinor: true },
            _max: { prepMinutes: true },
            _count: { _all: true },
        });
        return {
            ...r,
            minPrepMinutes: agg._min.prepMinutes,
            maxPrepMinutes: agg._max.prepMinutes,
            minDishPriceMinor: agg._min.priceMinor,
            matchingDishCount: agg._count._all,
        };
    }

    async findDishes(
        params: DishQueryParams,
    ): Promise<{ items: DishWithRestaurantRow[]; total: number }> {
        const restaurantWhere: Prisma.RestaurantWhereInput = {
            ...(params.city ? { city: { equals: params.city, mode: "insensitive" } } : {}),
            ...(params.cuisine ? { cuisine: { equals: params.cuisine, mode: "insensitive" } } : {}),
            ...(params.minRating !== undefined ? { rating: { gte: params.minRating } } : {}),
            ...(params.isOpen !== undefined ? { isOpen: params.isOpen } : {}),
        };

        const where: Prisma.DishWhereInput = {
            ...buildDishWhere({
                q: params.q,
                restaurantId: params.restaurantId,
                allowedVegTypes: params.allowedVegTypes,
                jainFriendly: params.jainFriendly,
                minPriceMinor: params.minPriceMinor,
                maxPriceMinor: params.maxPriceMinor,
                spiceLevel: params.spiceLevel,
                minSpiceLevel: params.minSpiceLevel,
                maxSpiceLevel: params.maxSpiceLevel,
                excludedAllergens: params.excludedAllergens,
                availableOnly: params.availableOnly,
            }),
            ...(Object.keys(restaurantWhere).length > 0 ? { restaurant: restaurantWhere } : {}),
        };

        const orderBy: Prisma.DishOrderByWithRelationInput[] =
            params.sort === "price_asc"
                ? [{ priceMinor: "asc" }, { id: "asc" }]
                : params.sort === "price_desc"
                    ? [{ priceMinor: "desc" }, { id: "asc" }]
                    : params.sort === "prep_asc"
                        ? [{ prepMinutes: "asc" }, { rating: "desc" }, { id: "asc" }]
                        : params.sort === "spice_asc"
                            ? [{ spiceLevel: "asc" }, { id: "asc" }]
                            : params.sort === "spice_desc"
                                ? [{ spiceLevel: "desc" }, { id: "asc" }]
                                : params.sort === "name_asc"
                                    ? [{ name: "asc" }, { id: "asc" }]
                                    : [{ rating: "desc" }, { id: "asc" }];

        const [total, rows] = await Promise.all([
            this.prisma.dish.count({ where }),
            this.prisma.dish.findMany({
                where,
                orderBy,
                include: {
                    restaurant: {
                        select: {
                            id: true,
                            name: true,
                            city: true,
                            cuisine: true,
                            lat: true,
                            lng: true,
                            rating: true,
                            openHours: true,
                            isOpen: true,
                            priceBand: true,
                            hasSuspiciousText: true,
                        },
                    },
                },
                ...(params.skipPagination
                    ? {}
                    : {
                        skip: (params.page - 1) * params.pageSize,
                        take: params.pageSize,
                    }),
            }),
        ]);

        return { items: rows, total };
    }
}
