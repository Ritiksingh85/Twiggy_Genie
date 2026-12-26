"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useState } from "react";
import {
  ArrowLeft,
  Check,
  Clock,
  Loader2,
  MapPin,
  Package,
  XCircle,
} from "lucide-react";
import { formatINR, twiggyApi } from "../../../lib/api";
import type { OrderData } from "../../../lib/types";
import { useApp } from "../../../components/AppProvider";

const STEPS = [
  { key: "PLACED", label: "Placed" },
  { key: "ACCEPTED", label: "Accepted" },
  { key: "PREPARING", label: "Preparing" },
  { key: "OUT_FOR_DELIVERY", label: "Out for Delivery" },
  { key: "DELIVERED", label: "Delivered" },
] as const;

export default function OrderTrackingPage() {
  const params = useParams<{ id: string }>();
  const { user, authLoading } = useApp();
  const [order, setOrder] = useState<OrderData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [cancelling, setCancelling] = useState(false);

  const loadOrder = useCallback(async () => {
    if (!user) return;
    try {
      const data = await twiggyApi.getOrder(params.id);
      setOrder(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load order.");
    } finally {
      setLoading(false);
    }
  }, [params.id, user]);

  useEffect(() => {
    if (!authLoading && user) {
      void loadOrder();
    } else if (!authLoading && !user) {
      setLoading(false);
    }
  }, [authLoading, user, loadOrder]);

  // Auto-poll live order tracking while order is active
  useEffect(() => {
    if (!order || order.status === "DELIVERED" || order.status === "CANCELLED") return;
    const id = setInterval(() => void loadOrder(), 5000);
    return () => clearInterval(id);
  }, [order, loadOrder]);

  const handleCancel = async () => {
    if (!order || !order.canCancel || cancelling) return;
    setCancelling(true);
    setError(null);
    try {
      const updated = await twiggyApi.cancelOrder(order.id, "Cancelled by user from tracking page");
      setOrder(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not cancel order.");
    } finally {
      setCancelling(false);
    }
  };

  if (authLoading || loading) {
    return (
      <main className="page-container">
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <Loader2 size={18} className="spin" /> Loading order tracking...
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="page-container">
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <p>Please log in to track your order.</p>
          <Link href="/login" className="btn btn-primary">Log in</Link>
        </div>
      </main>
    );
  }

  if (error && !order) {
    return (
      <main className="page-container">
        <div className="alert alert-error" role="alert">{error}</div>
      </main>
    );
  }

  if (!order) return null;

  const activeIdx = STEPS.findIndex((s) => s.key === order.status);
  const cancelled = order.status === "CANCELLED";

  return (
    <main className="page-container" style={{ maxWidth: 820 }}>
      <Link href="/orders" className="btn btn-ghost btn-sm" style={{ marginBottom: "0.75rem" }}>
        <ArrowLeft size={14} /> Back to Orders
      </Link>

      <div className="card" style={{ padding: "1.5rem", marginBottom: "1rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", flexWrap: "wrap", gap: "0.75rem" }}>
          <div>
            <h1 style={{ margin: "0 0 0.2rem", fontSize: "1.45rem" }}>
              Order {order.orderNumber}
            </h1>
            <div style={{ color: "var(--text-secondary)", fontSize: "0.92rem" }}>
              {order.restaurantName}
            </div>
          </div>
          <span
            className={`badge ${
              cancelled ? "badge-danger" : order.status === "DELIVERED" ? "badge-success" : "badge-brand"
            }`}
            style={{ fontSize: "0.82rem", padding: "0.3rem 0.75rem" }}
          >
            {order.status.replaceAll("_", " ")}
          </span>
        </div>

        {cancelled ? (
          <div className="alert alert-error" style={{ marginTop: "1rem" }}>
            <XCircle size={18} />
            <span>
              Order cancelled{order.cancelReason ? `: ${order.cancelReason}` : "."}
            </span>
          </div>
        ) : (
          <div className="stepper" aria-label="Order status progress">
            {STEPS.map((step, idx) => {
              const done = idx < activeIdx || order.status === "DELIVERED";
              const active = idx === activeIdx;
              return (
                <div
                  key={step.key}
                  className={`step-item ${done ? "done" : ""} ${active ? "active" : ""}`}
                >
                  <div className="step-dot">
                    {done ? <Check size={14} /> : idx + 1}
                  </div>
                  <span>{step.label}</span>
                </div>
              );
            })}
          </div>
        )}

        <div style={{ display: "flex", alignItems: "center", gap: "0.4rem", color: "var(--text-muted)", fontSize: "0.86rem" }}>
          <MapPin size={14} />
          <span>{order.deliveryAddress.line1}, {order.deliveryAddress.city}</span>
        </div>

        {error && (
          <div className="alert alert-error" role="alert" style={{ marginTop: "0.9rem" }}>
            {error}
          </div>
        )}

        {order.canCancel && (
          <div style={{ marginTop: "1rem" }}>
            <button
              type="button"
              className="btn btn-danger btn-sm"
              disabled={cancelling}
              onClick={() => void handleCancel()}
            >
              {cancelling ? <><Loader2 size={14} className="spin" /> Cancelling...</> : "Cancel Order"}
            </button>
          </div>
        )}
      </div>

      <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(280px, 1fr))", gap: "1rem" }}>
        <div className="card" style={{ padding: "1.25rem" }}>
          <h2 style={{ margin: "0 0 0.75rem", fontSize: "1rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Package size={16} /> Order Items
          </h2>
          {order.items.map((item) => (
            <div key={item.id} style={{ display: "flex", justifyContent: "space-between", fontSize: "0.88rem", padding: "0.35rem 0", borderBottom: "1px solid var(--border)" }}>
              <span>
                <strong>{item.quantity}×</strong> {item.name}
              </span>
              <span>{formatINR(item.lineTotal)}</span>
            </div>
          ))}
          <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 800, marginTop: "0.75rem" }}>
            <span>Total</span>
            <span>{formatINR(order.total)}</span>
          </div>
        </div>

        <div className="card" style={{ padding: "1.25rem" }}>
          <h2 style={{ margin: "0 0 0.75rem", fontSize: "1rem", display: "flex", alignItems: "center", gap: "0.4rem" }}>
            <Clock size={16} /> Timeline
          </h2>
          <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
            {order.events.map((ev) => (
              <div key={ev.id} style={{ fontSize: "0.84rem" }}>
                <div style={{ fontWeight: 700 }}>{ev.toStatus.replaceAll("_", " ")}</div>
                {ev.note && <div style={{ color: "var(--text-secondary)" }}>{ev.note}</div>}
                <div style={{ color: "var(--text-muted)", fontSize: "0.75rem" }}>
                  {new Date(ev.createdAt).toLocaleString()}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </main>
  );
}
