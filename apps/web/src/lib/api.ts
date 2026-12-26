import type {
  CartData,
  DishItem,
  GenieResponse,
  OrderData,
  OrderPreview,
  RestaurantItem,
  ToolTraceItem,
  UserDiet,
  UserProfile,
} from "./types";

const TOKEN_STORAGE_KEY = "twiggy_genie_token";

function resolveApiBaseUrl(): string {
  const configured = process.env.NEXT_PUBLIC_API_BASE_URL?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (typeof window !== "undefined") {
    const host = window.location.hostname;
    if (host === "localhost" || host === "127.0.0.1") {
      return "http://localhost:4000";
    }
    // Single-URL production deployment (e.g., Vercel): call same-origin /api/*
    return "";
  }
  return "http://localhost:4000";
}

export const API_BASE_URL = resolveApiBaseUrl();

export class ApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details?: unknown;

  constructor(code: string, message: string, status: number, details?: unknown) {
    super(message);
    this.name = "ApiError";
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

export function getStoredToken(): string | null {
  if (typeof window === "undefined") return null;
  return window.localStorage.getItem(TOKEN_STORAGE_KEY);
}

export function setStoredToken(token: string | null): void {
  if (typeof window === "undefined") return;
  if (token) window.localStorage.setItem(TOKEN_STORAGE_KEY, token);
  else window.localStorage.removeItem(TOKEN_STORAGE_KEY);
}

export function formatINR(amount: number): string {
  return `₹${amount.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
}

export function formatMinorINR(minor: number): string {
  return formatINR(minor / 100);
}

async function apiFetch<T>(
  path: string,
  options: RequestInit & { token?: string | null } = {},
): Promise<T> {
  const token = options.token !== undefined ? options.token : getStoredToken();
  const headers: Record<string, string> = {
    Accept: "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (options.body !== undefined && !headers["Content-Type"]) {
    headers["Content-Type"] = "application/json";
  }
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const res = await fetch(`${API_BASE_URL}${path}`, {
    ...options,
    headers,
  });

  if (res.status === 204) {
    return undefined as T;
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    const err = data?.error;
    let message: string = err?.message ?? `Request failed (${res.status})`;
    if (err?.details && typeof err.details === "object" && !Array.isArray(err.details)) {
      const fieldMsgs = Object.entries(err.details as Record<string, unknown>)
        .flatMap(([field, msgs]) =>
          Array.isArray(msgs) && msgs.length > 0 ? [`${field}: ${msgs.join(", ")}`] : [],
        );
      if (fieldMsgs.length > 0) {
        message = `${message} (${fieldMsgs.join("; ")})`;
      }
    }
    throw new ApiError(
      err?.code ?? "REQUEST_FAILED",
      message,
      res.status,
      err?.details,
    );
  }
  return data as T;
}

export const twiggyApi = {
  signup: (body: {
    name: string;
    email: string;
    password: string;
    city: string;
    address?: string;
    diet: UserDiet;
    allergens: string[];
    defaultBudget?: number;
  }) =>
    apiFetch<{ token: string; user: UserProfile }>("/api/auth/signup", {
      method: "POST",
      body: JSON.stringify(body),
      token: null,
    }),

  login: (body: { email: string; password: string }) =>
    apiFetch<{ token: string; user: UserProfile }>("/api/auth/login", {
      method: "POST",
      body: JSON.stringify(body),
      token: null,
    }),

  logout: () => apiFetch<void>("/api/auth/logout", { method: "POST" }),

  listTokens: () =>
    apiFetch<{
      items: Array<{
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
      }>;
    }>("/api/auth/tokens"),

  createToken: (body: { name: string; ttlHours: number }) =>
    apiFetch<{
      id: string;
      name: string;
      token: string;
      tokenType: string;
      tokenPrefix: string;
      scopes: string[];
      expiresAt: string;
      expiresIn: number;
      createdAt: string;
    }>("/api/auth/tokens", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  revokeToken: (id: string) =>
    apiFetch<void>(`/api/auth/tokens/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  getProfile: () => apiFetch<UserProfile>("/api/profile"),

  updateProfile: (body: {
    name?: string;
    city?: string;
    address?: string;
    diet?: UserDiet;
    allergens?: string[];
    defaultBudget?: number;
  }) =>
    apiFetch<UserProfile>("/api/profile", {
      method: "PUT",
      body: JSON.stringify(body),
    }),

  searchRestaurants: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    return apiFetch<{
      items: RestaurantItem[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
      allergenSafetyStatus: string;
      warnings?: Array<{ allergen: string; message: string }>;
    }>(`/api/restaurants?${qs.toString()}`);
  },

  getRestaurant: (id: string) => apiFetch<RestaurantItem>(`/api/restaurants/${encodeURIComponent(id)}`),

  getMenu: (
    id: string,
    params: Record<string, string | number | boolean | undefined> = {},
    options?: { publicOnly?: boolean },
  ) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    return apiFetch<{
      restaurant: RestaurantItem;
      items: DishItem[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
      allergenSafetyStatus: string;
      warnings?: Array<{ allergen: string; message: string }>;
    }>(
      `/api/restaurants/${encodeURIComponent(id)}/menu?${qs.toString()}`,
      options?.publicOnly ? { token: null } : {},
    );
  },

  searchDishes: (params: Record<string, string | number | boolean | undefined>) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) {
      if (v !== undefined && v !== "") qs.set(k, String(v));
    }
    return apiFetch<{
      items: DishItem[];
      pagination: { page: number; pageSize: number; total: number; totalPages: number };
      allergenSafetyStatus: string;
      warnings?: Array<{ allergen: string; message: string }>;
    }>(`/api/dishes?${qs.toString()}`);
  },

  getCart: () => apiFetch<CartData>("/api/cart"),

  addCartItem: (body: { dishId: string; quantity: number; notes?: string; replaceCart?: boolean }) =>
    apiFetch<CartData>("/api/cart/items", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateCartItem: (id: string, body: { quantity: number; notes?: string | null }) =>
    apiFetch<CartData>(`/api/cart/items/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: JSON.stringify(body),
    }),

  removeCartItem: (id: string) =>
    apiFetch<CartData>(`/api/cart/items/${encodeURIComponent(id)}`, {
      method: "DELETE",
    }),

  clearCart: () => apiFetch<CartData>("/api/cart", { method: "DELETE" }),

  previewOrder: (body: { tipMinor?: number; allowBudgetOverride?: boolean } = {}) =>
    apiFetch<OrderPreview>("/api/orders/preview", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  placeOrder: (body: { confirmationId: string; confirmHighValue?: boolean }) =>
    apiFetch<OrderData>("/api/orders", {
      method: "POST",
      headers: { "Idempotency-Key": body.confirmationId },
      body: JSON.stringify(body),
    }),

  listOrders: () => apiFetch<{ items: OrderData[] }>("/api/orders"),

  getOrder: (id: string) => apiFetch<OrderData>(`/api/orders/${encodeURIComponent(id)}`),

  cancelOrder: (id: string, reason?: string) =>
    apiFetch<OrderData>(`/api/orders/${encodeURIComponent(id)}/cancel`, {
      method: "POST",
      body: JSON.stringify({ reason }),
    }),

  advanceOrderStatus: (id: string) =>
    apiFetch<OrderData>(`/api/orders/${encodeURIComponent(id)}/advance-status`, {
      method: "POST",
      body: JSON.stringify({}),
    }),

  chatGenie: (body: { sessionId?: string; message: string }) =>
    apiFetch<GenieResponse>("/api/genie/chat", {
      method: "POST",
      body: JSON.stringify(body),
    }),

  async streamGenie(
    body: { sessionId?: string; message: string },
    handlers: {
      onTool?: (tool: ToolTraceItem) => void;
      onToken?: (delta: string) => void;
      onComplete?: (response: GenieResponse) => void;
    },
  ): Promise<GenieResponse> {
    const token = getStoredToken();
    const res = await fetch(`${API_BASE_URL}/api/genie/chat/stream`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: JSON.stringify(body),
    });

    if (!res.ok || !res.body) {
      const errData = await res.json().catch(() => null);
      throw new ApiError(
        errData?.error?.code ?? "STREAM_FAILED",
        errData?.error?.message ?? `Genie stream failed (${res.status})`,
        res.status,
      );
    }

    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let finalResponse: GenieResponse | null = null;

    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });

      const frames = buffer.split("\n\n");
      buffer = frames.pop() ?? "";

      for (const frame of frames) {
        const lines = frame.split("\n");
        let eventName = "message";
        let dataRaw = "";
        for (const line of lines) {
          if (line.startsWith("event:")) eventName = line.slice(6).trim();
          if (line.startsWith("data:")) dataRaw += line.slice(5).trim();
        }
        if (!dataRaw) continue;
        const payload = JSON.parse(dataRaw);
        if (eventName === "tool") handlers.onTool?.(payload as ToolTraceItem);
        else if (eventName === "token") handlers.onToken?.(String(payload.delta ?? ""));
        else if (eventName === "complete") {
          finalResponse = payload as GenieResponse;
          handlers.onComplete?.(finalResponse);
        } else if (eventName === "error") {
          throw new ApiError(
            payload?.error?.code ?? "GENIE_ERROR",
            payload?.error?.message ?? "Genie error",
            500,
          );
        }
      }
    }

    if (!finalResponse) {
      throw new ApiError("STREAM_INCOMPLETE", "Genie stream ended before completion.", 502);
    }
    return finalResponse;
  },

  getVoiceStatus: () =>
    apiFetch<{
      configured: boolean;
      sttModel: string;
      sttMode: string;
      ttsModel: string;
      ttsSpeaker: string;
      ttsLanguage: string;
      supportedLanguages: string[];
    }>("/api/voice/status"),

  async speechToText(
    audioBlob: Blob,
    options?: { mode?: "transcribe" | "translate" | "verbatim" | "translit" | "codemix"; languageCode?: string },
  ): Promise<{
    transcript: string;
    languageCode: string | null;
    languageProbability: number | null;
    requestId: string | null;
    mode: string;
  }> {
    const token = getStoredToken();
    const qs = new URLSearchParams();
    if (options?.mode) qs.set("mode", options.mode);
    if (options?.languageCode && options.languageCode !== "auto") {
      qs.set("languageCode", options.languageCode);
    }
    const query = qs.toString();
    const res = await fetch(`${API_BASE_URL}/api/voice/stt${query ? `?${query}` : ""}`, {
      method: "POST",
      headers: {
        "Content-Type": audioBlob.type || "audio/webm",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: audioBlob,
    });
    const payload = await res.json().catch(() => null);
    if (!res.ok) {
      throw new ApiError(
        payload?.error?.code ?? "STT_FAILED",
        payload?.error?.message ?? `Voice transcription failed (${res.status})`,
        res.status,
      );
    }
    return payload;
  },

  textToSpeech: (body: { text: string; languageCode?: string; speaker?: string; pace?: number }) =>
    apiFetch<{
      audioBase64: string;
      mimeType: string;
      languageCode: string;
      speaker: string;
      requestId: string | null;
    }>("/api/voice/tts", {
      method: "POST",
      body: JSON.stringify(body),
    }),
};
