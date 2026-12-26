import { Router, type Request, type Response, type NextFunction } from "express";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { createRequireAuth, extractBearerToken } from "../middleware/auth.js";
import type { GenieAgent } from "../genie/genie-agent.js";
import type { ConversationStateManager } from "../genie/state-manager.js";

const GenieChatSchema = z
  .object({
    sessionId: z.string().uuid().optional(),
    message: z.string().trim().min(1, "Message cannot be empty.").max(2000),
  })
  .strict();

export interface GenieRouterDeps {
  agent: GenieAgent;
  stateManager: ConversationStateManager;
  authRepo: AuthRepository;
  jwtSecret: string;
  now?: () => number;
}

export function createGenieRouter(deps: GenieRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  // POST /api/genie/chat
  router.post(
    "/chat",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = GenieChatSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid Genie chat request.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const userId = req.auth!.userId;
        const account = req.account ?? (await deps.authRepo.findUserById(userId));
        if (!account) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "User profile not found.");
        }

        const bearerToken = extractBearerToken(req);
        try {
          const response = await deps.agent.handleTurn({
            userId,
            bearerToken,
            correlationId: String(res.locals.correlationId ?? ""),
            sessionId: parsed.data.sessionId,
            message: parsed.data.message,
            userProfile: {
              city: account.profile.city,
              diet: account.profile.diet,
              allergens: account.profile.allergens,
              defaultBudget: Number((account.profile.defaultBudgetMinor / 100).toFixed(2)),
              currency: account.profile.currency,
            },
          });
          res.status(200).json(response);
        } catch (err) {
          if (err instanceof Error && err.message === "SESSION_NOT_FOUND") {
            throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Conversation session not found.");
          }
          throw err;
        }
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/genie/chat/stream — Server-Sent Events streaming response + live tool trace
  router.post(
    "/chat/stream",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const parsed = GenieChatSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid Genie chat request.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const userId = req.auth!.userId;
        const account = req.account ?? (await deps.authRepo.findUserById(userId));
        if (!account) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "User profile not found.");
        }

        const bearerToken = extractBearerToken(req);

        res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
        res.setHeader("Cache-Control", "no-cache, no-transform");
        res.setHeader("Connection", "keep-alive");
        res.flushHeaders?.();

        const sendEvent = (event: string, data: unknown) => {
          res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
        };

        sendEvent("status", { state: "thinking" });

        try {
          const response = await deps.agent.handleTurn({
            userId,
            bearerToken,
            correlationId: String(res.locals.correlationId ?? ""),
            sessionId: parsed.data.sessionId,
            message: parsed.data.message,
            userProfile: {
              city: account.profile.city,
              diet: account.profile.diet,
              allergens: account.profile.allergens,
              defaultBudget: Number((account.profile.defaultBudgetMinor / 100).toFixed(2)),
              currency: account.profile.currency,
            },
          });

          for (const tool of response.toolSummary) {
            sendEvent("tool", tool);
          }

          const words = response.message.content.split(/(\s+)/);
          let chunk = "";
          for (const word of words) {
            chunk += word;
            if (chunk.length >= 20) {
              sendEvent("token", { delta: chunk });
              chunk = "";
            }
          }
          if (chunk.length > 0) {
            sendEvent("token", { delta: chunk });
          }

          sendEvent("complete", response);
          res.end();
        } catch (err) {
          const isNotFound = err instanceof Error && err.message === "SESSION_NOT_FOUND";
          if (!isNotFound) {
            const safeErr = err as { name?: unknown; code?: unknown; message?: unknown } | null;
            console.error(
              JSON.stringify({
                event: "unhandled_genie_stream_error",
                correlationId: res.locals.correlationId,
                errorName: typeof safeErr?.name === "string" ? safeErr.name : "UnknownError",
                errorCode: typeof safeErr?.code === "string" ? safeErr.code : undefined,
                message:
                  typeof safeErr?.message === "string"
                    ? safeErr.message.slice(0, 300)
                    : "Unknown internal error",
              }),
            );
          }
          const code = isNotFound ? ERROR_CODES.NOT_FOUND : ERROR_CODES.INTERNAL_ERROR;
          const message =
            code === ERROR_CODES.NOT_FOUND
              ? "Conversation session not found."
              : "Genie encountered an error processing your request.";
          sendEvent("error", { error: { code, message } });
          res.end();
        }
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/genie/sessions
  router.get(
    "/sessions",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const sessions = await deps.stateManager.listSessions(req.auth!.userId);
        res.status(200).json({
          items: sessions.map((s) => ({
            sessionId: s.sessionId,
            messageCount: s.messages.length,
            hasPendingConfirmation: s.pendingConfirmation !== null,
            lastOrderId: s.lastOrderId,
            updatedAt: s.updatedAt,
          })),
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // GET /api/genie/sessions/:sessionId
  router.get(
    "/sessions/:sessionId",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const session = await deps.stateManager.getSession(
          req.auth!.userId,
          String(req.params.sessionId),
        );
        if (!session) {
          throw new AppError(ERROR_CODES.NOT_FOUND, 404, "Conversation session not found.");
        }
        res.status(200).json(session);
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
