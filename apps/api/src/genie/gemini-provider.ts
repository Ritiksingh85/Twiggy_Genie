import crypto from "node:crypto";
import type { LlmGenerateParams, LlmProvider, LlmTurnResult } from "./types.js";

type RawGeminiContent = {
  role?: string;
  parts?: Array<Record<string, unknown>>;
};

/**
 * Gemini API tool-calling adapter using the official REST endpoint directly
 * so Gemini 3.x `thoughtSignature` fields inside `functionCall` parts are
 * preserved verbatim across multi-step tool loops (older `@google/genai`
 * releases strip those fields).
 *
 * Reads GEMINI_API_KEY strictly from environment configuration (never hardcoded).
 */
export class GeminiLlmProvider implements LlmProvider {
  private readonly apiKey: string;
  private readonly model: string;
  private readonly turnHistories = new Map<
    string,
    { history: RawGeminiContent[]; seenScratchpadLen: number }
  >();

  constructor(params: { apiKey: string; model?: string }) {
    if (!params.apiKey || params.apiKey.trim().length === 0) {
      throw new Error("GEMINI_API_KEY is required to initialize GeminiLlmProvider.");
    }
    this.apiKey = params.apiKey;
    this.model = params.model ?? "gemini-3.5-flash-lite";
  }

  async generateTurn(params: LlmGenerateParams): Promise<LlmTurnResult> {
    const declarations = params.tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parametersJsonSchema: tool.inputSchema,
    }));

    const turnKey = `${params.state.sessionId}:${params.userMessage}`;
    let entry = this.turnHistories.get(turnKey);
    if (params.turnScratchpad.length === 0 || !entry) {
      const base: RawGeminiContent[] = [];
      for (const msg of params.state.messages.slice(-16)) {
        if (msg.role === "user") {
          base.push({ role: "user", parts: [{ text: msg.content }] });
        } else if (msg.role === "assistant") {
          base.push({ role: "model", parts: [{ text: msg.content }] });
        }
      }
      base.push({ role: "user", parts: [{ text: params.userMessage }] });
      entry = { history: base, seenScratchpadLen: 0 };
      this.turnHistories.set(turnKey, entry);
      if (this.turnHistories.size > 200) {
        const oldestKey = this.turnHistories.keys().next().value;
        if (oldestKey !== undefined) this.turnHistories.delete(oldestKey);
      }
    } else if (params.turnScratchpad.length > entry.seenScratchpadLen) {
      const newSteps = params.turnScratchpad.slice(entry.seenScratchpadLen);
      entry.history.push({
        role: "user",
        parts: newSteps.map((step) => ({
          functionResponse: {
            name: step.toolCall.name,
            response: step.result.data,
          },
        })),
      });
      entry.seenScratchpadLen = params.turnScratchpad.length;
    }

    const profileContext = [
      `AUTHENTICATED USER PROFILE DEFAULTS:`,
      `- city: ${params.userProfile.city}`,
      `- diet: ${params.userProfile.diet}`,
      `- allergens: ${params.userProfile.allergens.length > 0 ? params.userProfile.allergens.join(", ") : "none declared"}`,
      `- defaultBudget: ${params.userProfile.currency} ${params.userProfile.defaultBudget}`,
      params.state.pendingConfirmation
        ? `- pendingConfirmation: ${JSON.stringify({
            confirmationId: params.state.pendingConfirmation.confirmationId,
            expiresAt: params.state.pendingConfirmation.expiresAt,
            totalINR: Number((params.state.pendingConfirmation.totalMinor / 100).toFixed(2)),
            requiresHighValueConfirmation:
              params.state.pendingConfirmation.requiresHighValueConfirmation,
            shownToUser: params.state.pendingConfirmation.shownToUser,
          })}`
        : `- pendingConfirmation: none`,
      params.state.lastOrderId ? `- lastOrderId: ${params.state.lastOrderId}` : "",
    ]
      .filter(Boolean)
      .join("\n");

    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(this.model)}:generateContent`;
    const bodyJson = JSON.stringify({
      systemInstruction: {
        parts: [{ text: `${params.systemPrompt}\n\n${profileContext}` }],
      },
      contents: entry.history,
      tools: [{ functionDeclarations: declarations }],
      generationConfig: { temperature: 0.1 },
    });

    let res: Response | null = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": this.apiKey,
        },
        body: bodyJson,
        signal: AbortSignal.timeout(30_000),
      });
      if (
        res.ok ||
        attempt === 1 ||
        ![429, 502, 503, 504].includes(res.status)
      ) {
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 400));
    }

    if (!res || !res.ok) {
      const status = res?.status ?? 0;
      const errText = res ? await res.text() : "No response";
      throw new Error(
        `Gemini API HTTP ${status}: ${errText.replace(/AIza[0-9A-Za-z_-]+/g, "[REDACTED]").slice(0, 400)}`,
      );
    }

    const json = (await res.json()) as {
      candidates?: Array<{ content?: RawGeminiContent }>;
    };

    const candidateContent = json.candidates?.[0]?.content;
    const parts = candidateContent?.parts ?? [];
    const textPart = parts
      .filter((p) => typeof p.text === "string")
      .map((p) => p.text as string)
      .join("");
    const fcParts = parts.filter(
      (p) => p.functionCall && typeof p.functionCall === "object",
    );

    if (fcParts.length > 0) {
      if (candidateContent) {
        entry.history.push(candidateContent);
      }
      return {
        text: textPart || undefined,
        toolCalls: fcParts.map((p) => {
          const fc = p.functionCall as {
            id?: string;
            name?: string;
            args?: Record<string, unknown>;
          };
          return {
            id: fc.id ?? crypto.randomUUID(),
            name: fc.name ?? "",
            args: fc.args ?? {},
          };
        }),
      };
    }

    this.turnHistories.delete(turnKey);
    return {
      text: textPart || "I could not generate a response. Please try again.",
      toolCalls: [],
    };
  }
}
