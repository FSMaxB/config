import type { ModelPromptCache } from "@earendil-works/pi-ai";
import { after, Duration } from "./duration.ts";

// Starting the side request this long before the cache expires leaves time for the request to reach the
// provider (Claude Code takes a few seconds to start) and stays below 10% of a 5-minute TTL, so pi's cache
// warmer, which decides at 90% of the TTL, always decides first.
const REQUEST_LEAD_SECONDS = 20;
export const REQUEST_LEAD = Duration.ofSeconds(REQUEST_LEAD_SECONDS);
// A timer that fires later than this before expiry (after the machine slept) would reach the provider after
// the cache is gone, and the side request would pay the full miss itself.
const MINIMUM_LEAD_SECONDS = 5;
export const MINIMUM_LEAD = Duration.ofSeconds(MINIMUM_LEAD_SECONDS);

export class CacheWindow {
  readonly touchedAt: Date;
  readonly ttl: Duration;

  constructor(touchedAt: Date, ttl: Duration) {
    this.touchedAt = touchedAt;
    this.ttl = ttl;
  }

  touched(at: Date): CacheWindow {
    return new CacheWindow(at, this.ttl);
  }

  handoffAt(): Date {
    return after(this.touchedAt, this.ttl.minus(REQUEST_LEAD));
  }

  startable(now: Date): boolean {
    return now < after(this.touchedAt, this.ttl.minus(MINIMUM_LEAD));
  }
}

export function cacheRetention(environment: NodeJS.ProcessEnv = process.env): CacheRetention {
  return environment.PI_CACHE_RETENTION === "long" ? "long" : "short";
}

// The override wins, so a provider without promptCache (pi-claude) can still be covered.
export function cacheTtl(
  model: { provider: string; promptCache?: ModelPromptCache },
  overrides: ReadonlyMap<string, Duration>,
  retention: CacheRetention,
): Duration | undefined {
  const override = overrides.get(model.provider);
  if (override !== undefined) return override;
  const seconds = model.promptCache?.[retention];
  return seconds === undefined ? undefined : Duration.ofSeconds(seconds);
}

export type CacheRetention = "short" | "long";
