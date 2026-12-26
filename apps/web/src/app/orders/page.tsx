"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Loader2, Package, RefreshCw } from "lucide-react";
import { formatINR, twiggyApi } from "../../lib/api";
import type { OrderData } from "../../lib/types";
import { useApp } from "../../components/AppProvider";

const ORDER_STEPS = [
  "PLACED",
  "ACCEPTED",
  "PREPARING",
  "OUT_FOR_DELIVERY",
  "DELIVERED",
] as const;

function formatStatusLabel(status: string): string {
  return status.replace(/_/g, " ");
}

function getStatusBadgeStyle(status: string): { background: string; color: string } {
  if (status === "DELIVERED") return { background: "#dcfce7", color: "#166534" };
  if (status === "CANCELLED") return { background: "#fee2e2", color: "#991b1b" };
  return { background: "#ffedd5", color: "#9a3412" };
}

export default function OrdersPage() {
  const { user, authLoading } = useApp();
  const [orders, setOrders] = useState<OrderData[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadOrders = useCallback(async (isInitial = false) => {
    if (!user) return;
    if (isInitial) setLoading(true);
    else setRefreshing(true);
    try {
      const res = await twiggyApi.listOrders();
      setOrders(res.items ?? []);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load orders.");
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading && user) {
      void loadOrders(true);
    } else if (!authLoading && !user) {
      setLoading(false);
    }
  }, [authLoading, user, loadOrders]);

  // Auto-refresh while any order is still active
  useEffect(() => {
    const hasActive = orders.some(
      (o) => o.status !== "DELIVERED" && o.status !== "CANCELLED",
    );
    if (!hasActive) return;
    const id = setInterval(() => void loadOrders(false), 8000);
    return () => clearInterval(id);
  }, [orders, loadOrders]);

  if (authLoading || loading) {
    return (
      <main className="page-container" style={{ maxWidth: 760 }}>
        <div style={{ display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <Loader2 size={20} className="spin" /> Loading your orders...
        </div>
      </main>
    );
  }

  if (!user) {
    return (
      <main className="page-container" style={{ maxWidth: 760 }}>
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <p>Please log in to view and track your orders.</p>
          <Link href="/login" className="btn btn-primary">Log in</Link>
        </div>
      </main>
    );
  }

  return (
    <main className="page-container" style={{ maxWidth: 760 }}>
      <div
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "flex-start",
          gap: "0.75rem",
          marginBottom: "1.25rem",
          flexWrap: "wrap",
        }}
      >
        <div>
          <h1 style={{ margin: "0 0 0.25rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
            <Package size={24} /> My Orders
          </h1>
          <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.92rem" }}>
            Track live delivery status or cancel eligible orders.
          </p>
        </div>
        <button
          type="button"
          className="btn btn-secondary btn-sm"
          onClick={() => void loadOrders(false)}
          disabled={refreshing}
        >
          <RefreshCw size={14} className={refreshing ? "spin" : ""} /> Refresh
        </button>
      </div>

      {error && (
        <div className="alert alert-error" role="alert" style={{ marginBottom: "1rem" }}>
          {error}
        </div>
      )}

      {orders.length === 0 ? (
        <div className="card" style={{ padding: "2.25rem", textAlign: "center" }}>
          <p style={{ margin: "0 0 1rem", color: "var(--text-secondary)", fontSize: "0.95rem" }}>
            You haven&apos;t placed any orders yet.
          </p>
          <div style={{ display: "flex", justifyContent: "center", gap: "0.65rem", flexWrap: "wrap" }}>
            <Link href="/chat" className="btn btn-primary">Ask Genie</Link>
            <Link href="/" className="btn btn-secondary">Browse Restaurants</Link>
          </div>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "0.9rem" }}>
          {orders.map((order) => {
            const badge = getStatusBadgeStyle(order.status);
            const stepIdx = ORDER_STEPS.indexOf(
              order.status as (typeof ORDER_STEPS)[number],
            );
            const progressPct =
              order.status === "CANCELLED"
                ? 0
                : stepIdx >= 0
                  ? Math.round(((stepIdx + 1) / ORDER_STEPS.length) * 100)
                  : 0;
            const itemSummary = order.items
              .map((it) => `${it.quantity}× ${it.name}`)
              .join(", ");

            return (
              <div key={order.id} className="card" style={{ padding: "1.15rem 1.3rem" }}>
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "flex-start",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                      <strong style={{ fontSize: "1rem" }}>{order.restaurantName}</strong>
                      <span
                        style={{
                          fontSize: "0.72rem",
                          fontWeight: 700,
                          padding: "0.15rem 0.5rem",
                          borderRadius: 999,
                          background: badge.background,
                          color: badge.color,
                          letterSpacing: "0.02em",
                        }}
                      >
                        {formatStatusLabel(order.status)}
                      </span>
                    </div>
                    <div style={{ fontSize: "0.8rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
                      Order #{order.orderNumber} ·{" "}
                      {new Date(order.placedAt).toLocaleString("en-IN", {
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </div>
                  </div>
                  <strong style={{ fontSize: "1rem" }}>{formatINR(order.total)}</strong>
                </div>

                {itemSummary && (
                  <p style={{ margin: "0.55rem 0 0", fontSize: "0.87rem", color: "var(--text-secondary)" }}>
                    {itemSummary}
                  </p>
                )}

                {order.status !== "CANCELLED" && (
                  <div style={{ marginTop: "0.75rem" }}>
                    <div
                      style={{
                        height: 6,
                        borderRadius: 999,
                        background: "var(--border, #e5e7eb)",
                        overflow: "hidden",
                      }}
                    >
                      <div
                        style={{
                          width: `${progressPct}%`,
                          height: "100%",
                          borderRadius: 999,
                          background: order.status === "DELIVERED" ? "#16a34a" : "var(--brand, #ea580c)",
                          transition: "width 0.3s ease",
                        }}
                      />
                    </div>
                    <div
                      style={{
                        display: "flex",
                        justifyContent: "space-between",
                        fontSize: "0.7rem",
                        color: "var(--text-muted)",
                        marginTop: "0.25rem",
                      }}
                    >
                      <span>Placed</span>
                      <span>Preparing</span>
                      <span>Delivered</span>
                    </div>
                  </div>
                )}

                <div style={{ marginTop: "0.85rem", display: "flex", justifyContent: "flex-end" }}>
                  <Link href={`/orders/${order.id}`} className="btn btn-primary btn-sm">
                    Track Order <ArrowRight size={14} />
                  </Link>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </main>
  );
}
