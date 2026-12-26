const NAME_THEME_IMAGES: Array<{ pattern: RegExp; images: string[] }> = [
  {
    pattern: /\bchaat\b/i,
    images: ["/images/cuisines/street-food.jpg", "/images/cuisines/chaat-2.jpg"],
  },
  {
    pattern: /\bdosa\b/i,
    images: [
      "/images/cuisines/south-indian.jpg",
      "/images/cuisines/dosa-2.jpg",
      "/images/cuisines/dosa-3.jpg",
    ],
  },
  {
    pattern: /\bbiryani\b/i,
    images: ["/images/cuisines/biryani.jpg"],
  },
  {
    pattern: /\bgrill\b/i,
    images: ["/images/cuisines/grill-1.jpg"],
  },
  {
    pattern: /\bcoastal\b|\bseafood\b/i,
    images: ["/images/cuisines/seafood.jpg"],
  },
  {
    pattern: /\bdragon\b/i,
    images: ["/images/cuisines/chinese.jpg", "/images/cuisines/dragon-2.jpg"],
  },
  {
    pattern: /\bgreen\b/i,
    images: ["/images/cuisines/healthy.jpg"],
  },
  {
    pattern: /\bsweet\b/i,
    images: ["/images/cuisines/desserts.jpg"],
  },
  {
    pattern: /\btiffin\b/i,
    images: [
      "/images/cuisines/dosa-3.jpg",
      "/images/cuisines/south-indian.jpg",
      "/images/cuisines/dosa-2.jpg",
    ],
  },
  {
    pattern: /\btadka\b|\bmasala\b|\bdesi\b|\broyal\b|\bspice\b/i,
    images: [
      "/images/cuisines/north-indian.jpg",
      "/images/cuisines/grill-1.jpg",
      "/images/cuisines/biryani.jpg",
    ],
  },
];

const CUISINE_IMAGE_MAP: Record<string, string[]> = {
  biryani: ["/images/cuisines/biryani.jpg"],
  chinese: ["/images/cuisines/chinese.jpg", "/images/cuisines/dragon-2.jpg"],
  desserts: ["/images/cuisines/desserts.jpg"],
  healthy: ["/images/cuisines/healthy.jpg"],
  "north indian": ["/images/cuisines/north-indian.jpg", "/images/cuisines/grill-1.jpg"],
  seafood: ["/images/cuisines/seafood.jpg"],
  "south indian": [
    "/images/cuisines/south-indian.jpg",
    "/images/cuisines/dosa-2.jpg",
    "/images/cuisines/dosa-3.jpg",
  ],
  "street food": ["/images/cuisines/street-food.jpg", "/images/cuisines/chaat-2.jpg"],
};

function numericSeed(id: string | undefined, name: string | undefined): number {
  const src = `${id ?? ""}:${name ?? ""}`;
  let h = 0;
  for (let i = 0; i < src.length; i++) {
    h = (h * 31 + src.charCodeAt(i)) >>> 0;
  }
  return h;
}

/**
 * Exact per-restaurant image overrides (only applies to the specific restaurant IDs listed here).
 */
const RESTAURANT_ID_IMAGE_OVERRIDES: Record<string, string> = {
  // Chaat Hub 1 (Bengaluru)
  R001: "/images/cuisines/chaat-hub-1.jpg",
};

/**
 * Picks a distinct local food photo matching the restaurant's exact ID override
 * (when specified) or its NAME theme FIRST (so e.g. "Chaat Hub" always shows chaat
 * instead of dosa, and "Dosa Junction" always shows dosa variants), falling back to
 * cuisine only for generic names like "Urban Co" or "Desi Cafe".
 */
export function getRestaurantImageUrl(restaurant: {
  id?: string;
  name?: string;
  cuisine?: string;
}): string {
  if (restaurant.id && RESTAURANT_ID_IMAGE_OVERRIDES[restaurant.id]) {
    return RESTAURANT_ID_IMAGE_OVERRIDES[restaurant.id]!;
  }
  const name = restaurant.name ?? "";
  const seed = numericSeed(restaurant.id, name);

  // 1. Match strictly by restaurant name theme first (fixes dataset name/cuisine mismatches!)
  for (const theme of NAME_THEME_IMAGES) {
    if (theme.pattern.test(name)) {
      return theme.images[seed % theme.images.length]!;
    }
  }

  // 2. Fallback to cuisine for generic names (e.g. "Urban Co", "Urban Junction", "Urban Point")
  const cuisineKey = (restaurant.cuisine ?? "").trim().toLowerCase();
  const cuisineImages = CUISINE_IMAGE_MAP[cuisineKey];
  if (cuisineImages && cuisineImages.length > 0) {
    return cuisineImages[seed % cuisineImages.length]!;
  }

  return "/images/cuisines/north-indian.jpg";
}

/**
 * Backwards-compatible cuisine-only helper.
 */
export function getCuisineImageUrl(cuisine: string | undefined): string {
  return getRestaurantImageUrl({ cuisine });
}

const DISH_NAME_IMAGES: Array<{ pattern: RegExp; image: string }> = [
  // Biryanis (5 distinct photos)
  { pattern: /\bhyderabadi chicken biryani\b/i, image: "/images/cuisines/biryani.jpg" },
  { pattern: /\begg biryani\b/i, image: "/images/dishes/egg-biryani.jpg" },
  { pattern: /\bmutton biryani\b/i, image: "/images/dishes/mutton-biryani.jpg" },
  { pattern: /\bpaneer biryani\b/i, image: "/images/dishes/paneer-biryani.jpg" },
  { pattern: /\bveg dum biryani\b/i, image: "/images/dishes/veg-dum-biryani.jpg" },
  // South Indian & Breakfast (7 distinct photos)
  { pattern: /\bchettinad chicken\b/i, image: "/images/dishes/chettinad-chicken.jpg" },
  { pattern: /\bidli sambar|\bidli\b/i, image: "/images/dishes/idli-sambar.jpg" },
  { pattern: /\bmedu vada\b/i, image: "/images/dishes/medu-vada.jpg" },
  { pattern: /\brava upma|\bupma\b/i, image: "/images/dishes/rava-upma.jpg" },
  { pattern: /\blemon rice\b/i, image: "/images/dishes/lemon-rice.jpg" },
  { pattern: /\bmysore masala dosa\b/i, image: "/images/cuisines/dosa-2.jpg" },
  { pattern: /\bmasala dosa\b/i, image: "/images/cuisines/south-indian.jpg" },
  // Street Food & Chaat (7 distinct photos)
  { pattern: /\bbhel puri\b/i, image: "/images/dishes/bhel-puri.jpg" },
  { pattern: /\bvada pav\b/i, image: "/images/dishes/vada-pav.jpg" },
  { pattern: /\bpav bhaji\b/i, image: "/images/dishes/pav-bhaji.jpg" },
  { pattern: /\bpani puri\b/i, image: "/images/dishes/pani-puri.jpg" },
  { pattern: /\bdabeli\b/i, image: "/images/dishes/dabeli.jpg" },
  { pattern: /\bchicken kathi roll|\bkathi roll\b/i, image: "/images/dishes/chicken-kathi-roll.jpg" },
  { pattern: /\bsprouts chaat\b/i, image: "/images/dishes/sprouts-chaat.jpg" },
  // Desserts (5 distinct photos)
  { pattern: /\brasmalai\b/i, image: "/images/dishes/rasmalai.jpg" },
  { pattern: /\bchocolate brownie|\bbrownie\b/i, image: "/images/dishes/chocolate-brownie.jpg" },
  { pattern: /\bgulab jamun\b/i, image: "/images/dishes/gulab-jamun.jpg" },
  { pattern: /\bpeanut chikki|\bchikki\b/i, image: "/images/dishes/peanut-chikki.jpg" },
  { pattern: /\bfruit custard\b/i, image: "/images/dishes/fruit-custard.jpg" },
  // Indo-Chinese (6 distinct photos)
  { pattern: /\bchilli paneer\b/i, image: "/images/dishes/chilli-paneer.jpg" },
  { pattern: /\bveg manchurian\b/i, image: "/images/dishes/veg-manchurian.jpg" },
  { pattern: /\bveg hakka noodles|\bhakka noodles\b/i, image: "/images/dishes/veg-hakka-noodles.jpg" },
  { pattern: /\begg fried rice\b/i, image: "/images/dishes/egg-fried-rice.jpg" },
  { pattern: /\bschezwan fried rice\s*\(combo\)/i, image: "/images/dishes/schezwan-fried-rice-combo.jpg" },
  { pattern: /\bschezwan fried rice\b/i, image: "/images/dishes/schezwan-fried-rice.jpg" },
  { pattern: /\bkung pao chicken\b/i, image: "/images/dishes/kung-pao-chicken.jpg" },
  // Seafood (distinct fish fry, fish curry, prawn curry, crab masala)
  { pattern: /\bfish curry\b/i, image: "/images/dishes/fish-curry.jpg" },
  { pattern: /\bfish fry\b/i, image: "/images/dishes/fish-fry.jpg" },
  { pattern: /\bprawn curry\b/i, image: "/images/dishes/prawn-curry.jpg" },
  { pattern: /\bcrab masala\b/i, image: "/images/dishes/crab-masala.jpg" },
  // Healthy Bowls & Salads (4 distinct photos)
  { pattern: /\bgrilled chicken bowl\b/i, image: "/images/dishes/grilled-chicken-bowl.jpg" },
  { pattern: /\bpaneer tikka salad\b/i, image: "/images/dishes/paneer-tikka-salad.jpg" },
  { pattern: /\bquinoa salad\b/i, image: "/images/dishes/quinoa-salad.jpg" },
  { pattern: /\bmillet khichdi\b/i, image: "/images/dishes/millet-khichdi.jpg" },
  // North Indian curries, breads, rice & thalis (10 distinct photos)
  { pattern: /\bbutter chicken\b/i, image: "/images/dishes/butter-chicken.jpg" },
  { pattern: /\baloo paratha\b/i, image: "/images/dishes/aloo-paratha.jpg" },
  { pattern: /\bchole bhature\b/i, image: "/images/dishes/chole-bhature.jpg" },
  { pattern: /\bdal makhani\b/i, image: "/images/dishes/dal-makhani.jpg" },
  { pattern: /\bjeera rice\b/i, image: "/images/dishes/jeera-rice.jpg" },
  { pattern: /\bkadai paneer\b/i, image: "/images/dishes/kadai-paneer.jpg" },
  { pattern: /\bpaneer butter masala\b/i, image: "/images/dishes/paneer-butter-masala.jpg" },
  { pattern: /\brogan josh\b/i, image: "/images/dishes/rogan-josh.jpg" },
  { pattern: /\bveg thali\s*\(coastal\)/i, image: "/images/dishes/veg-thali-coastal.jpg" },
  { pattern: /\bveg thali\b/i, image: "/images/dishes/veg-thali.jpg" },
  // Fallback for any future dish matching biryani
  { pattern: /\bbiryani\b/i, image: "/images/cuisines/biryani.jpg" },
];

/**
 * Exact per-dish image overrides (only applies to the specific dish IDs listed here).
 */
const DISH_ID_IMAGE_OVERRIDES: Record<string, string> = {
  // Sweet Express 40 — Prawn Curry (₹478, 3.7★, 5/5) & Prawn Curry (Regular) (₹478, 3.4★, 4/5)
  D0979: "/images/dishes/prawn-curry-sweet40.jpg",
  D0985: "/images/dishes/prawn-curry-sweet40.jpg",
  // Tadka Co 57 — Grilled Chicken Bowl (₹405, 4.6★, 2/5), (₹270, 4.4★, 1/5), & Special (₹338, 4.3★, 1/5)
  D1402: "/images/dishes/grilled-chicken-bowl-tadka57.jpg",
  D1403: "/images/dishes/grilled-chicken-bowl-tadka57.jpg",
  D1409: "/images/dishes/grilled-chicken-bowl-tadka57.jpg",
};

/**
 * Returns a local food photo matching a dish's exact ID override (when specified)
 * or its name (covering all 47 base dishes in the dataset), ignoring potentially
 * mismatched parent restaurant cuisine labels.
 */
export function getDishImageUrl(dish: { id?: string; name?: string; cuisine?: string }): string {
  if (dish.id && DISH_ID_IMAGE_OVERRIDES[dish.id]) {
    return DISH_ID_IMAGE_OVERRIDES[dish.id]!;
  }
  const name = (dish.name ?? "").trim();
  for (const rule of DISH_NAME_IMAGES) {
    if (rule.pattern.test(name)) {
      return rule.image;
    }
  }
  return getCuisineImageUrl(dish.cuisine);
}
