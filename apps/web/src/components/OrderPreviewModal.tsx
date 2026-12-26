"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Loader2,
  MapPin,
  ShieldCheck,
  X,
} from "lucide-react";
import { formatINR, twiggyApi } from "../lib/api";
import { useApp } from "./AppProvider";
import type { OrderData } from "../lib/types";

export function OrderPreviewModal() {
  const router = useRouter();
  const { preview, setPreview, refreshCart, setMobileCartOpen } = useApp();
  const [secondsLeft, setSecondsLeft] = useState(0);
  const [highValueAck, setHighValueAck] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedOrder, setConfirmedOrder] = useState<OrderData | null>(null);

  useEffect(() => {
    setHighValueAck(false);
    setError(null);
    setConfirmedOrder(null);
  }, [preview?.confirmationId]);

  useEffect(() => {
    if (!preview || confirmedOrder) return;
    const tick = () => {
      const diff = Math.max(
        0,
        Math.floor((new Date(preview.expiresAt).getTime() - Date.now()) / 1000),
      );
      setSecondsLeft(diff);
    };
    tick();
    const id = setInterval(tick, 1000);
    return () => clearInterval(id);
  }, [preview, confirmedOrder]);

  if (!preview && !confirmedOrder) return null;

  const handleClose = () => {
    if (submitting) return;
    setPreview(null);
    setConfirmedOrder(null);
  };

  const handleConfirmOrder = async () => {
    if (!preview || submitting || secondsLeft <= 0) return;
    if (preview.requiresHighValueConfirmation && !highValueAck) return;

    setSubmitting(true);
    setError(null);
    try {
      // Never show success before backend confirms!
      const order = await twiggyApi.placeOrder({
        confirmationId: preview.confirmationId,
        confirmHighValue: preview.requiresHighValueConfirmation ? highValueAck : false,
      });
      setConfirmedOrder(order);
      await refreshCart();
      setMobileCartOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to place order.");
    } finally {
      setSubmitting(false);
    }
  };

  if (confirmedOrder) {
    return (
      <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="success-title">
        <div className="modal-card" style={{ textAlign: "center" }}>
          <div
            style={{
              width: 58,
              height: 58,
              borderRadius: "999px",
              background: "var(--success-soft)",
              color: "var(--success)",
              display: "grid",
              placeItems: "center",
              margin: "0 auto 1rem",
            }}
          >
            <CheckCircle2 size={32} />
          </div>
          <h2 id="success-title" style={{ margin: "0 0 0.35rem" }}>
            Order Placed!
          </h2>
          <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.92rem" }}>
            Order <strong>{confirmedOrder.orderNumber}</strong> from{" "}
            <strong>{confirmedOrder.restaurantName}</strong> is confirmed.
          </p>
          <div
            style={{
              margin: "1.25rem 0",
              padding: "0.9rem",
              borderRadius: 12,
              background: "var(--surface-muted)",
              display: "flex",
              justifyContent: "space-between",
              fontWeight: 700,
            }}
          >
            <span>Total Paid</span>
            <span>{formatINR(confirmedOrder.total)}</span>
          </div>
          <div style={{ display: "flex", gap: "0.65rem" }}>
            <button type="button" className="btn btn-secondary" style={{ flex: 1 }} onClick={handleClose}>
              Done
            </button>
            <button
              type="button"
              className="btn btn-primary"
              style={{ flex: 1 }}
              onClick={() => {
                const id = confirmedOrder.id;
                setPreview(null);
                setConfirmedOrder(null);
                router.push(`/orders/${id}`);
              }}
            >
              Track Order
            </button>
          </div>
        </div>
      </div>
    );
  }

  const expired = secondsLeft <= 0;
  const mins = Math.floor(secondsLeft / 60);
  const secs = String(secondsLeft % 60).padStart(2, "0");

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-labelledby="preview-title">
      <div className="modal-card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.75rem" }}>
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <ShieldCheck size={20} style={{ color: "var(--brand)" }} />
            <h2 id="preview-title" style={{ margin: 0, fontSize: "1.15rem" }}>
              Confirm Your Order
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-sm"
            onClick={handleClose}
            aria-label="Close confirmation dialog"
          >
            <X size={18} />
          </button>
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", marginBottom: "1rem" }}>
          <span className={`badge ${expired ? "badge-danger" : "badge-brand"}`}>
            <Clock size={11} />
            {expired ? "Preview expired" : `Expires in ${mins}:${secs}`}
          </span>
          <span className="badge badge-neutral">
            ETA ~{preview!.deliveryEstimate.etaMinutes} min
          </span>
          <span className="badge badge-success">Diet & allergen checked</span>
        </div>

        <div style={{ marginBottom: "0.9rem" }}>
          <div style={{ fontWeight: 700, fontSize: "0.95rem" }}>{preview!.restaurant.name}</div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.3rem", fontSize: "0.82rem", color: "var(--text-muted)" }}>
            <MapPin size={13} />
            {preview!.deliveryAddress.line1}, {preview!.deliveryAddress.city}
          </div>
        </div>

        <div
          style={{
            border: "1px solid var(--border)",
            borderRadius: 12,
            padding: "0.75rem",
            display: "flex",
            flexDirection: "column",
            gap: "0.45rem",
            marginBottom: "0.9rem",
          }}
        >
          {preview!.items.map((item) => (
            <div key={item.dishId} style={{ display: "flex", justifyContent: "space-between", fontSize: "0.88rem" }}>
              <span>
                <strong>{item.quantity}×</strong> {item.name}
              </span>
              <span>{formatINR(item.lineTotal)}</span>
            </div>
          ))}
          <div style={{ borderTop: "1px solid var(--border)", marginTop: "0.35rem", paddingTop: "0.5rem", display: "flex", flexDirection: "column", gap: "0.25rem", fontSize: "0.84rem", color: "var(--text-secondary)" }}>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Subtotal</span>
              <span>{formatINR(preview!.pricing.subtotalMinor / 100)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>GST (5%)</span>
              <span>{formatINR(preview!.pricing.taxMinor / 100)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between" }}>
              <span>Delivery</span>
              <span>{formatINR(preview!.pricing.deliveryFeeMinor / 100)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, fontSize: "1rem", color: "var(--text)", paddingTop: "0.3rem" }}>
              <span>Final Total</span>
              <span>{formatINR(preview!.pricing.total)}</span>
            </div>
          </div>
        </div>

        {preview!.requiresHighValueConfirmation && (
          <label
            className="alert alert-warn"
            style={{ cursor: "pointer", marginBottom: "0.9rem", alignItems: "center" }}
          >
            <input
              type="checkbox"
              checked={highValueAck}
              onChange={(e) => setHighValueAck(e.target.checked)}
              style={{ width: 16, height: 16, accentColor: "var(--brand)" }}
            />
            <span style={{ fontSize: "0.84rem" }}>
              <AlertTriangle size={13} style={{ verticalAlign: "middle", marginRight: 4 }} />
              This order exceeds ₹2,000. I explicitly confirm placing this high-value order.
            </span>
          </label>
        )}

        {error && (
          <div className="alert alert-error" role="alert" style={{ marginBottom: "0.9rem" }}>
            {error}
          </div>
        )}

        <div style={{ display: "flex", gap: "0.65rem" }}>
          <button
            type="button"
            className="btn btn-secondary"
            style={{ flex: 1 }}
            disabled={submitting}
            onClick={handleClose}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            style={{ flex: 1.4 }}
            disabled={
              submitting ||
              expired ||
              (preview!.requiresHighValueConfirmation && !highValueAck)
            }
            onClick={() => void handleConfirmOrder()}
          >
            {submitting ? (
              <>
                <Loader2 size={15} className="spin" /> Placing Order...
              </>
            ) : (
              `Confirm & Place Order • ${formatINR(preview!.pricing.total)}`
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
