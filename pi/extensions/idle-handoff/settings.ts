import { isRecord, numberProperty } from "../lib/untyped.ts";
import { Duration } from "./duration.ts";

// pi's own cache-miss notice starts at 20k missed tokens; below that a miss is cheaper than a continuation prompt.
export const DEFAULT_MIN_CONTEXT_TOKENS = 20_000;

// Reads the `idleHandoff` block of pi's settings. Every key falls back to its default on its own, so one wrong
// value does not discard the rest.
export function parseIdleHandoffSettings(settings: object): IdleHandoffSettings {
  const block: unknown = Reflect.get(settings, "idleHandoff");
  if (!isRecord(block)) return { enabled: true, minContextTokens: DEFAULT_MIN_CONTEXT_TOKENS, cacheTtlOverrides: new Map() };
  return {
    enabled: typeof block.enabled === "boolean" ? block.enabled : true,
    minContextTokens: numberProperty(block, "minContextTokens") ?? DEFAULT_MIN_CONTEXT_TOKENS,
    cacheTtlOverrides: parseCacheTtlOverrides(block.cacheTtlSeconds),
  };
}

function parseCacheTtlOverrides(value: unknown): ReadonlyMap<string, Duration> {
  const overrides = new Map<string, Duration>();
  if (!isRecord(value)) return overrides;
  for (const [provider, seconds] of Object.entries(value)) {
    if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds <= 0) continue;
    overrides.set(provider, Duration.ofSeconds(seconds));
  }
  return overrides;
}

export interface IdleHandoffSettings {
  enabled: boolean;
  minContextTokens: number;
  // Keyed by provider name; wins over the model's promptCache lifetime.
  cacheTtlOverrides: ReadonlyMap<string, Duration>;
}
