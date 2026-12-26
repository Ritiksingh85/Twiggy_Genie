import type { DishItem } from "./types";

export interface DishGroup {
  key: string;
  baseName: string;
  primary: DishItem;
  variants: DishItem[];
}

export function getBaseDishName(name: string): string {
  return name.replace(/\s*\([^)]*\)\s*$/, "").trim() || name.trim();
}

export function getDishVariantLabel(name: string): string {
  const m = name.match(/\(([^)]+)\)\s*$/);
  return m ? m[1]!.trim() : "Regular";
}

/**
 * Groups duplicate/variant rows of the same dish within the same restaurant
 * (e.g., "Peanut Chikki", "Peanut Chikki (Combo)", "Peanut Chikki (Large)")
 * into a single card with selectable size/variant options — keeping every
 * unique image appearing only once per restaurant menu.
 */
export function groupDishesByRestaurantAndName(dishes: DishItem[]): DishGroup[] {
  const map = new Map<string, { baseName: string; items: DishItem[]; seenVariantKeys: Set<string> }>();

  for (const dish of dishes) {
    const baseName = getBaseDishName(dish.name);
    const groupKey = `${dish.restaurantId}::${baseName.toLowerCase()}`;
    let entry = map.get(groupKey);
    if (!entry) {
      entry = { baseName, items: [], seenVariantKeys: new Set() };
      map.set(groupKey, entry);
    }

    // Deduplicate exact identical duplicate rows (e.g., two identical "Peanut Chikki (Large)" rows)
    const variantLabel = getDishVariantLabel(dish.name).toLowerCase();
    const dedupeKey = `${variantLabel}|${dish.priceMinor}|${dish.vegType}|${dish.jainFriendly}|${dish.allergens.join(",")}`;
    if (entry.seenVariantKeys.has(dedupeKey)) continue;
    entry.seenVariantKeys.add(dedupeKey);
    entry.items.push(dish);
  }

  const groups: DishGroup[] = [];
  for (const [key, entry] of map.entries()) {
    const sorted = [...entry.items].sort((a, b) => a.priceMinor - b.priceMinor || b.rating - a.rating);
    groups.push({
      key,
      baseName: entry.baseName,
      primary: sorted[0]!,
      variants: sorted,
    });
  }
  return groups;
}
