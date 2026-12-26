"use client";

import Link from "next/link";
import { useState } from "react";
import { AlertTriangle, Flame, Minus, Plus, Star, ArrowRightLeft } from "lucide-react";
import { formatINR } from "../lib/api";
import { getDishImageUrl, getRestaurantImageUrl } from "../lib/cuisine-images";
import { getBaseDishName, getDishVariantLabel } from "../lib/dish-groups";
import type { DishItem, RestaurantItem } from "../lib/types";

export function DietBadge({ vegType, jainFriendly }: { vegType: string; jainFriendly?: boolean }) {
  if (jainFriendly) {
    return <span className="badge badge-jain">Jain</span>;
  }
  if (vegType === "veg") return <span className="badge badge-veg">Veg</span>;
  if (vegType === "egg") return <span className="badge badge-egg">Egg</span>;
  return <span className="badge badge-nonveg">Non-Veg</span>;
}

export function RestaurantCard({ restaurant }: { restaurant: RestaurantItem }) {
  const imageUrl = getRestaurantImageUrl(restaurant);
  const etaText =
    restaurant.deliveryEstimate.minEtaMinutes !== null &&
    restaurant.deliveryEstimate.maxEtaMinutes !== null
      ? `${restaurant.deliveryEstimate.minEtaMinutes}–${restaurant.deliveryEstimate.maxEtaMinutes} min`
      : null;

  return (
    <Link
      href={`/restaurants/${restaurant.id}`}
      className="card restaurant-card"
      style={{
        display: "flex",
        flexDirection: "column",
        textDecoration: "none",
        color: "inherit",
        overflow: "hidden",
        opacity: restaurant.isOrderable ? 1 : 0.72,
      }}
      aria-label={`View menu for ${restaurant.name}`}
    >
      <div className="restaurant-card-media">
        <img
          src={imageUrl}
          alt={`${restaurant.name} — ${restaurant.cuisine}`}
          loading="lazy"
          className="restaurant-card-img"
        />
        {restaurant.isOrderable ? (
          <span className="restaurant-card-pill restaurant-card-pill-open">
            Open • {restaurant.openHours}
          </span>
        ) : (
          <span className="restaurant-card-pill restaurant-card-pill-closed">
            Closed
          </span>
        )}
      </div>

      <div style={{ padding: "0.75rem 0.9rem 0.85rem", display: "flex", flexDirection: "column", gap: "0.28rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
          <h3
            style={{
              margin: 0,
              fontSize: "1.02rem",
              fontWeight: 700,
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {restaurant.name}
          </h3>
          <span className="rating-pill">
            {restaurant.rating.toFixed(1)}
            <Star size={10} fill="currentColor" strokeWidth={0} />
          </span>
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", fontSize: "0.82rem", color: "var(--text-secondary)" }}>
          <span
            style={{
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {restaurant.cuisine} • {restaurant.city}
          </span>
          {restaurant.minDishPrice !== null && (
            <span style={{ whiteSpace: "nowrap", color: "var(--text-muted)", fontWeight: 500 }}>
              From {formatINR(restaurant.minDishPrice)}
            </span>
          )}
        </div>

        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", fontSize: "0.78rem", marginTop: "0.1rem" }}>
          <span
            style={{
              color: "var(--text-muted)",
              whiteSpace: "nowrap",
              overflow: "hidden",
              textOverflow: "ellipsis",
            }}
          >
            {restaurant.isOrderable ? "View menu" : "Not accepting orders"}
          </span>
          {etaText && (
            <span style={{ fontWeight: 600, color: "var(--text)", whiteSpace: "nowrap" }}>
              {etaText}
            </span>
          )}
        </div>
      </div>
    </Link>
  );
}

export function DishCard({
  dish,
  variants,
  getIneligibleReason,
  onAdd,
  onSwap,
  adding,
}: {
  dish: DishItem;
  variants?: DishItem[];
  getIneligibleReason?: (dish: DishItem) => string | null;
  onAdd?: (dish: DishItem) => void;
  onSwap?: (dish: DishItem) => void;
  adding?: boolean;
}) {
  const allVariants = variants && variants.length > 0 ? variants : [dish];
  const [selectedId, setSelectedId] = useState(dish.id);
  const activeDish = allVariants.find((v) => v.id === selectedId) ?? allVariants[0]!;
  const ineligibleReason = getIneligibleReason ? getIneligibleReason(activeDish) : null;
  const canOrder = activeDish.isOrderable && !ineligibleReason;
  const hasMultipleVariants = allVariants.length > 1;
  const displayName = hasMultipleVariants ? getBaseDishName(activeDish.name) : activeDish.name;
  const dishImageUrl = getDishImageUrl({ id: activeDish.id, name: activeDish.name });

  return (
    <article
      className="card restaurant-card"
      style={{
        display: "flex",
        flexDirection: "column",
        overflow: "hidden",
        opacity: canOrder ? 1 : 0.72,
      }}
    >
      <div className="restaurant-card-media" style={{ aspectRatio: "16 / 9" }}>
        <img
          src={dishImageUrl}
          alt={displayName}
          loading="lazy"
          className="restaurant-card-img"
        />
        <span
          style={{
            position: "absolute",
            left: 10,
            top: 10,
          }}
        >
          <DietBadge vegType={activeDish.vegType} jainFriendly={activeDish.jainFriendly} />
        </span>
        {!activeDish.isOrderable ? (
          <span className="restaurant-card-pill restaurant-card-pill-closed">
            {activeDish.unavailableReason === "RESTAURANT_CLOSED" ? "Restaurant closed" : "Out of stock"}
          </span>
        ) : ineligibleReason ? (
          <span className="restaurant-card-pill restaurant-card-pill-closed">
            {ineligibleReason}
          </span>
        ) : null}
      </div>

      <div style={{ padding: "0.8rem 0.95rem 0.9rem", display: "flex", flexDirection: "column", gap: "0.45rem", flex: 1 }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem" }}>
          <div style={{ minWidth: 0 }}>
            <div style={{ display: "flex", gap: "0.35rem", flexWrap: "wrap", alignItems: "center", marginBottom: "0.2rem" }}>
              <span className="rating-pill">
                {activeDish.rating.toFixed(1)}
                <Star size={10} fill="currentColor" strokeWidth={0} />
              </span>
              {activeDish.spiceLevel > 0 && (
                <span className="badge badge-neutral" title={`Spice level ${activeDish.spiceLevel}/5`}>
                  <Flame size={11} style={{ color: "#ea580c" }} />
                  {activeDish.spiceLevel}/5
                </span>
              )}
            </div>
            <h4 style={{ margin: 0, fontSize: "0.95rem", fontWeight: 700 }}>{displayName}</h4>
            <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
              {activeDish.restaurantName} • {activeDish.deliveryEstimate.etaMinutes} min ETA
            </div>
          </div>
          <div style={{ fontWeight: 800, fontSize: "0.98rem", whiteSpace: "nowrap" }}>
            {formatINR(activeDish.price)}
          </div>
        </div>

        {hasMultipleVariants && (
          <div style={{ display: "flex", flexWrap: "wrap", gap: "0.3rem" }} role="radiogroup" aria-label={`Options for ${displayName}`}>
            {allVariants.map((variant) => {
              const isSelected = variant.id === activeDish.id;
              return (
                <button
                  key={variant.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  onClick={() => setSelectedId(variant.id)}
                  className={`btn btn-sm ${isSelected ? "btn-primary" : "btn-secondary"}`}
                  style={{ padding: "0.18rem 0.5rem", fontSize: "0.72rem", lineHeight: 1.3 }}
                >
                  {getDishVariantLabel(variant.name)} • {formatINR(variant.price)}
                </button>
              );
            })}
          </div>
        )}

        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.3rem" }}>
          {activeDish.allergens.length > 0 ? (
            activeDish.allergens.map((a) => (
              <span key={a} className="badge badge-warn">
                Contains {a}
              </span>
            ))
          ) : (
            <span className="badge badge-neutral">No tracked allergens listed</span>
          )}
          {!activeDish.allergenTaxonomyComplete && (
            <span className="badge badge-danger">
              <AlertTriangle size={11} />
              Allergen info incomplete
            </span>
          )}
        </div>

        <div style={{ display: "flex", gap: "0.45rem", marginTop: "auto", paddingTop: "0.3rem" }}>
          {onAdd && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ flex: 1 }}
              disabled={!canOrder || adding}
              title={ineligibleReason ?? undefined}
              onClick={() => onAdd(activeDish)}
            >
              <Plus size={14} />
              {adding ? "Adding..." : ineligibleReason ? "Restricted" : "Add"}
            </button>
          )}
          {onSwap && (
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => onSwap(activeDish)}
              title="Find a safer or milder alternative"
            >
              <ArrowRightLeft size={13} />
              Swap
            </button>
          )}
        </div>
      </div>
    </article>
  );
}

function FssaiDietMark({ vegType, jainFriendly }: { vegType: string; jainFriendly?: boolean }) {
  const kind = jainFriendly
    ? "jain"
    : vegType === "veg"
      ? "veg"
      : vegType === "egg"
        ? "egg"
        : "nonveg";
  const label = jainFriendly
    ? "Jain-friendly vegetarian"
    : vegType === "veg"
      ? "Vegetarian"
      : vegType === "egg"
        ? "Contains egg"
        : "Non-vegetarian";
  return (
    <span className={`fssai-mark fssai-${kind}`} title={label} aria-label={label}>
      <span className="fssai-dot" />
    </span>
  );
}

export function MenuDishRow({
  dish,
  ineligibleReason,
  cartQuantity = 0,
  onAdd,
  onIncrement,
  onDecrement,
  adding,
}: {
  dish: DishItem;
  ineligibleReason?: string | null;
  cartQuantity?: number;
  onAdd: (dish: DishItem) => void;
  onIncrement?: (dish: DishItem) => void;
  onDecrement?: (dish: DishItem) => void;
  adding?: boolean;
}) {
  const canOrder = dish.isOrderable && !ineligibleReason;
  const dishImageUrl = getDishImageUrl({ id: dish.id, name: dish.name });

  return (
    <article className={`menu-row ${canOrder ? "" : "disabled"}`}>
      <div className="menu-row-media">
        <img
          src={dishImageUrl}
          alt={dish.name}
          loading="lazy"
          className="menu-row-img"
        />
        <span className="menu-row-diet-mark">
          <FssaiDietMark vegType={dish.vegType} jainFriendly={dish.jainFriendly} />
        </span>
      </div>

      <div className="menu-row-body">
        <h3 className="menu-row-title">{dish.name}</h3>
        <div className="menu-row-price">{formatINR(dish.price)}</div>

        <div className="menu-row-meta">
          <span className="menu-row-rating">
            <Star size={11} fill="currentColor" strokeWidth={0} />
            {dish.rating.toFixed(1)}
          </span>
          {dish.spiceLevel > 0 && (
            <span className="menu-row-meta-item" title={`Spice level ${dish.spiceLevel}/5`}>
              <Flame size={12} style={{ color: "#ea580c" }} />
              {dish.spiceLevel}/5
            </span>
          )}
          <span className="menu-row-meta-item">{dish.deliveryEstimate.etaMinutes} min ETA</span>
          {dish.jainFriendly && <span className="badge badge-jain" style={{ padding: "0.08rem 0.42rem", fontSize: "0.7rem" }}>Jain</span>}
        </div>

        <div className="menu-row-allergens">
          {dish.allergens.length > 0 ? (
            dish.allergens.map((a) => (
              <span key={a} className="badge badge-warn">
                Contains {a}
              </span>
            ))
          ) : (
            <span className="badge badge-neutral">No tracked allergens listed</span>
          )}
          {!dish.allergenTaxonomyComplete && (
            <span className="badge badge-danger">
              <AlertTriangle size={11} />
              Allergen info incomplete
            </span>
          )}
        </div>
      </div>

      <div className="menu-row-action">
        {canOrder && cartQuantity > 0 && onIncrement && onDecrement ? (
          <div className="menu-qty-stepper" role="group" aria-label={`Quantity for ${dish.name}`}>
            <button
              type="button"
              onClick={() => onDecrement(dish)}
              aria-label={`Remove one ${dish.name}`}
              disabled={adding}
            >
              <Minus size={14} />
            </button>
            <span>{cartQuantity}</span>
            <button
              type="button"
              onClick={() => onIncrement(dish)}
              aria-label={`Add one more ${dish.name}`}
              disabled={adding}
            >
              <Plus size={14} />
            </button>
          </div>
        ) : (
          <button
            type="button"
            className="menu-add-btn"
            disabled={!canOrder || adding}
            title={ineligibleReason ?? undefined}
            onClick={() => onAdd(dish)}
          >
            {adding ? (
              "ADDING..."
            ) : !dish.isOrderable ? (
              dish.unavailableReason === "RESTAURANT_CLOSED" ? "CLOSED" : "UNAVAILABLE"
            ) : ineligibleReason ? (
              "LOCKED"
            ) : (
              <>
                <span>ADD</span>
                <Plus size={14} strokeWidth={2.5} />
              </>
            )}
          </button>
        )}
        {ineligibleReason && (
          <span className="menu-row-restriction">{ineligibleReason}</span>
        )}
        {!dish.isOrderable && !ineligibleReason && (
          <span className="menu-row-restriction">
            {dish.unavailableReason === "RESTAURANT_CLOSED" ? "Restaurant closed" : "Out of stock"}
          </span>
        )}
      </div>
    </article>
  );
}
