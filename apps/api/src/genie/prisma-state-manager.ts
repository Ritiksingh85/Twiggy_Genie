import crypto from "node:crypto";
import type { PrismaClient } from "@twiggy/database";
import type { ConversationStateManager } from "./state-manager.js";
import type {
  GenieConversationState,
  GenieMessage,
  PendingOrderConfirmation,
} from "./types.js";

const MAX_MESSAGES_PER_SESSION = 50;
const STATE_SNAPSHOT_MARKER = "__GENIE_STATE_SNAPSHOT__";

interface PersistedStateMeta {
  pendingConfirmation: PendingOrderConfirmation | null;
  lastOrderId: string | null;
  lastRestaurantId: string | null;
  lastDishIds: string[];
}

function defaultMeta(): PersistedStateMeta {
  return {
    pendingConfirmation: null,
    lastOrderId: null,
    lastRestaurantId: null,
    lastDishIds: [],
  };
}

/**
 * PostgreSQL-backed conversation state manager using existing `chat_sessions`
 * and `chat_messages` tables (no schema migration required).
 * Ensures Genie multi-turn context and pending confirmation IDs survive
 * serverless cold starts and multi-instance deployments (e.g. Vercel).
 */
export class PrismaConversationStateManager implements ConversationStateManager {
  constructor(private readonly prisma: PrismaClient) {}

  private hydrateSession(row: {
    id: string;
    userId: string;
    createdAt: Date;
    updatedAt: Date;
    messages: Array<{
      role: "USER" | "ASSISTANT" | "TOOL_SUMMARY";
      content: string;
      structuredPayload: unknown;
      createdAt: Date;
    }>;
  }): GenieConversationState {
    const messages: GenieMessage[] = [];
    let meta = defaultMeta();

    for (const msg of row.messages) {
      if (msg.role === "TOOL_SUMMARY" && msg.content === STATE_SNAPSHOT_MARKER) {
        const raw = msg.structuredPayload as Partial<PersistedStateMeta> | null;
        if (raw && typeof raw === "object") {
          meta = {
            pendingConfirmation: raw.pendingConfirmation ?? null,
            lastOrderId: typeof raw.lastOrderId === "string" ? raw.lastOrderId : null,
            lastRestaurantId:
              typeof raw.lastRestaurantId === "string" ? raw.lastRestaurantId : null,
            lastDishIds: Array.isArray(raw.lastDishIds)
              ? raw.lastDishIds.filter((id): id is string => typeof id === "string")
              : [],
          };
        }
        continue;
      }
      if (msg.role === "USER" || msg.role === "ASSISTANT") {
        messages.push({
          role: msg.role === "USER" ? "user" : "assistant",
          content: msg.content,
          createdAt: msg.createdAt.toISOString(),
        });
      }
    }

    return {
      sessionId: row.id,
      userId: row.userId,
      messages: messages.slice(-MAX_MESSAGES_PER_SESSION),
      pendingConfirmation: meta.pendingConfirmation,
      lastOrderId: meta.lastOrderId,
      lastRestaurantId: meta.lastRestaurantId,
      lastDishIds: meta.lastDishIds,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getOrCreateSession(
    userId: string,
    sessionId?: string,
    now: Date = new Date(),
  ): Promise<GenieConversationState> {
    if (sessionId) {
      const existing = await this.prisma.chatSession.findUnique({
        where: { id: sessionId },
        include: { messages: { orderBy: { createdAt: "asc" } } },
      });
      if (existing) {
        if (existing.userId !== userId) {
          throw new Error("SESSION_NOT_FOUND");
        }
        return this.hydrateSession(existing);
      }
    }

    const id = sessionId ?? crypto.randomUUID();
    const created = await this.prisma.chatSession.create({
      data: {
        id,
        userId,
        createdAt: now,
      },
      include: { messages: true },
    });
    return this.hydrateSession(created);
  }

  async getSession(
    userId: string,
    sessionId: string,
  ): Promise<GenieConversationState | null> {
    const existing = await this.prisma.chatSession.findUnique({
      where: { id: sessionId },
      include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    if (!existing || existing.userId !== userId) return null;
    return this.hydrateSession(existing);
  }

  async listSessions(userId: string): Promise<GenieConversationState[]> {
    const rows = await this.prisma.chatSession.findMany({
      where: { userId },
      orderBy: { updatedAt: "desc" },
      take: 25,
      include: { messages: { orderBy: { createdAt: "asc" } } },
    });
    return rows.map((row) => this.hydrateSession(row));
  }

  async saveSession(state: GenieConversationState): Promise<void> {
    const trimmedMessages = state.messages.slice(-MAX_MESSAGES_PER_SESSION);
    const metaPayload: PersistedStateMeta = {
      pendingConfirmation: state.pendingConfirmation,
      lastOrderId: state.lastOrderId,
      lastRestaurantId: state.lastRestaurantId,
      lastDishIds: state.lastDishIds,
    };

    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.chatSession.updateMany({
        where: { id: state.sessionId, userId: state.userId },
        data: { updatedAt: new Date(state.updatedAt) },
      });

      if (updated.count === 0) {
        const existing = await tx.chatSession.findUnique({
          where: { id: state.sessionId },
          select: { userId: true },
        });
        if (existing && existing.userId !== state.userId) {
          throw new Error("SESSION_OWNERSHIP_VIOLATION");
        }
        await tx.chatSession.create({
          data: {
            id: state.sessionId,
            userId: state.userId,
          },
        });
      }

      // Replace stored message window + state snapshot atomically for exact consistency
      await tx.chatMessage.deleteMany({
        where: { sessionId: state.sessionId },
      });

      const baseMs = Date.now();
      const rows = trimmedMessages.map((msg, idx) => ({
        sessionId: state.sessionId,
        role: (msg.role === "user" ? "USER" : "ASSISTANT") as "USER" | "ASSISTANT",
        content: msg.content,
        createdAt: Number.isNaN(Date.parse(msg.createdAt))
          ? new Date(baseMs + idx)
          : new Date(msg.createdAt),
      }));

      await tx.chatMessage.createMany({
        data: [
          ...rows,
          {
            sessionId: state.sessionId,
            role: "TOOL_SUMMARY",
            content: STATE_SNAPSHOT_MARKER,
            structuredPayload: metaPayload as unknown as object,
            createdAt: new Date(Math.max(baseMs + rows.length + 1, Date.parse(state.updatedAt) || baseMs)),
          },
        ],
      });
    });
  }
}
