export type GenieMessageRole = "user" | "assistant" | "tool";

export interface GenieMessage {
  role: GenieMessageRole;
  content: string;
  toolName?: string;
  createdAt: string;
}

export interface PendingOrderConfirmation {
  confirmationId: string;
  expiresAt: string;
  totalMinor: number;
  restaurantId: string;
  restaurantName: string;
  requiresHighValueConfirmation: boolean;
  /** True only if preview_order succeeded on an EARLIER turn (never same turn). */
  shownToUser: boolean;
}

export interface GenieConversationState {
  sessionId: string;
  userId: string;
  messages: GenieMessage[];
  pendingConfirmation: PendingOrderConfirmation | null;
  lastOrderId: string | null;
  lastRestaurantId: string | null;
  lastDishIds: string[];
  createdAt: string;
  updatedAt: string;
}

export interface GenieToolDefinition {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface GenieToolCallResult {
  isError: boolean;
  data: Record<string, unknown>;
}

export interface GenieToolGateway {
  listTools(): Promise<GenieToolDefinition[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<GenieToolCallResult>;
  close?(): Promise<void>;
}

export interface LlmToolCall {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

export interface LlmTurnResult {
  text?: string;
  toolCalls: LlmToolCall[];
}

export interface LlmUserProfileContext {
  city: string;
  diet: string;
  allergens: string[];
  defaultBudget: number;
  currency: string;
}

export interface LlmGenerateParams {
  systemPrompt: string;
  userProfile: LlmUserProfileContext;
  state: GenieConversationState;
  tools: GenieToolDefinition[];
  /** Accumulated tool call/result pairs within the current turn loop. */
  turnScratchpad: Array<{
    toolCall: LlmToolCall;
    result: GenieToolCallResult;
  }>;
  userMessage: string;
}

export interface LlmProvider {
  generateTurn(params: LlmGenerateParams): Promise<LlmTurnResult>;
}

export interface GenieUiCards {
  restaurants: Record<string, unknown>[];
  dishes: Record<string, unknown>[];
  cart: Record<string, unknown> | null;
  orderPreview: Record<string, unknown> | null;
  order: Record<string, unknown> | null;
}

export interface GenieChatResponse {
  sessionId: string;
  message: {
    role: "assistant";
    content: string;
    createdAt: string;
  };
  uiCards: GenieUiCards;
  toolSummary: Array<{
    tool: string;
    status: "ok" | "error" | "blocked";
    errorCode?: string;
  }>;
}
