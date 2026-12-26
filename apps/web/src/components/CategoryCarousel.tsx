"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, X } from "lucide-react";

export interface FoodCategory {
  id: string;
  label: string;
  image: string;
  cuisine?: string;
  q?: string;
}

export interface AvailableFoodCategory extends FoodCategory {
  openCount: number;
}

export const FOOD_CATEGORIES: FoodCategory[] = [
  { id: "biryani", label: "Biryani", image: "/images/dishes/veg-dum-biryani.jpg", cuisine: "Biryani" },
  { id: "bowl", label: "Bowl", image: "/images/dishes/grilled-chicken-bowl.jpg", q: "Bowl" },
  { id: "paneer", label: "Paneer", image: "/images/dishes/paneer-butter-masala.jpg", q: "Paneer" },
  { id: "chicken", label: "Chicken", image: "/images/dishes/butter-chicken.jpg", q: "Chicken" },
  { id: "dosa", label: "Dosa", image: "/images/cuisines/south-indian.jpg", q: "Dosa" },
  { id: "fried-rice", label: "Fried Rice", image: "/images/dishes/schezwan-fried-rice.jpg", q: "Fried Rice" },
  { id: "noodles", label: "Noodles", image: "/images/dishes/veg-hakka-noodles.jpg", q: "Noodles" },
  { id: "chaat", label: "Chaat", image: "/images/dishes/pani-puri.jpg", cuisine: "Street Food" },
  { id: "seafood", label: "Seafood", image: "/images/dishes/fish-fry.jpg", cuisine: "Seafood" },
  { id: "desserts", label: "Desserts", image: "/images/dishes/gulab-jamun.jpg", cuisine: "Desserts" },
  { id: "north-indian", label: "North Indian", image: "/images/dishes/dal-makhani.jpg", cuisine: "North Indian" },
  { id: "healthy", label: "Healthy", image: "/images/dishes/quinoa-salad.jpg", cuisine: "Healthy" },
];

export function CategoryCarousel({
  categories,
  loading = false,
  activeCategoryId,
  onSelectCategory,
  onClear,
}: {
  categories: AvailableFoodCategory[];
  loading?: boolean;
  activeCategoryId: string | null;
  onSelectCategory: (category: FoodCategory) => void;
  onClear: () => void;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const [canScrollLeft, setCanScrollLeft] = useState(false);
  const [canScrollRight, setCanScrollRight] = useState(false);

  const updateScrollButtons = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setCanScrollLeft(false);
      setCanScrollRight(false);
      return;
    }
    setCanScrollLeft(el.scrollLeft > 4);
    setCanScrollRight(el.scrollLeft + el.clientWidth < el.scrollWidth - 4);
  }, []);

  useEffect(() => {
    updateScrollButtons();
    window.addEventListener("resize", updateScrollButtons);
    return () => window.removeEventListener("resize", updateScrollButtons);
  }, [updateScrollButtons, categories.length, loading]);

  if (!loading && categories.length === 0) {
    return null;
  }

  const scrollByAmount = (direction: -1 | 1) => {
    const el = scrollRef.current;
    if (!el) return;
    const step = Math.max(260, Math.round(el.clientWidth * 0.72));
    el.scrollBy({ left: direction * step, behavior: "smooth" });
  };

  return (
    <section className="category-carousel-section" aria-label="Explore by craving">
      <div className="category-carousel-header">
        <h2 className="category-carousel-title">Explore by craving</h2>
        {activeCategoryId && (
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={onClear}
            style={{ display: "inline-flex", alignItems: "center", gap: "0.3rem" }}
          >
            <X size={13} />
            Clear category
          </button>
        )}
      </div>

      <div className="category-carousel-wrap">
        {canScrollLeft && (
          <button
            type="button"
            className="category-scroll-btn category-scroll-btn-left"
            onClick={() => scrollByAmount(-1)}
            aria-label="Scroll categories left"
          >
            <ChevronLeft size={18} />
          </button>
        )}

        <div
          ref={scrollRef}
          className="category-carousel-track"
          onScroll={updateScrollButtons}
        >
          {loading
            ? Array.from({ length: 6 }).map((_, idx) => (
                <div key={idx} className="category-circle-card" aria-hidden="true">
                  <span
                    className="category-circle-img-wrap"
                    style={{ background: "var(--border)", opacity: 0.45 }}
                  />
                  <span
                    className="category-circle-label"
                    style={{
                      width: 68,
                      height: 14,
                      borderRadius: 6,
                      background: "var(--border)",
                      opacity: 0.45,
                    }}
                  />
                </div>
              ))
            : categories.map((category) => {
                const isActive = activeCategoryId === category.id;
                return (
                  <button
                    key={category.id}
                    type="button"
                    className={`category-circle-card ${isActive ? "active" : ""}`}
                    onClick={() => onSelectCategory(category)}
                    aria-pressed={isActive}
                    title={`Show ${category.openCount} open restaurant${category.openCount === 1 ? "" : "s"} for ${category.label}`}
                  >
                    <span className="category-circle-img-wrap">
                      <img
                        src={category.image}
                        alt={category.label}
                        className="category-circle-img"
                        loading="lazy"
                      />
                    </span>
                    <span className="category-circle-label">{category.label}</span>
                  </button>
                );
              })}
        </div>

        {canScrollRight && (
          <button
            type="button"
            className="category-scroll-btn category-scroll-btn-right"
            onClick={() => scrollByAmount(1)}
            aria-label="Scroll categories right"
          >
            <ChevronRight size={18} />
          </button>
        )}
      </div>
    </section>
  );
}
