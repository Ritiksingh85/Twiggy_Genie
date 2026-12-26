import crypto from "node:crypto";
import type { GenieConversationState } from "./types.js";

export interface ConversationStateManager {
  getOrCreateSession(
    userId: string,
    sessionId?: string,
    now?: Date,
  ): Promise<GenieConversationState>;
  getSession(userId: string, sessionId: string): Promise<GenieConversationState | null>;
  listSessions(userId: string): Promise<GenieConversationState[]>;
  saveSession(state: GenieConversationState): Promise<void>;
}

const MAX_MESSAGES_PER_SESSION = 50;

/**
 * User-isolated conversation state manager.
 * Enforces strict ownership checks so User B can never read or resume User A's session.
 */
export class InMemoryConversationStateManager implements ConversationStateManager {
  private readonly sessions = new Map<string, GenieConversationState>();

  async getOrCreateSession(
    userId: string,
    sessionId?: string,
    now: Date = new Date(),
  ): Promise<GenieConversationState> {
    if (sessionId) {
      const existing = this.sessions.get(sessionId);
      if (existing) {
        if (existing.userId !== userId) {
          throw new Error("SESSION_NOT_FOUND");
        }
        return structuredClone(existing);
      }
    }

    const id = sessionId ?? crypto.randomUUID();
    const iso = now.toISOString();
    const created: GenieConversationState = {
      sessionId: id,
      userId,
      messages: [],
      pendingConfirmation: null,
      lastOrderId: null,
      lastRestaurantId: null,
      lastDishIds: [],
      createdAt: iso,
      updatedAt: iso,
    };
    this.sessions.set(id, created);
    return structuredClone(created);
  }

  async getSession(userId: string, sessionId: string): Promise<GenieConversationState | null> {
    const existing = this.sessions.get(sessionId);
    if (!existing || existing.userId !== userId) return null;
    return structuredClone(existing);
  }

  async listSessions(userId: string): Promise<GenieConversationState[]> {
    const owned: GenieConversationState[] = [];
    for (const s of this.sessions.values()) {
      if (s.userId === userId) {
        owned.push(structuredClone(s));
      }
    }
    owned.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    return owned;
  }

  async saveSession(state: GenieConversationState): Promise<void> {
    const existing = this.sessions.get(state.sessionId);
    if (existing && existing.userId !== state.userId) {
      throw new Error("SESSION_OWNERSHIP_VIOLATION");
    }
    const trimmed: GenieConversationState = {
      ...structuredClone(state),
      messages: state.messages.slice(-MAX_MESSAGES_PER_SESSION),
    };
    this.sessions.set(trimmed.sessionId, trimmed);
  }
}
