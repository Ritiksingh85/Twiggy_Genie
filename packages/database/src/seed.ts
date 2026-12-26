import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient, type UserDiet } from "@prisma/client";
import { DEFAULT_CURRENCY } from "@twiggy/shared";
import { loadAndTransformDataset } from "./dataset-loader.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_DATASET_DIR = path.resolve(__dirname, "../../../data/twiggy_genie_v1");

interface SeedUserSpec {
  email: string;
  fullName: string;
  diet: UserDiet;
  allergens: string[];
  city: string;
  defaultBudgetMinor: number;
  line1: string;
}

/**
 * Synthetic demo/test users clearly separated from dataset records.
 * Passwords are generated randomly or hashed from a non-production placeholder.
 */
const SYNTHETIC_TEST_USERS: SeedUserSpec[] = [
  {
    email: "demo.veg.bengaluru@twiggy.local",
    fullName: "Demo Veg User (Bengaluru)",
    diet: "veg",
    allergens: ["peanut"],
    city: "Bengaluru",
    defaultBudgetMinor: 30_000, // INR 300
    line1: "100 Feet Road, Indiranagar",
  },
  {
    email: "demo.jain.delhi@twiggy.local",
    fullName: "Demo Jain User (Delhi)",
    diet: "jain",
    allergens: ["gluten"],
    city: "Delhi",
    defaultBudgetMinor: 40_000, // INR 400
    line1: "Connaught Place Block B",
  },
  {
    email: "demo.nonveg.chennai@twiggy.local",
    fullName: "Demo Non-Veg User (Chennai)",
    diet: "nonveg",
    allergens: ["shellfish"],
    city: "Chennai",
    defaultBudgetMinor: 60_000, // INR 600
    line1: "Anna Nagar 2nd Avenue",
  },
  {
    email: "demo.office.pune@twiggy.local",
    fullName: "Demo Office User (Pune)",
    diet: "veg",
    allergens: [],
    city: "Pune",
    defaultBudgetMinor: 40_000, // INR 400 (matches Intent 5)
    line1: "Baner High Street",
  },
];

function hashPlaceholderPassword(seed: string): string {
  // Deterministic non-usable placeholder hash for local seed accounts (auth phase replaces with argon2id)
  return `seed_disabled_${crypto.createHash("sha256").update(seed).digest("hex")}`;
}

export async function runSeed(options?: {
  datasetDir?: string;
  seedTestUsers?: boolean;
  prisma?: PrismaClient;
}): Promise<{
  restaurantCount: number;
  dishCount: number;
  intentCount: number;
  suspiciousFlagCount: number;
  sourceChecksum: string;
}> {
  const datasetDir = options?.datasetDir ?? process.env.DATASET_DIR ?? DEFAULT_DATASET_DIR;
  const seedTestUsers =
    options?.seedTestUsers ?? (process.env.SEED_TEST_USERS ?? "true").toLowerCase() === "true";
  const ownsClient = !options?.prisma;
  // Prefer DIRECT_URL (unpooled) for bulk seeding on Neon so DDL/transactions avoid PgBouncer limits
  const seedDatasourceUrl = process.env.DIRECT_URL || process.env.DATABASE_URL;
  const prisma =
    options?.prisma ??
    new PrismaClient(
      seedDatasourceUrl ? { datasources: { db: { url: seedDatasourceUrl } } } : undefined,
    );

  try {
    const dataset = loadAndTransformDataset(datasetDir);

    // 1. Upsert all restaurants first (preserves IDs R001..R120 verbatim)
    await prisma.$transaction(
      dataset.restaurants.map((r) =>
        prisma.restaurant.upsert({
          where: { id: r.id },
          update: {
            name: r.name,
            city: r.city,
            cuisine: r.cuisine,
            description: r.description,
            lat: r.lat,
            lng: r.lng,
            rating: r.rating,
            openHours: r.openHours,
            isOpen: r.isOpen,
            priceBand: r.priceBand,
            hasSuspiciousText: r.hasSuspiciousText,
          },
          create: r,
        }),
      ),
    );

    // 2. Upsert all dishes in batches (preserves IDs D0001..D3000 verbatim; NO deduplication)
    const BATCH_SIZE = 100;
    for (let i = 0; i < dataset.dishes.length; i += BATCH_SIZE) {
      const batch = dataset.dishes.slice(i, i + BATCH_SIZE);
      await prisma.$transaction(
        batch.map((d) =>
          prisma.dish.upsert({
            where: { id: d.id },
            update: {
              restaurantId: d.restaurantId,
              name: d.name,
              vegType: d.vegType,
              jainFriendly: d.jainFriendly,
              spiceLevel: d.spiceLevel,
              allergens: d.allergens,
              priceMinor: d.priceMinor,
              currency: d.currency,
              prepMinutes: d.prepMinutes,
              rating: d.rating,
              isAvailable: d.isAvailable,
              hasSuspiciousText: d.hasSuspiciousText,
            },
            create: d,
          }),
        ),
      );
    }

    // 3. Optionally seed synthetic demo/test users + profiles (idempotent)
    if (seedTestUsers) {
      for (const spec of SYNTHETIC_TEST_USERS) {
        const user = await prisma.user.upsert({
          where: { email: spec.email },
          update: { fullName: spec.fullName },
          create: {
            email: spec.email,
            fullName: spec.fullName,
            passwordHash: hashPlaceholderPassword(spec.email),
            isActive: true,
          },
        });

        await prisma.userProfile.upsert({
          where: { userId: user.id },
          update: {
            diet: spec.diet,
            allergens: spec.allergens,
            city: spec.city,
            defaultBudgetMinor: spec.defaultBudgetMinor,
            currency: DEFAULT_CURRENCY,
            defaultAddress: { line1: spec.line1, city: spec.city },
          },
          create: {
            userId: user.id,
            diet: spec.diet,
            allergens: spec.allergens,
            city: spec.city,
            defaultBudgetMinor: spec.defaultBudgetMinor,
            currency: DEFAULT_CURRENCY,
            defaultAddress: { line1: spec.line1, city: spec.city },
          },
        });
      }
    }

    // 4. Record reproducible import audit run
    await prisma.datasetImportRun.create({
      data: {
        datasetName: dataset.datasetName,
        sourceChecksum: dataset.sourceChecksum,
        restaurantCount: dataset.restaurants.length,
        dishCount: dataset.dishes.length,
        intentCount: dataset.intentCount,
        suspiciousFlagCount: dataset.suspiciousFlagCount,
        status: "COMPLETED",
      },
    });

    return {
      restaurantCount: dataset.restaurants.length,
      dishCount: dataset.dishes.length,
      intentCount: dataset.intentCount,
      suspiciousFlagCount: dataset.suspiciousFlagCount,
      sourceChecksum: dataset.sourceChecksum,
    };
  } finally {
    if (ownsClient) {
      await prisma.$disconnect();
    }
  }
}

const isCliEntry =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isCliEntry) {
  runSeed()
    .then((result) => {
      console.log("Dataset seed completed successfully:", result);
    })
    .catch((err) => {
      console.error("Dataset seed failed:", err);
      process.exit(1);
    });
}
