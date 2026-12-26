"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect } from "react";
import {
  AlertCircle,
  Loader2,
  ShoppingBag,
  Trash2,
  X,
  ArrowRightLeft,
} from "lucide-react";
import { formatINR } from "../lib/api";
import { getDishImageUrl } from "../lib/cuisine-images";
import { useApp } from "./AppProvider";
import { DietBadge } from "./Cards";

function CartInner({
  showClose,
  onClose,
}: {
  showClose: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const {
    user,
    cart,
    cartLoading,
    cartError,
    clearCartError,
    previewLoading,
    updateCartQty,
    removeFromCart,
    openOrderPreview,
  } = useApp();

  if (!user) return null;

  const overBudget =
    cart && cart.pricing.totalMinor > user.defaultBudgetMinor;

  return (
    <>
      <div
        style={{
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          padding: "0.95rem 1rem",
          borderBottom: "1px solid var(--border)",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", fontWeight: 800 }}>
          <ShoppingBag size={18} style={{ color: "var(--brand)" }} />
          <span>Your Cart ({cart?.itemCount ?? 0})</span>
        </div>
        {showClose && (
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={onClose}
            aria-label="Close cart"
          >
            <X size={16} />
          </button>
        )}
      </div>

      <div className="cart-body">
        {cartError && (
          <div className="alert alert-error" role="alert">
            <AlertCircle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
            <div style={{ flex: 1 }}>{cartError}</div>
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              style={{ padding: "0.15rem" }}
              onClick={clearCartError}
              aria-label="Dismiss error"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {cartLoading && (!cart || cart.items.length === 0) ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--text-muted)", padding: "1rem 0" }}>
            <Loader2 size={16} className="spin" /> Loading cart...
          </div>
        ) : !cart || cart.items.length === 0 ? (
          <div style={{ textAlign: "center", padding: "2rem 1rem", color: "var(--text-muted)" }}>
            <ShoppingBag size={30} style={{ opacity: 0.35, marginBottom: "0.5rem" }} />
            <p style={{ margin: 0, fontWeight: 600 }}>Your cart is empty</p>
            <p style={{ margin: "0.3rem 0 0", fontSize: "0.84rem" }}>
              Ask Genie or browse restaurants to add dishes.
            </p>
          </div>
        ) : (
          <>
            {cart.restaurant && (
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <div>
                  <Link
                    href={`/restaurants/${cart.restaurant.id}`}
                    onClick={onClose}
                    style={{ fontWeight: 700, fontSize: "0.92rem" }}
                  >
                    {cart.restaurant.name}
                  </Link>
                  <div style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                    {cart.restaurant.city}
                  </div>
                </div>
                {!cart.restaurant.isOrderable && (
                  <span className="badge badge-danger">Closed</span>
                )}
              </div>
            )}

            {cart.items.map((item) => (
              <div
                key={item.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: 12,
                  padding: "0.72rem",
                  display: "flex",
                  flexDirection: "column",
                  gap: "0.5rem",
                }}
              >
                <div style={{ display: "flex", gap: "0.65rem", alignItems: "flex-start" }}>
                  <img
                    src={getDishImageUrl({ id: item.dishId, name: item.name })}
                    alt={item.name}
                    style={{
                      width: 52,
                      height: 52,
                      borderRadius: 8,
                      objectFit: "cover",
                      flexShrink: 0,
                      background: "var(--surface-muted)",
                    }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: "0.88rem", lineHeight: 1.25 }}>{item.name}</div>
                    <div style={{ display: "flex", gap: "0.3rem", marginTop: "0.25rem", alignItems: "center" }}>
                      <DietBadge vegType={item.vegType} jainFriendly={item.jainFriendly} />
                      <span style={{ fontSize: "0.74rem", color: "var(--text-muted)" }}>
                        {formatINR(item.unitPrice)} each
                      </span>
                    </div>
                  </div>
                  <div style={{ fontWeight: 700, fontSize: "0.88rem", whiteSpace: "nowrap" }}>
                    {formatINR(item.lineTotal)}
                  </div>
                </div>

                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <div className="qty-control" aria-label={`Quantity for ${item.name}`}>
                    <button
                      type="button"
                      aria-label={`Decrease quantity for ${item.name}`}
                      disabled={item.quantity <= 1}
                      onClick={() => void updateCartQty(item.id, item.quantity - 1)}
                    >
                      −
                    </button>
                    <span>{item.quantity}</span>
                    <button
                      type="button"
                      aria-label={`Increase quantity for ${item.name}`}
                      disabled={item.quantity >= 20}
                      onClick={() => void updateCartQty(item.id, item.quantity + 1)}
                    >
                      +
                    </button>
                  </div>

                  <div style={{ display: "flex", gap: "0.25rem" }}>
                    {cart.restaurant && (
                      <button
                        type="button"
                        className="btn btn-ghost btn-sm"
                        onClick={() => {
                          onClose();
                          router.push(`/restaurants/${cart.restaurant!.id}`);
                        }}
                        title="Replace with another dish"
                      >
                        <ArrowRightLeft size={13} />
                        Replace
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-sm"
                      style={{ color: "var(--danger)" }}
                      aria-label={`Remove ${item.name}`}
                      onClick={() => void removeFromCart(item.id)}
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </>
        )}
      </div>

      {cart && cart.items.length > 0 && (
        <div className="cart-footer">
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            <span>Subtotal</span>
            <span>{formatINR(cart.pricing.subtotal)}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            <span>Taxes (5% GST)</span>
            <span>{formatINR(cart.pricing.tax)}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.85rem", color: "var(--text-secondary)" }}>
            <span>Delivery fee</span>
            <span>{formatINR(cart.pricing.deliveryFee)}</span>
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: "1rem", borderTop: "1px solid var(--border)", paddingTop: "0.5rem" }}>
            <span>Total</span>
            <span>{formatINR(cart.pricing.total)}</span>
          </div>

          <button
            type="button"
            className="btn btn-primary btn-block"
            disabled={previewLoading}
            onClick={() => {
              onClose();
              void openOrderPreview(Boolean(overBudget));
            }}
          >
            {previewLoading ? (
              <>
                <Loader2 size={15} className="spin" /> Validating...
              </>
            ) : (
              "Preview Order"
            )}
          </button>
        </div>
      )}
    </>
  );
}

/**
 * Sticky desktop cart rail rendered inside workspace pages (/, /chat, /restaurants/[id]).
 */
export function CartSidebar() {
  const { user, cart, mobileCartOpen, setMobileCartOpen } = useApp();

  if (!user) return null;

  return (
    <>
      <aside className="card cart-rail" aria-label="Active cart">
        <CartInner showClose={false} onClose={() => setMobileCartOpen(false)} />
      </aside>

      {/* Mobile Cart Toggle Button */}
      {!mobileCartOpen && (
        <button
          type="button"
          className="btn btn-primary mobile-cart-fab"
          onClick={() => setMobileCartOpen(true)}
        >
          <ShoppingBag size={16} />
          Cart ({cart?.itemCount ?? 0})
        </button>
      )}
    </>
  );
}

/**
 * Global slide-over cart drawer opened by the navbar Cart button on EVERY page (desktop & mobile).
 * Also hosts the global restaurant-conflict replacement modal.
 */
export function CartDrawer() {
  const { user, mobileCartOpen, setMobileCartOpen, refreshCart, conflict, resolveConflict } = useApp();

  useEffect(() => {
    if (!mobileCartOpen || !user) return;
    void refreshCart();
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setMobileCartOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [mobileCartOpen, user, refreshCart, setMobileCartOpen]);

  if (!user) return null;

  return (
    <>
      {mobileCartOpen && (
        <div
          className="cart-drawer-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Your cart"
          onClick={(e) => {
            if (e.target === e.currentTarget) setMobileCartOpen(false);
          }}
        >
          <aside className="cart-drawer-panel">
            <CartInner showClose={true} onClose={() => setMobileCartOpen(false)} />
          </aside>
        </div>
      )}

      {/* Global Restaurant Conflict Replacement Dialog */}
      {conflict && (
        <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="conflict-title">
          <div className="modal-card">
            <h3 id="conflict-title" style={{ marginTop: 0 }}>
              Replace items in your cart?
            </h3>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.92rem" }}>
              Your cart currently contains dishes from another restaurant. Adding{" "}
              <strong>{conflict.dishName}</strong> will clear your current cart first.
            </p>
            <div style={{ display: "flex", gap: "0.65rem", justifyContent: "flex-end", marginTop: "1.25rem" }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => void resolveConflict(false)}
              >
                Keep Current Cart
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void resolveConflict(true)}
              >
                Replace Cart
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
