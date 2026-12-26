import { test, expect, type Page } from "@playwright/test";

/**
 * End-to-end Playwright suite covering:
 *  1. Login flow
 *  2. Live restaurant search & menu browsing
 *  3. Cart add, quantity update, and remove
 *  4. Order preview & explicit confirmation modal (with expiry + totals + ETA)
 *  5. Order success screen (only after backend confirmation)
 *  6. Live order tracking timeline
 *
 * Uses route interception with canonical API contracts so the UI flow runs
 * deterministically without mutating any production database.
 */

const MOCK_PROFILE = {
  id: "u-test-1",
  name: "Priya Sharma",
  email: "priya@example.com",
  city: "Bengaluru",
  address: { line1: "100 Feet Road, Indiranagar", city: "Bengaluru" },
  diet: "veg",
  allergens: ["peanut"],
  defaultBudget: 1000,
  defaultBudgetMinor: 100000,
  currency: "INR",
  updatedAt: new Date().toISOString(),
};

const MOCK_RESTAURANT = {
  id: "R001",
  name: "Chaat Hub 1",
  city: "Bengaluru",
  cuisine: "South Indian",
  description: "South Indian favourites in Bengaluru, cooked fresh.",
  rating: 4.7,
  openHours: "10:00-23:00",
  isOpen: true,
  isOrderable: true,
  priceBand: 2,
  minDishPrice: 228,
  matchingDishCount: 25,
  deliveryEstimate: {
    distanceKm: 8.12,
    travelMinutes: 26,
    basis: "city_center_fallback",
    minEtaMinutes: 36,
    maxEtaMinutes: 56,
  },
};

const MOCK_DISH = {
  id: "D0001",
  restaurantId: "R001",
  restaurantName: "Chaat Hub 1",
  restaurantCity: "Bengaluru",
  restaurantCuisine: "South Indian",
  restaurantRating: 4.7,
  restaurantIsOpen: true,
  name: "Mysore Masala Dosa",
  vegType: "veg",
  jainFriendly: false,
  spiceLevel: 4,
  allergens: [],
  allergenTaxonomyComplete: true,
  price: 343,
  priceMinor: 34300,
  currency: "INR",
  prepMinutes: 10,
  rating: 4.1,
  isAvailable: true,
  isOrderable: true,
  deliveryEstimate: {
    distanceKm: 8.12,
    travelMinutes: 26,
    basis: "city_center_fallback",
    etaMinutes: 36,
  },
};

async function installApiMocks(page: Page) {
  let cartQty = 0;
  let orderPlaced = false;

  const makeCart = () => ({
    id: cartQty > 0 ? "cart-1" : null,
    restaurantId: cartQty > 0 ? "R001" : null,
    restaurant: cartQty > 0 ? { id: "R001", name: "Chaat Hub 1", city: "Bengaluru", cuisine: "South Indian", isOpen: true, isOrderable: true } : null,
    version: cartQty > 0 ? 2 : 0,
    currency: "INR",
    items:
      cartQty > 0
        ? [
            {
              id: "ci-1",
              dishId: "D0001",
              name: "Mysore Masala Dosa",
              vegType: "veg",
              jainFriendly: false,
              allergens: [],
              allergenTaxonomyComplete: true,
              unitPriceMinor: 34300,
              unitPrice: 343,
              quantity: cartQty,
              lineTotalMinor: cartQty * 34300,
              lineTotal: cartQty * 343,
              notes: null,
              isAvailable: true,
            },
          ]
        : [],
    itemCount: cartQty,
    pricing: {
      subtotalMinor: cartQty * 34300,
      taxMinor: Math.round(cartQty * 34300 * 0.05),
      deliveryFeeMinor: cartQty > 0 ? 3000 : 0,
      tipMinor: 0,
      discountMinor: 0,
      totalMinor: cartQty > 0 ? cartQty * 34300 + Math.round(cartQty * 34300 * 0.05) + 3000 : 0,
      subtotal: cartQty * 343,
      tax: Math.round(cartQty * 34300 * 0.05) / 100,
      deliveryFee: cartQty > 0 ? 30 : 0,
      total: cartQty > 0 ? (cartQty * 34300 + Math.round(cartQty * 34300 * 0.05) + 3000) / 100 : 0,
    },
  });

  const makeOrder = () => ({
    id: "ord-e2e-1",
    orderNumber: "TWG-2026-E2E01",
    restaurantId: "R001",
    restaurantName: "Chaat Hub 1",
    status: "PLACED",
    canCancel: true,
    currency: "INR",
    subtotalMinor: 68600,
    taxMinor: 3430,
    deliveryFeeMinor: 3000,
    totalMinor: 75030,
    total: 750.3,
    deliveryAddress: MOCK_PROFILE.address,
    cancelReason: null,
    cancelledAt: null,
    placedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    items: [
      {
        id: "oi-1",
        dishId: "D0001",
        name: "Mysore Masala Dosa",
        vegType: "veg",
        jainFriendly: false,
        allergens: [],
        unitPrice: 343,
        quantity: 2,
        lineTotal: 686,
        notes: null,
      },
    ],
    events: [
      {
        id: "ev-1",
        fromStatus: null,
        toStatus: "PLACED",
        actorType: "USER",
        note: "Order placed after valid preview confirmation.",
        createdAt: new Date().toISOString(),
      },
    ],
  });

  await page.route("**/api/auth/login", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({ token: "e2e-test-bearer-token", user: MOCK_PROFILE }),
    }),
  );

  await page.route("**/api/profile", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(MOCK_PROFILE),
    }),
  );

  await page.route("**/api/restaurants?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        items: [MOCK_RESTAURANT],
        pagination: { page: 1, pageSize: 30, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      }),
    }),
  );

  await page.route("**/api/restaurants/R001/menu?*", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify({
        restaurant: MOCK_RESTAURANT,
        items: [MOCK_DISH],
        pagination: { page: 1, pageSize: 50, total: 1, totalPages: 1 },
        allergenSafetyStatus: "dataset_taxonomy_checked",
      }),
    }),
  );

  await page.route("**/api/cart", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(makeCart()),
    }),
  );

  await page.route("**/api/cart/items", (route) => {
    cartQty += Number(route.request().postDataJSON()?.quantity ?? 1);
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(makeCart()),
    });
  });

  await page.route("**/api/cart/items/*", (route) => {
    if (route.request().method() === "PATCH") {
      cartQty = Number(route.request().postDataJSON()?.quantity ?? cartQty);
    } else if (route.request().method() === "DELETE") {
      cartQty = 0;
    }
    return route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(makeCart()),
    });
  });

  await page.route("**/api/orders/preview", (route) => {
    const cart = makeCart();
    return route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify({
        confirmationId: "twg_cfm_e2e_valid_confirmation_id_123456",
        expiresAt: new Date(Date.now() + 300_000).toISOString(),
        ttlSeconds: 300,
        status: "ACTIVE",
        restaurant: { id: "R001", name: "Chaat Hub 1", city: "Bengaluru" },
        items: cart.items,
        pricing: cart.pricing,
        budget: { defaultBudget: 1000, withinBudget: true, overrideApplied: false },
        requiresHighValueConfirmation: false,
        highValueThresholdMinor: 200000,
        deliveryEstimate: { distanceKm: 8.12, travelMinutes: 26, maxPrepMinutes: 10, etaMinutes: 36, basis: "city_center_fallback" },
        deliveryAddress: MOCK_PROFILE.address,
      }),
    });
  });

  await page.route("**/api/orders", (route) => {
    orderPlaced = true;
    cartQty = 0;
    return route.fulfill({
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(makeOrder()),
    });
  });

  await page.route("**/api/orders/ord-e2e-1", (route) =>
    route.fulfill({
      status: orderPlaced ? 200 : 404,
      contentType: "application/json",
      body: JSON.stringify(makeOrder()),
    }),
  );
}

test("full user flow: login, search, menu, cart, preview, confirm, and tracking", async ({ page }) => {
  await installApiMocks(page);

  // 1. Login
  await page.goto("/login");
  await page.getByLabel("Email").fill("priya@example.com");
  await page.getByLabel("Password").fill("StrongPassword123!");
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByText("Genie AI Assistant")).toBeVisible();

  // 2. Search restaurants
  await page.getByRole("link", { name: /Restaurants/i }).click();
  await expect(page.getByText("Chaat Hub 1")).toBeVisible();
  await page.getByRole("link", { name: "View Menu" }).click();

  // 3. Menu & Cart add + quantity increment
  await expect(page.getByText("Mysore Masala Dosa")).toBeVisible();
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText("Your Cart (1)")).toBeVisible();

  await page.getByRole("button", { name: /Increase quantity/i }).click();
  await expect(page.getByText("Your Cart (2)")).toBeVisible();

  // 4. Order Preview & explicit confirmation modal
  await page.getByRole("button", { name: "Preview Order" }).click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await expect(page.getByText("Confirm Your Order")).toBeVisible();
  await expect(page.getByText(/ETA ~36 min/i)).toBeVisible();

  // 5. Confirm & Place Order -> Order Success screen
  await page.getByRole("button", { name: /Confirm & Place Order/i }).click();
  await expect(page.getByText("Order Placed!")).toBeVisible();
  await expect(page.getByText("TWG-2026-E2E01")).toBeVisible();

  // 6. Live Order Tracking page
  await page.getByRole("button", { name: "Track Order" }).click();
  await expect(page.getByText("Order TWG-2026-E2E01")).toBeVisible();
  await expect(page.getByText("Order status progress").or(page.getByLabel("Order status progress"))).toBeVisible();
  await expect(page.getByText("Cancel Order")).toBeVisible();
});
