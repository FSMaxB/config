import { formatDuration } from "../lib/format.ts";
import { MILLISECONDS_PER_SECOND } from "../lib/units.ts";
import { isRecord, numberProperty, stringProperty } from "../lib/untyped.ts";

export const TOKEN_RATE_ENTRY = "token-rate";

// Responses that arrive in one burst (non-streamed replies, short tool calls) finish within a
// few event-loop ticks, so a rate computed from them says nothing about generation speed.
const MIN_MEASURABLE_GENERATION_MS = 250;

// Only responses the model finished on its own have a complete token count and end time.
const MEASURED_STOP_REASONS: ReadonlySet<string> = new Set(["stop", "length", "toolUse"]);

/** The stream after a streamed delta arrived at `now` (epoch ms). */
export function receiveDelta(stream: ResponseStream, now: number): ResponseStream {
  return stream.kind === "awaiting-first-token" ? { kind: "streaming", firstTokenAt: now } : stream;
}

/** The stream after `message` ended at `now`: finished with a timing, or idle when it is not measurable. */
export function finishResponse(stream: ResponseStream, message: FinishedMessage, now: number): ResponseStream {
  if (stream.kind !== "streaming") return { kind: "idle" };
  if (!MEASURED_STOP_REASONS.has(message.stopReason) || message.usage.output === 0) return { kind: "idle" };
  return {
    kind: "finished",
    timing: new ResponseTiming({
      provider: message.provider,
      model: message.model,
      outputTokens: message.usage.output,
      timeToFirstTokenMs: Math.max(0, stream.firstTokenAt - message.timestamp),
      generationMs: now - stream.firstTokenAt,
    }),
  };
}

/** Response timings recorded on the current session branch, oldest first. */
export class TimingHistory {
  readonly timings: readonly ResponseTiming[];

  constructor(timings: readonly ResponseTiming[]) {
    this.timings = timings;
  }

  static fromBranch(entries: readonly BranchEntry[]): TimingHistory {
    const timings: ResponseTiming[] = [];
    for (const entry of entries) {
      if (entry.type !== "custom" || entry.customType !== TOKEN_RATE_ENTRY) continue;
      const timing = parseResponseTiming(entry.data);
      if (timing !== undefined) timings.push(timing);
    }
    return new TimingHistory(timings);
  }

  with(timing: ResponseTiming): TimingHistory {
    return new TimingHistory([...this.timings, timing]);
  }

  /** Footer text for `model`, or undefined before its first measurable response. */
  footerText(model: ModelKey): string | undefined {
    const measurable = this.timings.filter((timing) => timing.isFrom(model) && timing.tokensPerSecond() !== undefined);
    const latest = measurable.at(-1);
    const latestRate = latest?.tokensPerSecond();
    if (latest === undefined || latestRate === undefined) return undefined;
    const totalTokens = measurable.reduce((sum, timing) => sum + timing.outputTokens, 0);
    const totalSeconds = measurable.reduce((sum, timing) => sum + timing.generationMs / MILLISECONDS_PER_SECOND, 0);
    const averageRate = totalTokens / totalSeconds;
    return `${Math.round(latestRate)} tok/s · ${formatDuration(latest.timeToFirstTokenMs)} TTFT · avg ${Math.round(averageRate)} tok/s`;
  }
}

/** The timing a `token-rate` entry holds, or undefined when its data is malformed. */
function parseResponseTiming(data: unknown): ResponseTiming | undefined {
  if (!isRecord(data)) return undefined;
  const provider = stringProperty(data, "provider");
  const model = stringProperty(data, "model");
  const outputTokens = numberProperty(data, "outputTokens");
  const timeToFirstTokenMs = numberProperty(data, "timeToFirstTokenMs");
  const generationMs = numberProperty(data, "generationMs");
  if (
    provider === undefined ||
    model === undefined ||
    outputTokens === undefined ||
    timeToFirstTokenMs === undefined ||
    generationMs === undefined
  ) {
    return undefined;
  }
  return new ResponseTiming({ provider, model, outputTokens, timeToFirstTokenMs, generationMs });
}

/** Progress of the assistant response that is currently streaming. */
export type ResponseStream =
  | { kind: "idle" }
  | { kind: "awaiting-first-token" }
  | { kind: "streaming"; firstTokenAt: number }
  | { kind: "finished"; timing: ResponseTiming };

/** One assistant response's timing; `toData()` is what a `token-rate` entry persists. */
export class ResponseTiming {
  readonly provider: string;
  readonly model: string;
  readonly outputTokens: number;
  readonly timeToFirstTokenMs: number;
  readonly generationMs: number;

  constructor(data: ResponseTimingData) {
    this.provider = data.provider;
    this.model = data.model;
    this.outputTokens = data.outputTokens;
    this.timeToFirstTokenMs = data.timeToFirstTokenMs;
    this.generationMs = data.generationMs;
  }

  /** Output tokens per second of generation, or undefined when generation was too short to measure. */
  tokensPerSecond(): number | undefined {
    if (this.generationMs < MIN_MEASURABLE_GENERATION_MS) return undefined;
    return this.outputTokens / (this.generationMs / MILLISECONDS_PER_SECOND);
  }

  isFrom(model: ModelKey): boolean {
    return this.provider === model.provider && this.model === model.model;
  }

  toData(): ResponseTimingData {
    return {
      provider: this.provider,
      model: this.model,
      outputTokens: this.outputTokens,
      timeToFirstTokenMs: this.timeToFirstTokenMs,
      generationMs: this.generationMs,
    };
  }
}

/** The parts of a finished assistant message the timing needs; structural, so tests need no pi packages. */
export interface FinishedMessage {
  readonly provider: string;
  readonly model: string;
  /** Request start, epoch ms. */
  readonly timestamp: number;
  readonly stopReason: string;
  readonly usage: { readonly output: number };
}

export interface ModelKey {
  readonly provider: string;
  readonly model: string;
}

export interface ResponseTimingData {
  provider: string;
  model: string;
  outputTokens: number;
  timeToFirstTokenMs: number;
  generationMs: number;
}

interface BranchEntry {
  type: string;
  customType?: string;
  data?: unknown;
}
