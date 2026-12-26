"use client";

import Link from "next/link";
import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  ArrowRight,
  Bot,
  ChevronDown,
  ChevronRight,
  Loader2,
  Lock,
  Mic,
  Send,
  ShieldCheck,
  Sparkles,
  Square,
  Store,
  Volume2,
  VolumeX,
  Wrench,
  X,
} from "lucide-react";
import { ApiError, formatINR, twiggyApi } from "../../lib/api";
import type { DishItem, OrderData, OrderPreview, RestaurantItem, ToolTraceItem } from "../../lib/types";
import { useApp } from "../../components/AppProvider";
import { CartSidebar } from "../../components/CartSidebar";
import { DishCard, RestaurantCard } from "../../components/Cards";

interface ChatEntry {
  id: string;
  role: "user" | "assistant";
  content: string;
  tools?: ToolTraceItem[];
  restaurants?: RestaurantItem[];
  dishes?: DishItem[];
  orderPreview?: OrderPreview | null;
  order?: OrderData | null;
  streaming?: boolean;
}

const SUGGESTION_CHIPS = [
  "Order something spicy under ₹300, no peanuts, I'm vegetarian.",
  "Show me open restaurants in my city",
  "Show my cart",
  "Preview my order",
];

const VOICE_REPLY_STORAGE_KEY = "twiggy_voice_reply_enabled";
const VOICE_LANG_STORAGE_KEY = "twiggy_voice_language";

const VOICE_LANGUAGES = [
  { code: "en-IN", label: "English (IN)" },
  { code: "hi-IN", label: "Hindi" },
  { code: "ta-IN", label: "Tamil" },
  { code: "te-IN", label: "Telugu" },
  { code: "kn-IN", label: "Kannada" },
  { code: "mr-IN", label: "Marathi" },
  { code: "bn-IN", label: "Bengali" },
  { code: "gu-IN", label: "Gujarati" },
  { code: "ml-IN", label: "Malayalam" },
  { code: "pa-IN", label: "Punjabi" },
  { code: "od-IN", label: "Odia" },
] as const;

function base64ToAudioUrl(base64: string, mimeType: string): string {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return URL.createObjectURL(new Blob([bytes], { type: mimeType }));
}

function formatDuration(seconds: number): string {
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

function ToolTraceBar({ tools }: { tools: ToolTraceItem[] }) {
  const [expanded, setExpanded] = useState(false);
  if (!tools || tools.length === 0) return null;

  return (
    <div style={{ width: "100%" }}>
      <button
        type="button"
        onClick={() => setExpanded((v) => !v)}
        className="btn btn-ghost btn-sm"
        style={{ padding: "0.2rem 0.45rem", fontSize: "0.75rem", color: "var(--text-muted)" }}
      >
        <Wrench size={12} />
        <span>MCP trace ({tools.length} call{tools.length === 1 ? "" : "s"})</span>
        {expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
      </button>
      {expanded && (
        <div className="tool-trace" style={{ marginTop: "0.3rem" }} aria-label="MCP tool execution trace">
          {tools.map((t, idx) => (
            <span
              key={`${t.tool}-${idx}`}
              className="tool-chip"
              style={{
                borderColor:
                  t.status === "ok" ? "#a7f3d0" : t.status === "blocked" ? "#fde68a" : "#fecaca",
                color:
                  t.status === "ok" ? "#047857" : t.status === "blocked" ? "#b45309" : "#b91c1c",
                background:
                  t.status === "ok" ? "#ecfdf5" : t.status === "blocked" ? "#fffbeb" : "#fef2f2",
              }}
            >
              {t.tool}: {t.status}
              {t.errorCode ? ` (${t.errorCode})` : ""}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

export default function GenieChatPage() {
  const { user, authLoading, addToCart, refreshCart, setPreview } = useApp();
  const [sessionId, setSessionId] = useState<string | undefined>(undefined);
  const [messages, setMessages] = useState<ChatEntry[]>([]);
  const [input, setInput] = useState("");
  const [sending, setSending] = useState(false);
  const [chatError, setChatError] = useState<string | null>(null);
  const [addingDishId, setAddingDishId] = useState<string | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  // Sarvam AI Voice state (defaults OFF to protect user credits)
  const [voiceConfigured, setVoiceConfigured] = useState<boolean | null>(null);
  const [voiceReplyEnabled, setVoiceReplyEnabled] = useState(false);
  const [voiceLanguage, setVoiceLanguage] = useState("en-IN");
  const [recording, setRecording] = useState(false);
  const [recordingSeconds, setRecordingSeconds] = useState(0);
  const [transcribing, setTranscribing] = useState(false);
  const [speakingMessageId, setSpeakingMessageId] = useState<string | null>(null);
  const [ttsLoadingMessageId, setTtsLoadingMessageId] = useState<string | null>(null);
  const [voiceNotice, setVoiceNotice] = useState<string | null>(null);

  const mediaRecorderRef = useRef<MediaRecorder | null>(null);
  const mediaStreamRef = useRef<MediaStream | null>(null);
  const audioChunksRef = useRef<Blob[]>([]);
  const cancelRecordingRef = useRef(false);
  const recordingTimerRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const audioPlayerRef = useRef<HTMLAudioElement | null>(null);
  const audioObjectUrlRef = useRef<string | null>(null);
  const ttsAbortRef = useRef<number>(0);

  useEffect(() => {
    try {
      setVoiceReplyEnabled(localStorage.getItem(VOICE_REPLY_STORAGE_KEY) === "true");
      const savedLang = localStorage.getItem(VOICE_LANG_STORAGE_KEY);
      if (savedLang && VOICE_LANGUAGES.some((l) => l.code === savedLang)) {
        setVoiceLanguage(savedLang);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    void twiggyApi
      .getVoiceStatus()
      .then((status) => {
        if (!cancelled) setVoiceConfigured(status.configured);
      })
      .catch(() => {
        if (!cancelled) setVoiceConfigured(null);
      });
    return () => {
      cancelled = true;
    };
  }, [user]);

  const stopSpeaking = () => {
    ttsAbortRef.current += 1;
    if (audioPlayerRef.current) {
      audioPlayerRef.current.pause();
      audioPlayerRef.current.src = "";
      audioPlayerRef.current = null;
    }
    if (audioObjectUrlRef.current) {
      URL.revokeObjectURL(audioObjectUrlRef.current);
      audioObjectUrlRef.current = null;
    }
    setSpeakingMessageId(null);
    setTtsLoadingMessageId(null);
  };

  const cleanupRecorderStream = () => {
    if (recordingTimerRef.current) {
      clearInterval(recordingTimerRef.current);
      recordingTimerRef.current = null;
    }
    if (mediaStreamRef.current) {
      mediaStreamRef.current.getTracks().forEach((track) => track.stop());
      mediaStreamRef.current = null;
    }
    mediaRecorderRef.current = null;
    audioChunksRef.current = [];
    setRecording(false);
    setRecordingSeconds(0);
  };

  useEffect(() => {
    return () => {
      stopSpeaking();
      cancelRecordingRef.current = true;
      mediaRecorderRef.current?.stop();
      cleanupRecorderStream();
    };
  }, []);

  const toggleVoiceReply = () => {
    const next = !voiceReplyEnabled;
    setVoiceReplyEnabled(next);
    setVoiceNotice(null);
    try {
      localStorage.setItem(VOICE_REPLY_STORAGE_KEY, String(next));
    } catch {
      // ignore
    }
    if (!next) {
      stopSpeaking();
    } else if (voiceConfigured === false) {
      setVoiceNotice(
        "Voice reply is turned ON, but SARVAM_API_KEY is not set in .env yet. Add your key and restart the API server.",
      );
    }
  };

  const handleVoiceLanguageChange = (code: string) => {
    setVoiceLanguage(code);
    try {
      localStorage.setItem(VOICE_LANG_STORAGE_KEY, code);
    } catch {
      // ignore
    }
  };

  const speakMessage = async (messageId: string, text: string) => {
    const trimmed = text.trim();
    if (!trimmed) return;
    if (speakingMessageId === messageId || ttsLoadingMessageId === messageId) {
      stopSpeaking();
      return;
    }
    stopSpeaking();
    const token = ttsAbortRef.current;
    setVoiceNotice(null);
    setTtsLoadingMessageId(messageId);
    try {
      const res = await twiggyApi.textToSpeech({
        text: trimmed,
        languageCode: voiceLanguage,
      });
      if (ttsAbortRef.current !== token) return;
      const url = base64ToAudioUrl(res.audioBase64, res.mimeType);
      audioObjectUrlRef.current = url;
      const audio = new Audio(url);
      audioPlayerRef.current = audio;
      setTtsLoadingMessageId(null);
      setSpeakingMessageId(messageId);
      audio.onended = () => {
        if (ttsAbortRef.current === token) stopSpeaking();
      };
      audio.onerror = () => {
        if (ttsAbortRef.current === token) {
          stopSpeaking();
          setVoiceNotice("Could not play voice reply audio.");
        }
      };
      await audio.play();
    } catch (err) {
      if (ttsAbortRef.current !== token) return;
      stopSpeaking();
      setVoiceNotice(
        err instanceof Error ? err.message : "Could not synthesize voice reply.",
      );
    }
  };

  useEffect(() => {
    scrollRef.current?.scrollTo({
      top: scrollRef.current.scrollHeight,
      behavior: "smooth",
    });
  }, [messages]);

  if (authLoading) {
    return (
      <div className="auth-page">
        <Loader2 size={24} className="spin" style={{ color: "var(--brand)" }} />
      </div>
    );
  }

  if (!user) {
    return (
      <main className="mcp-hero-fullscreen">
        <img
          src="/images/hero-feast.jpg"
          alt=""
          aria-hidden="true"
          className="mcp-hero-bg-img"
        />
        <div className="mcp-hero-backdrop" aria-hidden="true" />
        <div className="mcp-hero-glow" aria-hidden="true" />

        <div className="mcp-hero-inner">
          <div className="mcp-hero-badge">
            <Sparkles size={14} />
            <span>Powered by Streamable HTTP MCP</span>
          </div>

          <h1 className="mcp-hero-title">
            Order food from any AI assistant, over{" "}
            <span className="mcp-hero-gradient">MCP.</span>
          </h1>

          <p className="mcp-hero-subtitle">
            Twiggy Genie combines conversational AI with strict dietary, allergen,
            budget, and preview-to-order confirmation guardrails enforced on the
            backend.
          </p>

          <div className="mcp-hero-actions">
            <Link href="/signup" className="btn mcp-hero-btn-primary">
              <span>Get started</span>
              <ArrowRight size={17} />
            </Link>
            <Link href="/login" className="btn mcp-hero-btn-glass">
              Log in
            </Link>
            <Link href="/" className="btn mcp-hero-btn-link">
              <Store size={16} />
              <span>Browse restaurants</span>
            </Link>
          </div>

          <div className="mcp-hero-features">
            <div className="mcp-feature-card">
              <div className="mcp-feature-icon">
                <ShieldCheck size={19} />
              </div>
              <h3>Diet &amp; Allergen Safe</h3>
              <p>Backend enforcement for Veg, Jain, Egg, and tracked allergens on every item.</p>
            </div>

            <div className="mcp-feature-card">
              <div className="mcp-feature-icon">
                <Lock size={19} />
              </div>
              <h3>Preview Before Ordering</h3>
              <p>Cryptographic confirmation IDs prevent accidental or tampered orders.</p>
            </div>

            <div className="mcp-feature-card">
              <div className="mcp-feature-icon">
                <Wrench size={19} />
              </div>
              <h3>Works Over MCP</h3>
              <p>9 typed Streamable HTTP tools ready for Genie Chat or external AI clients.</p>
            </div>
          </div>
        </div>
      </main>
    );
  }

  const sendMessage = async (text: string, options?: { fromVoice?: boolean }) => {
    const trimmed = text.trim();
    if (!trimmed || sending) return;
    const usedVoice = Boolean(options?.fromVoice);

    setChatError(null);
    setInput("");
    setSending(true);

    const userMsg: ChatEntry = {
      id: `u-${Date.now()}`,
      role: "user",
      content: trimmed,
    };
    const assistantId = `a-${Date.now()}`;
    const placeholder: ChatEntry = {
      id: assistantId,
      role: "assistant",
      content: "",
      tools: [],
      streaming: true,
    };

    setMessages((prev) => [...prev, userMsg, placeholder]);

    try {
      let accumulated = "";
      const streamedTools: ToolTraceItem[] = [];

      const finalResponse = await twiggyApi
        .streamGenie(
          { sessionId, message: trimmed },
          {
            onTool: (tool) => {
              streamedTools.push(tool);
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, tools: [...streamedTools] } : m,
                ),
              );
            },
            onToken: (delta) => {
              accumulated += delta;
              setMessages((prev) =>
                prev.map((m) =>
                  m.id === assistantId ? { ...m, content: accumulated } : m,
                ),
              );
            },
          },
        )
        .catch(async (streamErr) => {
          // Graceful fallback to non-streaming endpoint if proxy disables SSE
          if (streamErr instanceof ApiError && streamErr.code === "STREAM_FAILED") {
            return twiggyApi.chatGenie({ sessionId, message: trimmed });
          }
          throw streamErr;
        });

      setSessionId(finalResponse.sessionId);
      setMessages((prev) =>
        prev.map((m) =>
          m.id === assistantId
            ? {
                ...m,
                content: finalResponse.message.content,
                tools: finalResponse.toolSummary,
                restaurants: finalResponse.uiCards.restaurants,
                dishes: finalResponse.uiCards.dishes,
                orderPreview: finalResponse.uiCards.orderPreview,
                order: finalResponse.uiCards.order,
                streaming: false,
              }
            : m,
        ),
      );

      if (finalResponse.uiCards.cart || finalResponse.uiCards.order) {
        await refreshCart();
      }
      if (finalResponse.uiCards.orderPreview && !usedVoice && !voiceReplyEnabled) {
        setPreview(finalResponse.uiCards.orderPreview);
      }

      if (finalResponse.uiCards.order) {
        setPreview(null);
      }

      if (voiceReplyEnabled && finalResponse.message.content.trim()) {
        void speakMessage(assistantId, finalResponse.message.content);
      }
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== assistantId));
      setChatError(err instanceof Error ? err.message : "Genie is currently unavailable.");
    } finally {
      setSending(false);
    }
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    void sendMessage(input);
  };

  const startRecording = async () => {
    if (recording || transcribing || sending) return;
    setVoiceNotice(null);
    setChatError(null);
    if (voiceConfigured === false) {
      setVoiceNotice(
        "Voice input requires SARVAM_API_KEY in your .env file. Add your key and restart the API server.",
      );
      return;
    }
    if (typeof navigator === "undefined" || !navigator.mediaDevices?.getUserMedia) {
      setVoiceNotice("Your browser does not support microphone recording.");
      return;
    }
    try {
      stopSpeaking();
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const preferredTypes = ["audio/webm;codecs=opus", "audio/webm", "audio/mp4", "audio/ogg"];
      const supportedType = preferredTypes.find((t) => MediaRecorder.isTypeSupported(t));
      const recorder = supportedType
        ? new MediaRecorder(stream, { mimeType: supportedType })
        : new MediaRecorder(stream);

      mediaStreamRef.current = stream;
      mediaRecorderRef.current = recorder;
      audioChunksRef.current = [];
      cancelRecordingRef.current = false;

      recorder.ondataavailable = (event) => {
        if (event.data && event.data.size > 0) {
          audioChunksRef.current.push(event.data);
        }
      };

      recorder.onstop = () => {
        const shouldCancel = cancelRecordingRef.current;
        const mimeType = recorder.mimeType || supportedType || "audio/webm";
        const blob = new Blob(audioChunksRef.current, { type: mimeType });
        cleanupRecorderStream();
        if (shouldCancel || blob.size < 100) return;

        setTranscribing(true);
        void twiggyApi
          .speechToText(blob, { mode: "translate", languageCode: "auto" })
          .then((res) => {
            const transcript = res.transcript.trim();
            if (!transcript) {
              setVoiceNotice("No speech detected. Please try speaking again.");
              return;
            }
            void sendMessage(transcript, { fromVoice: true });
          })
          .catch((err) => {
            setVoiceNotice(
              err instanceof Error ? err.message : "Sarvam speech-to-text failed.",
            );
          })
          .finally(() => {
            setTranscribing(false);
          });
      };

      recorder.start();
      setRecording(true);
      setRecordingSeconds(0);
      recordingTimerRef.current = setInterval(() => {
        setRecordingSeconds((prev) => prev + 1);
      }, 1000);
    } catch {
      cleanupRecorderStream();
      setVoiceNotice("Microphone permission denied. Please allow mic access and try again.");
    }
  };

  const stopAndSendRecording = () => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === "inactive") return;
    cancelRecordingRef.current = false;
    mediaRecorderRef.current.stop();
  };

  const cancelRecording = () => {
    if (!mediaRecorderRef.current || mediaRecorderRef.current.state === "inactive") {
      cleanupRecorderStream();
      return;
    }
    cancelRecordingRef.current = true;
    mediaRecorderRef.current.stop();
  };

  const handleAddDish = async (dish: DishItem) => {
    setAddingDishId(dish.id);
    try {
      await addToCart(dish.id, dish.name, 1);
    } finally {
      setAddingDishId(null);
    }
  };

  return (
    <main className="workspace-shell">
      <section className="card chat-panel" aria-label="Genie conversational assistant">
        <div className="chat-header">
          <div style={{ display: "flex", alignItems: "center", gap: "0.65rem" }}>
            <div
              style={{
                width: 34,
                height: 34,
                borderRadius: 10,
                background: "var(--brand-soft)",
                color: "var(--brand)",
                display: "grid",
                placeItems: "center",
              }}
            >
              <Bot size={20} />
            </div>
            <div>
              <div style={{ fontWeight: 700, fontSize: "0.95rem" }}>Genie AI Assistant</div>
              <div style={{ fontSize: "0.76rem", color: "var(--text-muted)" }}>
                {user.city} • {user.diet}
                {user.allergens.length > 0 ? ` • Excludes ${user.allergens.join(", ")}` : ""}
              </div>
            </div>
          </div>
          <div style={{ display: "flex", alignItems: "center", gap: "0.45rem", flexWrap: "wrap", justifyContent: "flex-end" }}>
            <select
              className="select"
              value={voiceLanguage}
              onChange={(e) => handleVoiceLanguageChange(e.target.value)}
              aria-label="Voice reply language"
              title="Voice reply language (Sarvam Bulbul)"
              style={{
                width: "auto",
                padding: "0.28rem 1.8rem 0.28rem 0.55rem",
                fontSize: "0.75rem",
                borderRadius: 999,
              }}
            >
              {VOICE_LANGUAGES.map((lang) => (
                <option key={lang.code} value={lang.code}>
                  {lang.label}
                </option>
              ))}
            </select>

            {(speakingMessageId || ttsLoadingMessageId) && (
              <button
                type="button"
                className="btn btn-danger btn-sm"
                onClick={stopSpeaking}
                aria-label="Stop voice playback"
                style={{ borderRadius: 999, padding: "0.3rem 0.7rem", fontSize: "0.75rem" }}
              >
                <Square size={11} fill="currentColor" />
                <span>Stop Audio</span>
              </button>
            )}

            <button
              type="button"
              onClick={toggleVoiceReply}
              aria-pressed={voiceReplyEnabled}
              title={
                voiceReplyEnabled
                  ? "Voice replies are ON (uses Sarvam credits). Click to turn OFF."
                  : "Voice replies are OFF (saves Sarvam credits). Click to turn ON."
              }
              className={`voice-toggle-btn ${voiceReplyEnabled ? "on" : "off"}`}
            >
              {voiceReplyEnabled ? <Volume2 size={14} /> : <VolumeX size={14} />}
              <span>Voice: {voiceReplyEnabled ? "ON" : "OFF"}</span>
            </button>

            <span className="badge badge-success">
              <ShieldCheck size={12} /> MCP Guarded
            </span>
          </div>
        </div>

        <div className="chat-scroll" ref={scrollRef}>
          {messages.length === 0 && (
            <div style={{ margin: "auto", textAlign: "center", maxWidth: 520, padding: "1rem" }}>
              <Sparkles size={32} style={{ color: "var(--brand)", marginBottom: "0.6rem" }} />
              <h2 style={{ margin: "0 0 0.4rem", fontSize: "1.35rem" }}>
                What are you craving, {user.name.split(" ")[0]}?
              </h2>
              <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", margin: "0 0 1.25rem" }}>
                I search real menus via MCP, enforce your dietary and allergen safety rules, and always show an order preview before placing anything.
              </p>
              <div style={{ display: "flex", flexWrap: "wrap", gap: "0.45rem", justifyContent: "center" }}>
                {SUGGESTION_CHIPS.map((chip) => (
                  <button
                    key={chip}
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void sendMessage(chip)}
                  >
                    {chip}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((msg) => (
            <div key={msg.id} className={`msg-row ${msg.role}`}>
              {msg.role === "assistant" && msg.tools && msg.tools.length > 0 && (
                <ToolTraceBar tools={msg.tools} />
              )}

              <div className={`msg-bubble ${msg.role}`}>
                {msg.content || (msg.streaming ? (
                  <span style={{ display: "inline-flex", alignItems: "center", gap: "0.4rem", color: "var(--text-muted)" }}>
                    <Loader2 size={14} className="spin" /> Thinking...
                  </span>
                ) : "")}
              </div>

              {msg.role === "assistant" && !msg.streaming && msg.content.trim().length > 0 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void speakMessage(msg.id, msg.content)}
                  aria-label={
                    speakingMessageId === msg.id || ttsLoadingMessageId === msg.id
                      ? "Stop speaking this reply"
                      : "Play this reply aloud"
                  }
                  style={{
                    padding: "0.18rem 0.5rem",
                    fontSize: "0.74rem",
                    color:
                      speakingMessageId === msg.id ? "var(--brand)" : "var(--text-muted)",
                  }}
                >
                  {ttsLoadingMessageId === msg.id ? (
                    <>
                      <Loader2 size={12} className="spin" /> Loading voice...
                    </>
                  ) : speakingMessageId === msg.id ? (
                    <>
                      <Square size={11} fill="currentColor" /> Stop voice
                    </>
                  ) : (
                    <>
                      <Volume2 size={12} /> Listen
                    </>
                  )}
                </button>
              )}

              {msg.restaurants && msg.restaurants.length > 0 && (
                <div className="card-grid">
                  {msg.restaurants.slice(0, 6).map((r) => (
                    <RestaurantCard key={r.id} restaurant={r} />
                  ))}
                </div>
              )}

              {msg.dishes && msg.dishes.length > 0 && (
                <div className="card-grid">
                  {msg.dishes.slice(0, 6).map((d) => (
                    <DishCard
                      key={d.id}
                      dish={d}
                      adding={addingDishId === d.id}
                      onAdd={(dish) => void handleAddDish(dish)}
                      onSwap={(dish) =>
                        void sendMessage(`Find a cheaper or milder alternative to ${dish.name}`)
                      }
                    />
                  ))}
                </div>
              )}

              {msg.orderPreview && (
                <div className="card" style={{ padding: "0.95rem", width: "100%", maxWidth: 420 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", marginBottom: "0.45rem" }}>
                    <strong>Order Preview Ready</strong>
                    <span className="badge badge-brand">
                      ETA ~{msg.orderPreview.deliveryEstimate.etaMinutes} min
                    </span>
                  </div>
                  <div style={{ fontSize: "0.86rem", color: "var(--text-secondary)", marginBottom: "0.55rem" }}>
                    {msg.orderPreview.restaurant.name} • Total{" "}
                    <strong>{formatINR(msg.orderPreview.pricing.total)}</strong>
                  </div>
                  <div style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginBottom: "0.65rem" }}>
                    Tap the mic and say “Confirm my order” or review below.
                  </div>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm btn-block"
                    onClick={() => setPreview(msg.orderPreview!)}
                  >
                    Review & Confirm Order
                  </button>
                </div>
              )}

              {msg.order && (
                <div className="card" style={{ padding: "0.95rem", width: "100%", maxWidth: 420 }}>
                  <div style={{ display: "flex", justifyContent: "space-between", marginBottom: "0.4rem" }}>
                    <strong>{msg.order.orderNumber}</strong>
                    <span className="badge badge-success">{msg.order.status}</span>
                  </div>
                  <Link href={`/orders/${msg.order.id}`} className="btn btn-secondary btn-sm btn-block">
                    Track Order
                  </Link>
                </div>
              )}
            </div>
          ))}

          {voiceNotice && (
            <div className="alert alert-warn" role="status" style={{ alignItems: "center", justifyContent: "space-between" }}>
              <span>{voiceNotice}</span>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setVoiceNotice(null)}
                aria-label="Dismiss voice notice"
                style={{ padding: "0.15rem" }}
              >
                <X size={14} />
              </button>
            </div>
          )}

          {chatError && (
            <div className="alert alert-error" role="alert">
              {chatError}
            </div>
          )}
        </div>

        <form className="chat-composer" onSubmit={handleSubmit}>
          <label htmlFor="genie-input" className="sr-only">
            Message Genie
          </label>
          {recording ? (
            <div className="voice-recording-bar" role="status" aria-live="polite">
              <span className="voice-rec-dot" aria-hidden="true" />
              <span className="voice-rec-text">
                Listening… {formatDuration(recordingSeconds)}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={cancelRecording}
                aria-label="Cancel recording"
              >
                <X size={14} /> Cancel
              </button>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={stopAndSendRecording}
                aria-label="Stop and send voice command"
              >
                <Square size={12} fill="currentColor" /> Send Voice
              </button>
            </div>
          ) : (
            <>
              <button
                type="button"
                className={`btn btn-secondary voice-mic-btn ${transcribing ? "busy" : ""}`}
                onClick={() => void startRecording()}
                disabled={sending || transcribing}
                aria-label="Record voice command"
                title={
                  transcribing
                    ? "Transcribing with Sarvam Saaras..."
                    : "Speak your food order (Sarvam AI)"
                }
              >
                {transcribing ? <Loader2 size={17} className="spin" /> : <Mic size={17} />}
              </button>
              <input
                id="genie-input"
                className="input"
                placeholder={
                  transcribing
                    ? "Transcribing your voice command..."
                    : "Ask Genie or tap the mic to order by voice..."
                }
                value={input}
                onChange={(e) => setInput(e.target.value)}
                disabled={sending || transcribing}
              />
              <button
                type="submit"
                className="btn btn-primary"
                disabled={sending || transcribing || !input.trim()}
                aria-label="Send message"
              >
                {sending ? <Loader2 size={16} className="spin" /> : <Send size={16} />}
                <span>Send</span>
              </button>
            </>
          )}
        </form>
      </section>

      <CartSidebar />
    </main>
  );
}
