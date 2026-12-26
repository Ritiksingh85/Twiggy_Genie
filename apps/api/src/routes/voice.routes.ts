import express, { Router, type NextFunction, type Request, type Response } from "express";
import { z } from "zod";
import { AppError, ERROR_CODES } from "@twiggy/shared";
import type { AuthRepository } from "../auth/repository.js";
import { createRequireAuth } from "../middleware/auth.js";

const SARVAM_STT_URL = "https://api.sarvam.ai/speech-to-text";
const SARVAM_TTS_URL = "https://api.sarvam.ai/text-to-speech";

const SUPPORTED_TTS_LANGUAGES = [
  "en-IN",
  "hi-IN",
  "bn-IN",
  "ta-IN",
  "te-IN",
  "gu-IN",
  "kn-IN",
  "ml-IN",
  "mr-IN",
  "pa-IN",
  "od-IN",
] as const;

const STT_MODES = ["transcribe", "translate", "verbatim", "translit", "codemix"] as const;

const TtsRequestSchema = z
  .object({
    text: z.string().trim().min(1, "Text is required.").max(2500),
    languageCode: z.enum(SUPPORTED_TTS_LANGUAGES).optional(),
    speaker: z.string().trim().min(1).max(60).optional(),
    pace: z.number().min(0.5).max(2.0).optional(),
  })
  .strict();

export interface SarvamVoiceConfig {
  apiKey?: string;
  sttModel: string;
  sttMode: (typeof STT_MODES)[number];
  ttsModel: string;
  ttsSpeaker: string;
  ttsLanguage: (typeof SUPPORTED_TTS_LANGUAGES)[number];
}

export interface VoiceRouterDeps {
  voice: SarvamVoiceConfig;
  authRepo: AuthRepository;
  jwtSecret: string;
  now?: () => number;
}

function extensionForMime(mimeType: string): string {
  const clean = mimeType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (clean.includes("wav")) return "wav";
  if (clean.includes("mp4") || clean.includes("m4a")) return "m4a";
  if (clean.includes("mpeg") || clean.includes("mp3")) return "mp3";
  if (clean.includes("ogg") || clean.includes("opus")) return "ogg";
  if (clean.includes("flac")) return "flac";
  return "webm";
}

function cleanTextForSpeech(input: string): string {
  // Strip common markdown symbols so Sarvam doesn't read asterisks or backticks aloud,
  // and cap length to keep latency fast and protect API credits.
  const cleaned = input
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/\*([^*]+)\*/g, "$1")
    .replace(/[#_~>]+/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();

  if (cleaned.length <= 1200) return cleaned;
  const sliced = cleaned.slice(0, 1200);
  const lastPeriod = Math.max(sliced.lastIndexOf("."), sliced.lastIndexOf("?"), sliced.lastIndexOf("!"));
  return lastPeriod > 400 ? sliced.slice(0, lastPeriod + 1) : `${sliced}...`;
}

function assertConfigured(config: SarvamVoiceConfig): string {
  const key = config.apiKey?.trim();
  if (!key) {
    throw new AppError(
      ERROR_CODES.UPSTREAM_UNAVAILABLE,
      503,
      "Sarvam AI voice is not configured yet. Add SARVAM_API_KEY to your .env file and restart the API server.",
    );
  }
  return key;
}

export function createVoiceRouter(deps: VoiceRouterDeps): Router {
  const router = Router();
  const requireAuth = createRequireAuth({
    jwtSecret: deps.jwtSecret,
    authRepo: deps.authRepo,
    now: deps.now,
  });

  // GET /api/voice/status — lets the frontend know if Sarvam voice is configured without exposing keys
  router.get(
    "/status",
    requireAuth,
    (_req: Request, res: Response) => {
      const configured = Boolean(deps.voice.apiKey && deps.voice.apiKey.trim().length > 0);
      res.status(200).json({
        configured,
        sttModel: deps.voice.sttModel,
        sttMode: deps.voice.sttMode,
        ttsModel: deps.voice.ttsModel,
        ttsSpeaker: deps.voice.ttsSpeaker,
        ttsLanguage: deps.voice.ttsLanguage,
        supportedLanguages: SUPPORTED_TTS_LANGUAGES,
      });
    },
  );

  // POST /api/voice/stt — accepts raw audio clip (<= 8 MB) and transcribes/translates via Sarvam Saaras
  router.post(
    "/stt",
    requireAuth,
    express.raw({
      type: ["audio/*", "video/webm", "application/octet-stream"],
      limit: "8mb",
    }),
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const apiKey = assertConfigured(deps.voice);
        const audioBuffer = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
        if (audioBuffer.length < 100) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Recorded audio is empty or too short.",
          );
        }

        const rawMime = req.header("content-type") || "audio/webm";
        const baseMime = rawMime.split(";")[0]?.trim() || "audio/webm";
        const ext = extensionForMime(baseMime);

        const requestedMode = typeof req.query.mode === "string" ? req.query.mode : undefined;
        const mode =
          requestedMode && (STT_MODES as readonly string[]).includes(requestedMode)
            ? requestedMode
            : deps.voice.sttMode;

        const formData = new FormData();
        const blob = new Blob([new Uint8Array(audioBuffer)], { type: baseMime });
        formData.append("file", blob, `voice-command.${ext}`);
        formData.append("model", deps.voice.sttModel);
        formData.append("mode", mode);

        const languageCode =
          typeof req.query.languageCode === "string" &&
          req.query.languageCode.trim() &&
          req.query.languageCode !== "auto"
            ? req.query.languageCode.trim()
            : undefined;
        if (languageCode) {
          formData.append("language_code", languageCode);
        }

        const sarvamRes = await fetch(SARVAM_STT_URL, {
          method: "POST",
          headers: {
            "api-subscription-key": apiKey,
          },
          body: formData,
        });

        const payload = (await sarvamRes.json().catch(() => null)) as
          | {
              request_id?: string;
              transcript?: string;
              language_code?: string | null;
              language_probability?: number | null;
              error?: { message?: string };
              message?: string;
            }
          | null;

        if (!sarvamRes.ok) {
          const msg =
            payload?.error?.message ||
            payload?.message ||
            `Sarvam speech-to-text failed (${sarvamRes.status}).`;
          throw new AppError(ERROR_CODES.UPSTREAM_UNAVAILABLE, 502, msg);
        }

        const transcript = (payload?.transcript ?? "").trim();
        res.status(200).json({
          transcript,
          languageCode: payload?.language_code ?? null,
          languageProbability: payload?.language_probability ?? null,
          requestId: payload?.request_id ?? null,
          mode,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  // POST /api/voice/tts — converts assistant reply text to spoken WAV audio via Sarvam Bulbul
  router.post(
    "/tts",
    requireAuth,
    async (req: Request, res: Response, next: NextFunction) => {
      try {
        const apiKey = assertConfigured(deps.voice);
        const parsed = TtsRequestSchema.safeParse(req.body);
        if (!parsed.success) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Invalid text-to-speech request.",
            parsed.error.flatten().fieldErrors,
          );
        }

        const spokenText = cleanTextForSpeech(parsed.data.text);
        if (!spokenText) {
          throw new AppError(
            ERROR_CODES.VALIDATION_ERROR,
            400,
            "Nothing speakable left after cleaning text.",
          );
        }

        const languageCode = parsed.data.languageCode ?? deps.voice.ttsLanguage;
        const speaker = parsed.data.speaker ?? deps.voice.ttsSpeaker;

        const sarvamRes = await fetch(SARVAM_TTS_URL, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "api-subscription-key": apiKey,
          },
          body: JSON.stringify({
            text: spokenText,
            language_code: languageCode,
            model: deps.voice.ttsModel,
            speaker,
            pace: parsed.data.pace ?? 1.0,
            speech_sample_rate: 22050,
            output_audio_codec: "wav",
            enable_preprocessing: true,
          }),
        });

        const payload = (await sarvamRes.json().catch(() => null)) as
          | {
              request_id?: string;
              audios?: string[];
              error?: { message?: string };
              message?: string;
            }
          | null;

        if (!sarvamRes.ok) {
          const msg =
            payload?.error?.message ||
            payload?.message ||
            `Sarvam text-to-speech failed (${sarvamRes.status}).`;
          throw new AppError(ERROR_CODES.UPSTREAM_UNAVAILABLE, 502, msg);
        }

        const audioBase64 = payload?.audios?.[0];
        if (!audioBase64) {
          throw new AppError(
            ERROR_CODES.UPSTREAM_UNAVAILABLE,
            502,
            "Sarvam text-to-speech returned no audio data.",
          );
        }

        res.status(200).json({
          audioBase64,
          mimeType: "audio/wav",
          languageCode,
          speaker,
          requestId: payload?.request_id ?? null,
        });
      } catch (err) {
        next(err);
      }
    },
  );

  return router;
}
