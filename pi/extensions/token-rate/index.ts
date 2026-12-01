import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { finishResponse, receiveDelta, TimingHistory, TOKEN_RATE_ENTRY } from "./timing.ts";
import type { ModelKey, ResponseStream } from "./timing.ts";

const STATUS_KEY = "token-rate";
// The stream events that carry generated tokens; start/end events carry none.
const TOKEN_EVENTS: ReadonlySet<string> = new Set(["text_delta", "thinking_delta", "toolcall_delta"]);
const IDLE: ResponseStream = { kind: "idle" };

export default function tokenRateExtension(pi: ExtensionAPI): void {
  // State lives in this closure, not at module level: pi re-runs the factory for new sessions.
  let stream: ResponseStream = IDLE;
  let history = new TimingHistory([]);

  pi.on("session_start", async (_event, context) => {
    restore(context);
  });
  pi.on("session_tree", async (_event, context) => {
    restore(context);
  });
  pi.on("model_select", async (event, context) => {
    showFooter(context, modelKey(event.model));
  });

  pi.on("message_start", async (event) => {
    if (event.message.role !== "assistant") return;
    stream = { kind: "awaiting-first-token" };
  });

  pi.on("message_update", async (event) => {
    if (!TOKEN_EVENTS.has(event.assistantMessageEvent.type)) return;
    stream = receiveDelta(stream, Date.now());
  });

  // message_end fires before pi persists the message, so the entry is only added at turn_end.
  pi.on("message_end", async (event) => {
    if (event.message.role !== "assistant") return;
    stream = finishResponse(stream, event.message, Date.now());
  });

  pi.on("turn_end", async (event, context) => {
    const finished = stream;
    stream = IDLE;
    if (finished.kind !== "finished" || event.outcome !== "completed") return undefined;
    history = history.with(finished.timing);
    showFooter(context, activeModel(context));
    return {
      entries: [...event.entries, { type: "custom" as const, customType: TOKEN_RATE_ENTRY, data: finished.timing.toData() }],
    };
  });

  function restore(context: ExtensionContext): void {
    stream = IDLE;
    history = TimingHistory.fromBranch(context.sessionManager.getBranch());
    showFooter(context, activeModel(context));
  }

  function showFooter(context: ExtensionContext, model: ModelKey | undefined): void {
    if (!context.hasUI) return;
    const text = model === undefined ? undefined : history.footerText(model);
    context.ui.setStatus(STATUS_KEY, text === undefined ? undefined : context.ui.theme.fg("dim", text));
  }
}

function activeModel(context: ExtensionContext): ModelKey | undefined {
  return context.model === undefined ? undefined : modelKey(context.model);
}

function modelKey(model: { provider: string; id: string }): ModelKey {
  return { provider: model.provider, model: model.id };
}
