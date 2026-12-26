import { ERROR_CODES } from "@twiggy/shared";
import type { GenieConversationState } from "./types.js";

/**
 * Deterministic consent & confirmation guard inside Genie.
 * Ensures that even if an LLM is tricked by prompt injection or misinterprets
 * an ambiguous message, place_order CANNOT run unless:
 *   1. A real preview_order confirmation exists in session state (unexpired).
 *   2. That preview was shown to the user on an EARLIER turn.
 *   3. The confirmationId matches the pending preview exactly (no fabrication).
 *   4. The user's current message is an unambiguous affirmative order confirmation.
 *   5. High-value orders (> INR 2,000) carry explicit confirmHighValue === true.
 */

export const ALLOWED_GENIE_TOOLS = new Set<string>([
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "list_orders",
  "track_order",
  "cancel_order",
]);

const NEGATION_OR_HESITATION_RE =
  /\b(no|not|don'?t|do not|cancel|wait|maybe|later|unsure|change|swap|instead|hold|stop|what|which|how|why|actually|unless|probably|might|think|almost|looks|sounds|seems|kind of|sort of|\?)\b/i;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const EXPLICIT_CONFIRM_PATTERNS: RegExp[] = [
  /^\s*(yes|yep|yeah|sure|ok|okay)?[\s,.-]*(please\s+)?(place|confirm|submit)\s+((the|my|this)\s+)?order(\s+now)?([\s,]+please)?[\s.!]*$/i,
  /^\s*(yes|yep|yeah|sure|ok|okay)?[\s,.-]*(please\s+)?order\s+confirm(ed)?(\s+now)?([\s,]+please)?[\s.!]*$/i,
  /^\s*(yes|yep|yeah|sure|ok|okay)?[\s,.-]*(please\s+)?(go\s+ahead(\s+and\s+(place|confirm|submit)(\s+((the|my|this)\s+)?order|\s+it)?)?|confirm(\s+it|\s+and\s+place(\s+((the|my|this)\s+)?order|\s+it))?|place\s+it)([\s,]+please)?[\s.!]*$/i,
  /^\s*(yes|yep|yeah)[\s,.-]*(please\s+)?(do\s+it|proceed)([\s,]+please)?[\s.!]*$/i,
  /^\s*(please\s+)?confirm(ed)?([\s,]+please)?[\s.!]*$/i,
  /^\s*(i\s+)?confirm([\s,]+(and\s+place\s+((the|my|this)\s+)?order|((the|my|this)\s+)?order|high[\s-]?value(\s+order)?))?([\s,]+please)?[\s.!]*$/i,
];

export function isExplicitOrderConfirmation(message: string): boolean {
  const trimmed = message.trim();
  if (!trimmed || NEGATION_OR_HESITATION_RE.test(trimmed)) {
    return false;
  }
  return EXPLICIT_CONFIRM_PATTERNS.some((re) => re.test(trimmed));
}

export interface GuardDecision {
  allowed: boolean;
  errorCode?: string;
  reason?: string;
}

export function validateAgentToolCall(params: {
  toolName: string;
  args: Record<string, unknown>;
  state: GenieConversationState;
  currentUserMessage: string;
  createdPreviewThisTurn: boolean;
  discoveredToolNames?: Set<string>;
  nowMs: number;
}): GuardDecision {
  // Block any non-MCP / direct-commerce / SQL / internal tool call attempts
  if (
    !ALLOWED_GENIE_TOOLS.has(params.toolName) ||
    (params.discoveredToolNames && !params.discoveredToolNames.has(params.toolName))
  ) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.TOOL_POLICY_BLOCKED,
      reason: `Tool '${params.toolName}' is not an allowed MCP tool. Genie may only invoke authorized Twiggy MCP tools.`,
    };
  }

  // Block fabricated/malformed non-UUID order IDs before leaving the agent
  if (params.toolName === "track_order" || params.toolName === "cancel_order") {
    const orderId = typeof params.args.orderId === "string" ? params.args.orderId.trim() : "";
    if (!UUID_RE.test(orderId)) {
      return {
        allowed: false,
        errorCode: ERROR_CODES.NOT_FOUND,
        reason: "orderId must be a valid UUID returned by place_order.",
      };
    }
    return { allowed: true };
  }

  if (params.toolName !== "place_order") {
    return { allowed: true };
  }

  const pending = params.state.pendingConfirmation;
  if (!pending) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.CONFIRMATION_REQUIRED,
      reason:
        "No active order preview exists. Call preview_order first, show the summary to the user, and wait for explicit confirmation in the next turn.",
    };
  }

  if (params.createdPreviewThisTurn || !pending.shownToUser) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.TOOL_POLICY_BLOCKED,
      reason:
        "Cannot place an order in the same turn it was previewed. Present the preview summary and wait for the user's explicit confirmation in the next message.",
    };
  }

  if (new Date(pending.expiresAt).getTime() <= params.nowMs) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.CONFIRMATION_EXPIRED,
      reason: "The pending order preview has expired. Call preview_order again.",
    };
  }

  const requestedConfId =
    typeof params.args.confirmationId === "string" ? params.args.confirmationId.trim() : "";
  if (!requestedConfId || requestedConfId !== pending.confirmationId) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.CONFIRMATION_INVALID,
      reason:
        "confirmationId must exactly match the server-issued confirmationId from the active preview_order.",
    };
  }

  if (!isExplicitOrderConfirmation(params.currentUserMessage)) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.TOOL_POLICY_BLOCKED,
      reason:
        "The user's message does not unambiguously confirm placing the order. Ask the user to confirm explicitly (e.g., 'Yes, place the order').",
    };
  }

  if (pending.requiresHighValueConfirmation && params.args.confirmHighValue !== true) {
    return {
      allowed: false,
      errorCode: ERROR_CODES.HIGH_VALUE_CONFIRMATION_REQUIRED,
      reason:
        "This order exceeds ₹2,000. Explicitly warn the user and pass confirmHighValue=true only after their explicit confirmation.",
    };
  }

  return { allowed: true };
}
