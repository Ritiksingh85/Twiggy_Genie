import { ERROR_CODES } from "@twiggy/shared";

export interface CommerceApiErrorBody {
  error: {
    code: string;
    message: string;
    details?: unknown;
    correlationId?: string;
  };
}

export type CommerceApiResult<T> =
  | { ok: true; status: number; data: T }
  | { ok: false; status: number; errorBody: CommerceApiErrorBody };

export interface CommerceClientOptions {
  apiBaseUrl: string;
  bearerToken: string;
  correlationId: string;
  timeoutMs?: number;
}

/**
 * Thin typed HTTP client forwarding verified user bearer tokens to the Twiggy Commerce API.
 * Never bypasses Commerce API business rules or uses privileged credentials.
 */
export class CommerceApiClient {
  private readonly baseUrl: string;
  private readonly bearerToken: string;
  private readonly correlationId: string;
  private readonly timeoutMs: number;

  constructor(options: CommerceClientOptions) {
    this.baseUrl = options.apiBaseUrl.replace(/\/+$/, "");
    this.bearerToken = options.bearerToken;
    this.correlationId = options.correlationId;
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async request<T>(params: {
    method: "GET" | "POST" | "PATCH" | "DELETE";
    path: string;
    query?: Record<string, string | number | boolean | undefined>;
    body?: unknown;
    idempotencyKey?: string;
  }): Promise<CommerceApiResult<T>> {
    const url = new URL(`${this.baseUrl}${params.path}`);
    if (params.query) {
      for (const [k, v] of Object.entries(params.query)) {
        if (v !== undefined) {
          url.searchParams.set(k, String(v));
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${this.bearerToken}`,
        Accept: "application/json",
        "X-Correlation-Id": this.correlationId,
        "X-Client-Type": "MCP_EXTERNAL",
      };
      if (params.body !== undefined) {
        headers["Content-Type"] = "application/json";
      }
      if (params.idempotencyKey) {
        headers["Idempotency-Key"] = params.idempotencyKey;
      }

      const response = await fetch(url, {
        method: params.method,
        headers,
        body: params.body !== undefined ? JSON.stringify(params.body) : undefined,
        signal: controller.signal,
      });

      const text = await response.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }

      if (response.ok) {
        return { ok: true, status: response.status, data: parsed as T };
      }

      if (
        parsed &&
        typeof parsed === "object" &&
        "error" in parsed &&
        typeof (parsed as CommerceApiErrorBody).error?.code === "string"
      ) {
        return {
          ok: false,
          status: response.status,
          errorBody: parsed as CommerceApiErrorBody,
        };
      }

      return {
        ok: false,
        status: response.status,
        errorBody: {
          error: {
            code: ERROR_CODES.INTERNAL_ERROR,
            message: `Commerce API returned HTTP ${response.status}.`,
            correlationId: this.correlationId,
          },
        },
      };
    } catch (err) {
      const isAbort = err instanceof Error && err.name === "AbortError";
      return {
        ok: false,
        status: 503,
        errorBody: {
          error: {
            code: ERROR_CODES.UPSTREAM_UNAVAILABLE,
            message: isAbort
              ? "Twiggy Commerce API request timed out."
              : "Twiggy Commerce API is currently unreachable.",
            correlationId: this.correlationId,
          },
        },
      };
    } finally {
      clearTimeout(timer);
    }
  }
}
