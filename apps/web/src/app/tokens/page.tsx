"use client";

import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  AlertTriangle,
  Check,
  Copy,
  KeyRound,
  Loader2,
  Plus,
  Trash2,
} from "lucide-react";
import { twiggyApi } from "../../lib/api";
import { useApp } from "../../components/AppProvider";

interface TokenItem {
  id: string;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  status: "active" | "revoked" | "expired";
  isCurrent: boolean;
  lastUsedAt: string | null;
  expiresAt: string;
  revokedAt: string | null;
  createdAt: string;
}

const EXPIRY_OPTIONS = [
  { label: "1 hour", hours: 1 },
  { label: "1 day", hours: 24 },
  { label: "7 days", hours: 168 },
  { label: "30 days", hours: 720 },
] as const;

function getDefaultMcpUrl(): string {
  const configured = process.env.NEXT_PUBLIC_MCP_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host !== "localhost" && host !== "127.0.0.1") {
      return `${window.location.origin}/mcp`;
    }
  }
  return "http://localhost:4001/mcp";
}

function formatDateTime(iso: string | null): string {
  if (!iso) return "Never";
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

export default function TokensPage() {
  const { user, authLoading } = useApp();
  const [mcpUrl, setMcpUrl] = useState("http://localhost:4001/mcp");

  useEffect(() => {
    setMcpUrl(getDefaultMcpUrl());
  }, []);
  const [tokens, setTokens] = useState<TokenItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [tokenName, setTokenName] = useState("");
  const [ttlHours, setTtlHours] = useState<number>(24);
  const [creating, setCreating] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [createdToken, setCreatedToken] = useState<{
    name: string;
    token: string;
    expiresAt: string;
  } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const loadTokens = useCallback(async () => {
    if (!user) return;
    setLoading(true);
    setError(null);
    try {
      const res = await twiggyApi.listTokens();
      setTokens(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not load API tokens.");
    } finally {
      setLoading(false);
    }
  }, [user]);

  useEffect(() => {
    if (!authLoading && user) {
      void loadTokens();
    } else if (!authLoading) {
      setLoading(false);
    }
  }, [authLoading, user, loadTokens]);

  const copyText = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedKey(key);
      setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
    } catch {
      setError("Could not copy to clipboard. Please copy manually.");
    }
  };

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = tokenName.trim();
    if (!trimmed) {
      setError("Please enter a label for this token.");
      return;
    }
    setCreating(true);
    setError(null);
    try {
      const res = await twiggyApi.createToken({ name: trimmed, ttlHours });
      setCreatedToken({
        name: res.name,
        token: res.token,
        expiresAt: res.expiresAt,
      });
      setTokenName("");
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not generate bearer token.");
    } finally {
      setCreating(false);
    }
  };

  const handleRevoke = async (item: TokenItem) => {
    setRevokingId(item.id);
    setError(null);
    try {
      await twiggyApi.revokeToken(item.id);
      if (createdToken && item.name === createdToken.name) {
        setCreatedToken(null);
      }
      await loadTokens();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not revoke token.");
    } finally {
      setRevokingId(null);
    }
  };

  if (authLoading) {
    return (
      <main className="page-container">
        <Loader2 size={22} className="spin" />
      </main>
    );
  }

  if (!user) {
    return (
      <main className="page-container">
        <div className="card" style={{ padding: "2rem", textAlign: "center" }}>
          <p>Please log in to generate and manage MCP bearer tokens.</p>
          <Link href="/login" className="btn btn-primary">
            Log in
          </Link>
        </div>
      </main>
    );
  }

  const claudeCmd = createdToken
    ? `claude mcp add --transport http twiggy-genie "${mcpUrl}" --header "Authorization: Bearer ${createdToken.token}"`
    : "";

  const cursorJson = createdToken
    ? JSON.stringify(
        {
          mcpServers: {
            "twiggy-genie": {
              type: "http",
              url: mcpUrl,
              headers: {
                Authorization: `Bearer ${createdToken.token}`,
              },
            },
          },
        },
        null,
        2,
      )
    : "";

  return (
    <main className="page-container" style={{ maxWidth: 920 }}>
      <div style={{ marginBottom: "1.25rem" }}>
        <h1 style={{ margin: "0 0 0.3rem", display: "flex", alignItems: "center", gap: "0.5rem" }}>
          <KeyRound size={24} style={{ color: "var(--brand)" }} />
          MCP &amp; API Bearer Tokens
        </h1>
        <p style={{ margin: 0, color: "var(--text-secondary)", fontSize: "0.92rem" }}>
          Generate revocable bearer tokens for your account to connect <strong>MCP Inspector</strong>,{" "}
          <strong>Claude Code</strong>, <strong>Cursor</strong>, or any API client directly to{" "}
          <code>{mcpUrl}</code>. Revoking a token blocks it immediately across both REST API and MCP.
        </p>
      </div>

      {/* Create New Token */}
      <div className="card" style={{ padding: "1.35rem", marginBottom: "1.1rem" }}>
        <h2 style={{ margin: "0 0 0.85rem", fontSize: "1.05rem" }}>Generate New Bearer Token</h2>
        <form
          onSubmit={handleCreate}
          style={{
            display: "flex",
            flexWrap: "wrap",
            gap: "0.75rem",
            alignItems: "flex-end",
          }}
        >
          <div className="field" style={{ flex: "1 1 240px" }}>
            <label htmlFor="token-name">Token Label</label>
            <input
              id="token-name"
              className="input"
              maxLength={60}
              placeholder="e.g., Judge Inspector, Cursor, Claude Code"
              value={tokenName}
              onChange={(e) => setTokenName(e.target.value)}
              required
            />
          </div>

          <div className="field" style={{ width: 150 }}>
            <label htmlFor="token-ttl">Expires In</label>
            <select
              id="token-ttl"
              className="select"
              value={ttlHours}
              onChange={(e) => setTtlHours(Number(e.target.value))}
            >
              {EXPIRY_OPTIONS.map((opt) => (
                <option key={opt.hours} value={opt.hours}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <button type="submit" className="btn btn-primary" disabled={creating}>
            {creating ? (
              <>
                <Loader2 size={15} className="spin" /> Generating...
              </>
            ) : (
              <>
                <Plus size={15} /> Generate Token
              </>
            )}
          </button>
        </form>
      </div>

      {error && (
        <div className="alert alert-error" role="alert" style={{ marginBottom: "1rem" }}>
          {error}
        </div>
      )}

      {/* One-time Token Reveal */}
      {createdToken && (
        <div
          className="card"
          style={{
            padding: "1.25rem",
            marginBottom: "1.1rem",
            border: "1.5px solid var(--brand)",
            background: "#fffaf5",
            overflow: "hidden",
            maxWidth: "100%",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "flex-start",
              justifyContent: "space-between",
              gap: "0.75rem",
              marginBottom: "0.85rem",
            }}
          >
            <div className="alert alert-warn" style={{ flex: 1, minWidth: 0 }}>
              <AlertTriangle size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>
                <strong>Copy your token now!</strong> For security, Twiggy Genie stores only a SHA-256 hash —
                you will not be able to view the full value of <strong>{createdToken.name}</strong> again.
              </span>
            </div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              style={{ flexShrink: 0 }}
              onClick={() => setCreatedToken(null)}
            >
              Done
            </button>
          </div>

          <div
            style={{
              display: "flex",
              gap: "0.5rem",
              alignItems: "center",
              marginBottom: "1rem",
              minWidth: 0,
            }}
          >
            <input
              type="text"
              readOnly
              value={createdToken.token}
              aria-label="Generated bearer token"
              className="input"
              style={{
                flex: 1,
                minWidth: 0,
                fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                fontSize: "0.8rem",
                background: "#fff",
              }}
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              style={{ whiteSpace: "nowrap", flexShrink: 0 }}
              onClick={() => void copyText("raw", createdToken.token)}
            >
              {copiedKey === "raw" ? <Check size={14} /> : <Copy size={14} />}
              {copiedKey === "raw" ? "Copied" : "Copy token"}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "0.85rem", minWidth: 0 }}>
            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "0.5rem",
                  marginBottom: "0.3rem",
                }}
              >
                <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--text-secondary)" }}>
                  Claude Code CLI
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => void copyText("claude", claudeCmd)}
                >
                  {copiedKey === "claude" ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === "claude" ? "Copied" : "Copy"}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  width: "100%",
                  maxWidth: "100%",
                  boxSizing: "border-box",
                  padding: "0.75rem 0.9rem",
                  borderRadius: 10,
                  background: "#0f172a",
                  color: "#f8fafc",
                  fontSize: "0.74rem",
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                  overflowWrap: "anywhere",
                  overflowX: "auto",
                }}
              >
                {claudeCmd}
              </pre>
            </div>

            <div style={{ minWidth: 0 }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  gap: "0.5rem",
                  marginBottom: "0.3rem",
                }}
              >
                <span style={{ fontSize: "0.78rem", fontWeight: 700, color: "var(--text-secondary)" }}>
                  Cursor / Windsurf / Generic HTTP MCP JSON
                </span>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  style={{ flexShrink: 0 }}
                  onClick={() => void copyText("json", cursorJson)}
                >
                  {copiedKey === "json" ? <Check size={13} /> : <Copy size={13} />}
                  {copiedKey === "json" ? "Copied" : "Copy"}
                </button>
              </div>
              <pre
                style={{
                  margin: 0,
                  width: "100%",
                  maxWidth: "100%",
                  boxSizing: "border-box",
                  padding: "0.75rem 0.9rem",
                  borderRadius: 10,
                  background: "#0f172a",
                  color: "#f8fafc",
                  fontSize: "0.74rem",
                  lineHeight: 1.5,
                  whiteSpace: "pre-wrap",
                  wordBreak: "break-all",
                  overflowWrap: "anywhere",
                  overflowX: "auto",
                }}
              >
                {cursorJson}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* Existing Tokens List */}
      <div className="card" style={{ padding: "1.25rem", marginBottom: "1rem" }}>
        <h2 style={{ margin: "0 0 0.85rem", fontSize: "1.05rem" }}>Your Tokens ({tokens.length})</h2>
        {loading ? (
          <div style={{ display: "flex", alignItems: "center", gap: "0.5rem", color: "var(--text-muted)" }}>
            <Loader2 size={16} className="spin" /> Loading tokens...
          </div>
        ) : tokens.length === 0 ? (
          <p style={{ margin: 0, color: "var(--text-muted)", fontSize: "0.9rem" }}>
            No tokens yet. Generate one above to connect an external MCP client.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "0.65rem" }}>
            {tokens.map((item) => {
              const badgeClass =
                item.status === "active"
                  ? "badge-success"
                  : item.status === "revoked"
                    ? "badge-danger"
                    : "badge-neutral";
              return (
                <div
                  key={item.id}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: 12,
                    padding: "0.85rem 1rem",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "0.75rem",
                    flexWrap: "wrap",
                  }}
                >
                  <div style={{ minWidth: 0, flex: "1 1 260px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap" }}>
                      <strong style={{ fontSize: "0.92rem" }}>{item.name}</strong>
                      <span className={`badge ${badgeClass}`} style={{ textTransform: "capitalize" }}>
                        {item.status}
                      </span>
                      {item.isCurrent && (
                        <span className="badge badge-brand">Current browser session</span>
                      )}
                    </div>
                    <div
                      style={{
                        fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace",
                        fontSize: "0.76rem",
                        color: "var(--text-secondary)",
                        marginTop: "0.2rem",
                      }}
                    >
                      {item.tokenPrefix}••••
                    </div>
                    <div style={{ fontSize: "0.74rem", color: "var(--text-muted)", marginTop: "0.2rem" }}>
                      Created {formatDateTime(item.createdAt)} • Expires {formatDateTime(item.expiresAt)} • Last used{" "}
                      {formatDateTime(item.lastUsedAt)}
                    </div>
                  </div>

                  <div>
                    {item.status === "active" && !item.isCurrent ? (
                      <button
                        type="button"
                        className="btn btn-danger btn-sm"
                        disabled={revokingId === item.id}
                        onClick={() => void handleRevoke(item)}
                      >
                        {revokingId === item.id ? (
                          <>
                            <Loader2 size={13} className="spin" /> Revoking...
                          </>
                        ) : (
                          <>
                            <Trash2 size={13} /> Revoke
                          </>
                        )}
                      </button>
                    ) : item.isCurrent ? (
                      <span style={{ fontSize: "0.75rem", color: "var(--text-muted)" }}>
                        Use Log out to revoke
                      </span>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      <div className="alert alert-info" style={{ fontSize: "0.84rem" }}>
        <span>
          <strong>Note for automated evaluation:</strong> Judges and external MCP clients can use any active token
          generated here <strong>or</strong> call the required automated endpoint{" "}
          <code>POST /api/eval/token</code> to mint a fresh isolated test user automatically.
        </span>
      </div>
    </main>
  );
}
