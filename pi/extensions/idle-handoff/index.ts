import { getSupportedThinkingLevels } from "@earendil-works/pi-ai";
import type { Api, AssistantMessage, Model } from "@earendil-works/pi-ai";
import { convertToLlm } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionCommandContext, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { activeRestrictedMode, freshModeEntries } from "../lib/mode-entry.ts";
import type { AgentMode } from "../lib/agent-mode.ts";
import { errorMessage } from "../lib/errors.ts";
import { IDLE_HANDOFF_ENTRY_TYPE, latestIdleHandoff } from "../lib/idle-handoff.ts";
import type { IdleHandoffEntry } from "../lib/idle-handoff.ts";
import { parseThinkingLevel } from "../lib/plan-mode-policy.ts";
import { QuestionState } from "../lib/question-state.ts";
import { askInWidget } from "../lib/question-widget.ts";
import { latestCustomEntry } from "../lib/session-entries.ts";
import { isRecord } from "../lib/untyped.ts";
import { CacheWindow, cacheRetention, cacheTtl } from "./cache-window.ts";
import { ConversationSnapshot } from "./conversation-snapshot.ts";
import { Duration } from "./duration.ts";
import { continuationInstruction } from "./instruction.ts";
import { promptPreview } from "./preview.ts";
import { parseIdleHandoffSettings } from "./settings.ts";
import type { IdleHandoffSettings } from "./settings.ts";

// Long enough for a few thousand output tokens at slow generation speeds; a side request still running then is stuck.
const GENERATION_TIMEOUT_MINUTES = 3;
const GENERATION_TIMEOUT = Duration.ofMinutes(GENERATION_TIMEOUT_MINUTES);
const ENABLED_ENTRY_TYPE = "idle-handoff-enabled";
const USAGE_KIND = "idle-handoff";
const FRESH_ARGUMENT = "fresh";
const FRESH_SESSION_OPTION = "Start a fresh session";
const KEEP_SESSION_OPTION = "Keep this session";

export default function idleHandoffExtension(pi: ExtensionAPI): void {
  // State lives in this closure, not at module level: pi re-runs the factory for new sessions.
  let phase: Phase = { kind: "dormant" };
  let snapshot: ConversationSnapshot | undefined;
  let touchedAt: Date | undefined;
  let lastReply: AssistantMessage | undefined;
  let pendingHandoff: PendingHandoff | undefined;
  let settings: IdleHandoffSettings = parseIdleHandoffSettings({});
  let sessionOverride: boolean | undefined;

  pi.on("session_start", async (event, context) => {
    settings = parseIdleHandoffSettings(pi.getSettings());
    sessionOverride = recordedOverride(context);
    cancel({ kind: "dormant" });
    snapshot = undefined;
    touchedAt = undefined;
    lastReply = undefined;
    if (event.reason !== "new") return;
    const handoff = latestIdleHandoff(context.sessionManager);
    if (handoff) await startHandedOffSession(handoff, context);
  });

  pi.on("session_tree", async (_event, context) => {
    sessionOverride = recordedOverride(context);
    forgetCachedPrefix();
  });

  pi.on("session_compact", async () => {
    forgetCachedPrefix();
  });

  pi.on("session_shutdown", async () => {
    cancel({ kind: "dormant" });
  });

  pi.on("agent_start", async () => {
    lastReply = undefined;
    cancel({ kind: "busy" });
  });

  // A message typed while the widget is open closes it, which keeps the session.
  pi.on("input", async () => {
    cancel(phase.kind === "busy" ? phase : { kind: "dormant" });
  });

  // Sees the final request messages, because no other extension registers this event.
  pi.on("context_with_system", async (event) => {
    snapshot = new ConversationSnapshot(structuredClone(event.messages));
    touchedAt = new Date();
  });

  pi.on("message_end", async (event) => {
    if (event.message.role !== "assistant") return;
    snapshot = snapshot?.replied(event.message);
    lastReply = event.message;
  });

  pi.on("agent_settled", async (event, context) => {
    if (event.aborted || lastReply?.stopReason !== "stop" || snapshot === undefined) {
      cancel({ kind: "dormant" });
      return;
    }
    arm(context);
  });

  // pi's warmer refreshes the cache entry, so the expiry moves; the decision itself is never overridden.
  pi.on("cache_warming_decision", async (event) => {
    if (phase.kind !== "armed" || event.action !== "warm") return;
    scheduleHandoff(phase.window.touched(new Date()), phase.context);
  });

  // The cache belongs to the old model and reasoning settings.
  pi.on("model_select", async () => {
    forgetCachedPrefix();
  });

  pi.on("thinking_level_select", async () => {
    forgetCachedPrefix();
  });

  pi.registerCommand("idle-handoff", {
    description: "Offer a continuation prompt before the prompt cache expires: on, off, or now",
    getArgumentCompletions: (prefix) => ["on", "off", "now"].filter((argument) => argument.startsWith(prefix)).map((value) => ({ value, label: value })),
    handler: async (commandArguments, context) => {
      const argument = commandArguments.trim();
      switch (argument) {
        case "":
          context.ui.notify(describeState(context), "info");
          return;
        case "on":
        case "off":
          setSwitch(argument, context);
          return;
        case "now":
          await handOffNow(context);
          return;
        case FRESH_ARGUMENT:
          await startFreshSession(context);
          return;
        default:
          context.ui.notify(`Unknown argument "${argument}". Use /idle-handoff, /idle-handoff on, off or now.`, "error");
      }
    },
  });

  function isEnabled(): boolean {
    return sessionOverride ?? settings.enabled;
  }

  function cancel(next: Phase): void {
    switch (phase.kind) {
      case "armed":
        clearTimeout(phase.timer);
        break;
      case "generating":
      case "offering":
        phase.abort.abort();
        break;
      case "busy":
      case "dormant":
        break;
    }
    phase = next;
  }

  function forgetCachedPrefix(): void {
    cancel({ kind: "dormant" });
    snapshot = undefined;
  }

  function arm(context: ExtensionContext): void {
    const model = context.model;
    if (!isEnabled() || model === undefined || !context.hasUI || touchedAt === undefined) {
      cancel({ kind: "dormant" });
      return;
    }
    const ttl = cacheTtl(model, settings.cacheTtlOverrides, cacheRetention());
    const tokens = context.getContextUsage()?.tokens;
    if (ttl === undefined || tokens === null || tokens === undefined || tokens < settings.minContextTokens) {
      cancel({ kind: "dormant" });
      return;
    }
    scheduleHandoff(new CacheWindow(touchedAt, ttl), context);
  }

  function scheduleHandoff(window: CacheWindow, context: ExtensionContext): void {
    const delay = Math.max(0, window.handoffAt().getTime() - Date.now());
    const timer = setTimeout(() => void generate(context, Trigger.Timer), delay);
    cancel({ kind: "armed", window, timer, context });
  }

  async function generate(context: ExtensionContext, trigger: Trigger): Promise<void> {
    const model = context.model;
    const current = snapshot;
    if (model === undefined || current === undefined) {
      cancel({ kind: "dormant" });
      return;
    }
    // After the machine slept the cache may be gone, and a side request would pay the full miss itself.
    if (trigger === Trigger.Timer && (phase.kind !== "armed" || !phase.window.startable(new Date()))) {
      cancel({ kind: "dormant" });
      return;
    }
    const abort = new AbortController();
    const generating: Phase = { kind: "generating", abort };
    cancel(generating);
    const timeout = setTimeout(() => {
      abort.abort();
    }, GENERATION_TIMEOUT.milliseconds);
    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-argument -- ExtensionContext.model is typed Model<any>
      await generateAndOffer(context, model, current, generating, abort);
    } finally {
      clearTimeout(timeout);
    }
  }

  async function generateAndOffer(
    context: ExtensionContext,
    model: Model<Api>,
    current: ConversationSnapshot,
    generating: Phase,
    abort: AbortController,
  ): Promise<void> {
    const reply = await requestContinuationPrompt(context, model, current, abort.signal);
    if (reply.kind === "failed") {
      if (phase === generating) {
        context.ui.notify(`Idle handoff: no continuation prompt (${reply.reason}).`, "warning");
        cancel({ kind: "dormant" });
      }
      return;
    }
    pi.appendUsage({ kind: USAGE_KIND, provider: model.provider, model: model.id, usage: reply.message.usage, note: "continuation prompt" });
    if (phase !== generating) return;
    if (reply.message.content.some((block) => block.type === "toolCall")) {
      // Releases the bridge's query, which waits for the result of the call forever.
      abort.abort();
      context.ui.notify("Idle handoff: the model called a tool instead of writing a continuation prompt.", "warning");
      cancel({ kind: "dormant" });
      return;
    }
    const prompt = replyText(reply.message);
    if (reply.message.stopReason === "error" || reply.message.stopReason === "aborted" || prompt === "") {
      context.ui.notify(`Idle handoff: no continuation prompt (${reply.message.errorMessage ?? "empty reply"}).`, "warning");
      cancel({ kind: "dormant" });
      return;
    }
    await offer(context, prompt, model);
  }

  async function requestContinuationPrompt(
    context: ExtensionContext,
    model: Model<Api>,
    current: ConversationSnapshot,
    signal: AbortSignal,
  ): Promise<{ kind: "replied"; message: AssistantMessage } | { kind: "failed"; reason: string }> {
    const instruction = continuationInstruction(context.sessionManager.getSessionFile());
    const messages = convertToLlm([...current.withInstruction(instruction, new Date())]);
    const level = pi.getThinkingLevel();
    // The same model, reasoning, session id and cache retention as the real requests keep the cache key.
    try {
      const message = await context.modelRegistry
        .streamSimple(model, { messages }, {
          sessionId: context.sessionManager.getSessionId(),
          reasoning: level === "off" ? undefined : level,
          disableContinuation: true,
          signal,
        })
        .result();
      return { kind: "replied", message };
    } catch (error) {
      return { kind: "failed", reason: errorMessage(error) };
    }
  }

  async function offer(context: ExtensionContext, prompt: string, model: Model<Api>): Promise<void> {
    const abort = new AbortController();
    const offering: Phase = { kind: "offering", abort };
    cancel(offering);
    const state = QuestionState.open(
      [
        { title: FRESH_SESSION_OPTION, description: "Opens a new session with the full prompt in the editor" },
        { title: KEEP_SESSION_OPTION, description: "Your next message re-sends the whole context once" },
      ],
      "single",
      "forbidden",
    );
    const end = await askInWidget(
      context.ui,
      { question: "This session's prompt cache is about to expire. Continue in a fresh session from this prompt?", context: promptPreview(prompt) },
      state,
      abort.signal,
    );
    if (phase !== offering) return;
    cancel({ kind: "dormant" });
    if (end.kind !== "answered" || end.answer.kind !== "selection" || end.answer.selections[0] !== FRESH_SESSION_OPTION) return;
    pendingHandoff = {
      parentSession: context.sessionManager.getSessionFile(),
      mode: activeRestrictedMode(context.sessionManager).mode,
      entry: { provider: model.provider, modelId: model.id, thinkingLevel: pi.getThinkingLevel(), prompt },
    };
    // newSession only exists on the command context, so the switch is dispatched as a command.
    pi.sendUserMessage(`/idle-handoff ${FRESH_ARGUMENT}`, { expandPromptTemplates: true });
  }

  async function startFreshSession(context: ExtensionCommandContext): Promise<void> {
    const handoff = pendingHandoff;
    pendingHandoff = undefined;
    if (!handoff) {
      context.ui.notify("No idle handoff is pending.", "error");
      return;
    }
    const { cancelled } = await context.newSession({
      parentSession: handoff.parentSession,
      // Runs before session_start fires in the new runtime, which reads the entry there.
      setup: async (sessionManager) => {
        sessionManager.appendCustomEntry(IDLE_HANDOFF_ENTRY_TYPE, handoff.entry);
        for (const { entryType, data } of freshModeEntries(handoff.mode)) sessionManager.appendCustomEntry(entryType, data);
      },
    });
    if (cancelled) context.ui.notify("Fresh session was cancelled; this session stays as it is.", "warning");
  }

  async function startHandedOffSession(handoff: IdleHandoffEntry, context: ExtensionContext): Promise<void> {
    // The new runtime's availability snapshot is still being computed while session_start runs, so find()
    // reads the registered providers directly; setModel still refuses a provider without configured auth.
    const model = context.modelRegistry.find(handoff.provider, handoff.modelId);
    if (model === undefined || !(await pi.setModel(model))) {
      context.ui.notify(`Idle handoff: ${handoff.provider}/${handoff.modelId} is not available. Pick a model; the prompt is in the editor.`, "error");
    } else {
      const level = parseThinkingLevel(handoff.thinkingLevel);
      if (level !== undefined && getSupportedThinkingLevels(model).includes(level)) pi.setThinkingLevel(level);
    }
    // The host is still rebinding the session during session_start.
    setTimeout(() => {
      context.ui.setEditorText(handoff.prompt);
    }, 0);
  }

  function setSwitch(next: Switch, context: ExtensionContext): void {
    const enabled = next === "on";
    pi.appendEntry(ENABLED_ENTRY_TYPE, { enabled });
    sessionOverride = enabled;
    if (!enabled) {
      cancel({ kind: "dormant" });
    } else if (context.isIdle() && snapshot !== undefined) {
      arm(context);
    }
    context.ui.notify(`Idle handoff ${next} for this session.`, "info");
  }

  async function handOffNow(context: ExtensionContext): Promise<void> {
    if (!context.isIdle() || snapshot === undefined) {
      context.ui.notify("Idle handoff needs an idle session with at least one finished run.", "warning");
      return;
    }
    await generate(context, Trigger.Command);
  }

  function describeState(context: ExtensionContext): string {
    const ttl = context.model === undefined ? undefined : cacheTtl(context.model, settings.cacheTtlOverrides, cacheRetention());
    return [
      `Idle handoff is ${isEnabled() ? "on" : "off"} for this session.`,
      `Cache TTL for the current model: ${ttl === undefined ? "unknown (no handoff)" : `${ttl.seconds()} s`}.`,
      `Phase: ${describePhase(phase)}.`,
    ].join(" ");
  }
}

function describePhase(phase: Phase): string {
  switch (phase.kind) {
    case "busy":
      return "a run is active";
    case "dormant":
      return "nothing scheduled";
    case "armed":
      return `armed, fires at ${phase.window.handoffAt().toLocaleTimeString()}`;
    case "generating":
      return "writing the continuation prompt";
    case "offering":
      return "waiting for your answer";
  }
}

function recordedOverride(context: ExtensionContext): boolean | undefined {
  const data = latestCustomEntry(context.sessionManager.getBranch(), ENABLED_ENTRY_TYPE)?.data;
  return isRecord(data) && typeof data.enabled === "boolean" ? data.enabled : undefined;
}

function replyText(reply: AssistantMessage): string {
  return reply.content
    .flatMap((block) => (block.type === "text" ? [block.text] : []))
    .join("")
    .trim();
}

const Trigger = { Timer: "timer", Command: "command" } as const;
type Trigger = (typeof Trigger)[keyof typeof Trigger];

type Phase =
  | { kind: "busy" } // a run is active
  | { kind: "dormant" } // idle, nothing scheduled
  | { kind: "armed"; window: CacheWindow; timer: NodeJS.Timeout; context: ExtensionContext }
  | { kind: "generating"; abort: AbortController }
  | { kind: "offering"; abort: AbortController };

type Switch = "on" | "off";

interface PendingHandoff {
  parentSession: string | undefined;
  mode: AgentMode;
  entry: IdleHandoffEntry;
}
