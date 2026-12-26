import { ERROR_CODES } from "@twiggy/shared";
import { validateAgentToolCall } from "./confirmation-guard.js";
import { GENIE_SYSTEM_PROMPT } from "./prompts.js";
import type { ConversationStateManager } from "./state-manager.js";
import type {
  GenieChatResponse,
  GenieToolCallResult,
  GenieToolGateway,
  GenieUiCards,
  LlmProvider,
  LlmToolCall,
  LlmUserProfileContext,
} from "./types.js";

const MAX_TOOL_ITERATIONS = 10;
const DELIVERY_FEE_MINOR = 3000; // INR 30 flat delivery fee (mirrors backend pricing)
const GST_RATE = 0.05; // 5% GST (mirrors backend pricing)

/**
 * Extracts an explicit inline budget cap stated by the user in INR
 * (e.g., "under 300", "under ₹300", "below Rs. 350", "within 250", "max 200").
 */
export function extractInlineMaxBudgetINR(message: string): number | null {
  const m = message.match(
    /\b(?:under|below|within|max(?:imum)?|at\s+most|less\s+than|budget(?:\s+of|\s+is)?)\s*(?:₹|rs\.?|inr)?\s*(\d{2,6})\b/i,
  );
  if (!m) return null;
  const val = Number(m[1]);
  return Number.isFinite(val) && val > 0 ? val : null;
}

export interface GenieAgentDeps {
  llm: LlmProvider;
  stateManager: ConversationStateManager;
  createToolGateway: (bearerToken: string, correlationId: string) => GenieToolGateway;
  now?: () => number;
}

/**
 * Genie conversational food-ordering orchestrator.
 * - Uses MCP tools exclusively for ALL commerce operations (never touches PostgreSQL directly).
 * - Separates LLM decisions, deterministic confirmation gating, and MCP execution.
 */
export class GenieAgent {
  constructor(private readonly deps: GenieAgentDeps) {}

  async handleTurn(params: {
    userId: string;
    bearerToken: string;
    correlationId: string;
    sessionId?: string;
    message: string;
    userProfile: LlmUserProfileContext;
  }): Promise<GenieChatResponse> {
    const nowMs = this.deps.now ? this.deps.now() : Date.now();
    const nowDate = new Date(nowMs);
    const state = await this.deps.stateManager.getOrCreateSession(
      params.userId,
      params.sessionId,
      nowDate,
    );

    // Clear expired pending confirmation before LLM sees stale state
    if (
      state.pendingConfirmation &&
      new Date(state.pendingConfirmation.expiresAt).getTime() <= nowMs
    ) {
      state.pendingConfirmation = null;
    }

    const gateway = this.deps.createToolGateway(params.bearerToken, params.correlationId);
    // Enforce the stricter of any explicit inline user budget and the saved profile defaultBudget
    const inlineBudgetINR = extractInlineMaxBudgetINR(params.message);
    const effectiveBudgetINR =
      inlineBudgetINR !== null
        ? Math.min(params.userProfile.defaultBudget, inlineBudgetINR)
        : params.userProfile.defaultBudget;
    const effectiveBudgetMinor = Math.round(effectiveBudgetINR * 100);
    const effectiveUserProfile: LlmUserProfileContext =
      effectiveBudgetINR < params.userProfile.defaultBudget
        ? { ...params.userProfile, defaultBudget: effectiveBudgetINR }
        : params.userProfile;

    const uiCards: GenieUiCards = {
      restaurants: [],
      dishes: [],
      cart: null,
      orderPreview: null,
      order: null,
    };
    const toolSummary: GenieChatResponse["toolSummary"] = [];
    const turnScratchpad: Array<{ toolCall: LlmToolCall; result: GenieToolCallResult }> = [];
    let createdPreviewThisTurn = false;
    let finalAssistantText = "";

    try {
      const tools = await gateway.listTools();
      const discoveredToolNames = new Set(tools.map((t) => t.name));

      for (let step = 0; step < MAX_TOOL_ITERATIONS; step++) {
        const llmTurn = await this.deps.llm.generateTurn({
          systemPrompt: GENIE_SYSTEM_PROMPT,
          userProfile: effectiveUserProfile,
          state,
          tools,
          turnScratchpad,
          userMessage: params.message,
        });

        if (llmTurn.toolCalls.length === 0) {
          finalAssistantText =
            llmTurn.text?.trim() || "How can I help with your order?";
          break;
        }

        for (const call of llmTurn.toolCalls) {
          // Deterministic safety gate (blocks unpreviewed, same-turn, expired, ambiguous, or fabricated place_order)
          const guard = validateAgentToolCall({
            toolName: call.name,
            args: call.args,
            state,
            currentUserMessage: params.message,
            createdPreviewThisTurn,
            discoveredToolNames,
            nowMs,
          });

          if (!guard.allowed) {
            const blockedResult: GenieToolCallResult = {
              isError: true,
              data: {
                error: {
                  code: guard.errorCode ?? ERROR_CODES.TOOL_POLICY_BLOCKED,
                  message: guard.reason ?? "Tool call blocked by safety policy.",
                },
              },
            };
            turnScratchpad.push({ toolCall: call, result: blockedResult });
            toolSummary.push({
              tool: call.name,
              status: "blocked",
              errorCode: guard.errorCode,
            });
            continue;
          }

          // Deterministic inline-budget gate: if the user asked for e.g. "under 300" (stricter than
          // profile defaultBudget), block preview_order BEFORE creating an over-budget confirmation!
          // The LLM may NEVER self-grant allowBudgetOverride to bypass the user's stated cap.
          if (
            call.name === "preview_order" &&
            inlineBudgetINR !== null &&
            inlineBudgetINR < params.userProfile.defaultBudget &&
            uiCards.cart
          ) {
            const cartPricing = uiCards.cart.pricing as { subtotalMinor?: number; totalMinor?: number } | undefined;
            const estTotalMinor =
              cartPricing?.totalMinor ??
              (cartPricing?.subtotalMinor !== undefined
                ? cartPricing.subtotalMinor +
                  Math.round(cartPricing.subtotalMinor * GST_RATE) +
                  DELIVERY_FEE_MINOR
                : undefined);
            if (estTotalMinor !== undefined && estTotalMinor > effectiveBudgetMinor) {
              const maxSubtotalINR = Math.max(0, Math.floor((effectiveBudgetINR - 30) / 1.05));
              const blockedResult: GenieToolCallResult = {
                isError: true,
                data: {
                  error: {
                    code: ERROR_CODES.BUDGET_EXCEEDED,
                    message: `Estimated total INR ${(estTotalMinor / 100).toFixed(2)} exceeds the user's inline budget cap of INR ${effectiveBudgetINR} (including 5% GST + INR 30 delivery). Choose a dish with subtotal <= INR ${maxSubtotalINR} or ask the user to confirm raising their budget.`,
                  },
                },
              };
              turnScratchpad.push({ toolCall: call, result: blockedResult });
              toolSummary.push({
                tool: call.name,
                status: "blocked",
                errorCode: ERROR_CODES.BUDGET_EXCEEDED,
              });
              continue;
            }
          }

          const result = await gateway.callTool(call.name, call.args);
          turnScratchpad.push({ toolCall: call, result });

          if (result.isError) {
            const errObj = result.data.error as { code?: string } | undefined;
            if (
              call.name === "place_order" &&
              (errObj?.code === ERROR_CODES.CONFIRMATION_EXPIRED ||
                errObj?.code === ERROR_CODES.CONFIRMATION_ALREADY_USED ||
                errObj?.code === ERROR_CODES.CONFIRMATION_STATE_MISMATCH)
            ) {
              state.pendingConfirmation = null;
            }
            toolSummary.push({
              tool: call.name,
              status: "error",
              errorCode: errObj?.code,
            });
            continue;
          }

          toolSummary.push({ tool: call.name, status: "ok" });

          // Update conversation state & UI cards strictly from verified MCP tool outputs
          if (call.name === "search_restaurants") {
            const items = (result.data.items as Record<string, unknown>[]) ?? [];
            uiCards.restaurants = items;
            const firstId = items[0]?.id;
            if (typeof firstId === "string") state.lastRestaurantId = firstId;
          } else if (call.name === "get_menu") {
            const items = (result.data.items as Record<string, unknown>[]) ?? [];
            uiCards.dishes = items;
            const rest = result.data.restaurant as { id?: string } | undefined;
            if (typeof rest?.id === "string") state.lastRestaurantId = rest.id;
            state.lastDishIds = items
              .map((d) => d.id)
              .filter((id): id is string => typeof id === "string");
          } else if (call.name === "add_to_cart" || call.name === "view_cart") {
            uiCards.cart = result.data;
            if (call.name === "add_to_cart") {
              // Cart changed -> invalidate any previously saved pending confirmation
              state.pendingConfirmation = null;
            }
            const restId = result.data.restaurantId;
            if (typeof restId === "string") state.lastRestaurantId = restId;
          } else if (call.name === "preview_order") {
            uiCards.orderPreview = result.data;
            const confId = result.data.confirmationId;
            const expiresAt = result.data.expiresAt;
            const pricing = result.data.pricing as { totalMinor?: number } | undefined;
            const rest = result.data.restaurant as { id?: string; name?: string } | undefined;
            if (typeof confId === "string" && typeof expiresAt === "string") {
              state.pendingConfirmation = {
                confirmationId: confId,
                expiresAt,
                totalMinor: pricing?.totalMinor ?? 0,
                restaurantId: rest?.id ?? "",
                restaurantName: rest?.name ?? "",
                requiresHighValueConfirmation: Boolean(
                  result.data.requiresHighValueConfirmation,
                ),
                shownToUser: false, // Becomes true after this turn finishes
              };
              createdPreviewThisTurn = true;
            }
          } else if (call.name === "place_order") {
            uiCards.order = result.data;
            state.pendingConfirmation = null;
            if (typeof result.data.id === "string") {
              state.lastOrderId = result.data.id;
            }
          } else if (call.name === "list_orders") {
            const items = (result.data.items as Record<string, unknown>[]) ?? [];
            const latest = items[0];
            if (typeof latest?.id === "string") {
              state.lastOrderId = latest.id;
            }
            if (!uiCards.order && latest) {
              uiCards.order = latest;
            }
          } else if (call.name === "track_order" || call.name === "cancel_order") {
            uiCards.order = result.data;
            if (typeof result.data.id === "string") {
              state.lastOrderId = result.data.id;
            }
          }
        }
      }

      if (!finalAssistantText) {
        finalAssistantText =
          "I reached the maximum number of tool steps for this request. Please clarify how you'd like to proceed.";
      }

      // Now that the preview response is being returned to the user, mark it shown for the NEXT turn
      if (state.pendingConfirmation && createdPreviewThisTurn) {
        state.pendingConfirmation.shownToUser = true;
      }

      const replyTimestamp = new Date(this.deps.now ? this.deps.now() : Date.now()).toISOString();
      state.messages.push({
        role: "user",
        content: params.message,
        createdAt: nowDate.toISOString(),
      });
      state.messages.push({
        role: "assistant",
        content: finalAssistantText,
        createdAt: replyTimestamp,
      });
      state.updatedAt = replyTimestamp;

      await this.deps.stateManager.saveSession(state);

      return {
        sessionId: state.sessionId,
        message: {
          role: "assistant",
          content: finalAssistantText,
          createdAt: replyTimestamp,
        },
        uiCards,
        toolSummary,
      };
    } finally {
      await gateway.close?.().catch(() => {});
    }
  }
}
