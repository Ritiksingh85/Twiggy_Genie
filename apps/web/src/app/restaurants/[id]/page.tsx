"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ArrowLeft, Clock, Loader2, Star } from "lucide-react";
import { twiggyApi } from "../../../lib/api";
import { getRestaurantImageUrl } from "../../../lib/cuisine-images";
import type { DishItem, RestaurantItem, UserProfile } from "../../../lib/types";
import { useApp } from "../../../components/AppProvider";
import { MenuDishRow } from "../../../components/Cards";
import { CartSidebar } from "../../../components/CartSidebar";

function checkDishIneligibleReason(dish: DishItem, profile: UserProfile | null): string | null {
  if (!profile) return null;
  if (profile.diet === "jain" && !(dish.vegType === "veg" && dish.jainFriendly)) {
    return "Not Jain-friendly";
  }
  if (profile.diet === "veg" && dish.vegType !== "veg") {
    return "Not Vegetarian";
  }
  if (profile.diet === "eggetarian" && dish.vegType === "nonveg") {
    return "Contains meat";
  }
  const matchedAllergen = dish.allergens.find((a) => profile.allergens.includes(a));
  if (matchedAllergen) {
    return `Contains ${matchedAllergen}`;
  }
  return null;
}

export default function RestaurantMenuPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { user, cart, addToCart, updateCartQty, removeFromCart } = useApp();
  const [restaurant, setRestaurant] = useState<RestaurantItem | null>(null);
  const [dishes, setDishes] = useState<DishItem[]>([]);
  const [showAllDishes, setShowAllDishes] = useState(true);
  const [query, setQuery] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);

  const loadMenu = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await twiggyApi.getMenu(
        params.id,
        {
          q: query || undefined,
          pageSize: 50,
        },
        { publicOnly: showAllDishes },
      );
      setRestaurant(res.restaurant);
      setDishes(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load menu.");
    } finally {
      setLoading(false);
    }
  }, [params.id, query, showAllDishes]);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  const handleAdd = async (dish: DishItem) => {
    if (!user) {
      router.push("/login");
      return;
    }
    setAddingDishId(dish.id);
    try {
      await addToCart(dish.id, dish.name, 1);
    } finally {
      setAddingDishId(null);
    }
  };

  const handleIncrement = async (dish: DishItem) => {
    const existing = cart?.items.find((i) => i.dishId === dish.id);
    if (!existing) {
      await handleAdd(dish);
      return;
    }
    setAddingDishId(dish.id);
    try {
      await updateCartQty(existing.id, existing.quantity + 1);
    } finally {
      setAddingDishId(null);
    }
  };

  const handleDecrement = async (dish: DishItem) => {
    const existing = cart?.items.find((i) => i.dishId === dish.id);
    if (!existing) return;
    setAddingDishId(dish.id);
    try {
      if (existing.quantity <= 1) {
        await removeFromCart(existing.id);
      } else {
        await updateCartQty(existing.id, existing.quantity - 1);
      }
    } finally {
      setAddingDishId(null);
    }
  };

  return (
    <main className={user ? "workspace-shell" : "page-container"}>
      <div>
        <Link href="/" className="btn btn-ghost btn-sm" style={{ marginBottom: "0.75rem" }}>
          <ArrowLeft size={14} /> Back to restaurants
        </Link>

        {loading ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", padding: "2rem" }}>
            <Loader2 size={18} className="spin" /> Loading menu...
          </div>
        ) : error ? (
          <div className="alert alert-error" role="alert">{error}</div>
        ) : restaurant ? (
          <>
            <div className="card" style={{ overflow: "hidden", marginBottom: "1rem" }}>
              <div style={{ height: 170, width: "100%", overflow: "hidden", position: "relative" }}>
                <img
                  src={getRestaurantImageUrl(restaurant)}
                  alt={`${restaurant.name} — ${restaurant.cuisine}`}
                  style={{ width: "100%", height: "100%", objectFit: "cover", display: "block" }}
                />
              </div>
              <div style={{ padding: "1.1rem 1.25rem" }}>
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "1rem", flexWrap: "wrap" }}>
                  <div>
                    <h1 style={{ margin: "0 0 0.25rem" }}>{restaurant.name}</h1>
                    <div style={{ color: "var(--text-secondary)", fontSize: "0.9rem" }}>
                      {restaurant.cuisine} • {restaurant.city} • {restaurant.openHours}
                    </div>
                    <p style={{ margin: "0.5rem 0 0", fontSize: "0.85rem", color: "var(--text-muted)" }}>
                      {restaurant.description}
                    </p>
                  </div>
                  <div style={{ display: "flex", gap: "0.45rem", alignItems: "center" }}>
                    <span className="rating-pill" style={{ fontSize: "0.82rem", padding: "0.22rem 0.55rem" }}>
                      {restaurant.rating.toFixed(1)}
                      <Star size={11} fill="currentColor" strokeWidth={0} />
                    </span>
                    {restaurant.isOrderable ? (
                      <span className="badge badge-success">Open</span>
                    ) : (
                      <span className="badge badge-danger">Closed</span>
                    )}
                    {restaurant.deliveryEstimate.minEtaMinutes !== null && (
                      <span className="badge badge-neutral">
                        <Clock size={12} /> {restaurant.deliveryEstimate.minEtaMinutes}–
                        {restaurant.deliveryEstimate.maxEtaMinutes} min
                      </span>
                    )}
                  </div>
                </div>

                {!restaurant.isOrderable && (
                  <div className="alert alert-error" style={{ marginTop: "0.85rem" }}>
                    <AlertTriangle size={16} />
                    <span>This restaurant is currently closed and cannot accept orders.</span>
                  </div>
                )}
              </div>
            </div>

            <div
              style={{
                marginBottom: "1rem",
                display: "flex",
                flexWrap: "wrap",
                gap: "0.65rem",
                alignItems: "center",
              }}
            >
              <input
                className="input"
                style={{ flex: "1 1 220px" }}
                placeholder="Filter dishes in this menu..."
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label="Filter menu dishes"
              />
              {user && (
                <div style={{ display: "inline-flex", gap: "0.35rem" }} role="group" aria-label="Menu filter">
                  <button
                    type="button"
                    className={`btn btn-sm ${showAllDishes ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setShowAllDishes(true)}
                  >
                    All dishes
                  </button>
                  <button
                    type="button"
                    className={`btn btn-sm ${!showAllDishes ? "btn-primary" : "btn-secondary"}`}
                    onClick={() => setShowAllDishes(false)}
                  >
                    Safe for me
                  </button>
                </div>
              )}
            </div>

            {dishes.length === 0 ? (
              <div className="card" style={{ padding: "2rem", textAlign: "center", color: "var(--text-muted)" }}>
                No dishes match your dietary profile, allergens, and search filter.
              </div>
            ) : (
              <>
                <div style={{ fontSize: "0.82rem", color: "var(--text-muted)", marginBottom: "0.65rem" }}>
                  Showing {dishes.length} dish{dishes.length === 1 ? "" : "es"} (1:1 with dataset)
                  {user && showAllDishes
                    ? " • Restricted items are locked per your dietary/allergen profile"
                    : ""}
                </div>
                <div className="card menu-list">
                  {dishes.map((dish) => {
                    const cartItem = cart?.items.find((i) => i.dishId === dish.id);
                    return (
                      <MenuDishRow
                        key={dish.id}
                        dish={dish}
                        ineligibleReason={checkDishIneligibleReason(dish, user)}
                        cartQuantity={cartItem?.quantity ?? 0}
                        adding={addingDishId === dish.id}
                        onAdd={(d) => void handleAdd(d)}
                        onIncrement={(d) => void handleIncrement(d)}
                        onDecrement={(d) => void handleDecrement(d)}
                      />
                    );
                  })}
                </div>
              </>
            )}
          </>
        ) : null}
      </div>

      {user && <CartSidebar />}
    </main>
  );
}
