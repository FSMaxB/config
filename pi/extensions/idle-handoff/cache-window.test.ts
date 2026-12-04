import assert from "node:assert/strict";
import test from "node:test";
import { CacheWindow, cacheRetention, cacheTtl } from "./cache-window.ts";
import { Duration } from "./duration.ts";

const TOUCHED_AT = new Date("2026-01-01T12:00:00Z");

test("for a 5-minute TTL the handoff starts 280 s after the touch, later than pi's warmer decides at 270 s", () => {
  // arrange
  const window = new CacheWindow(TOUCHED_AT, Duration.ofMinutes(5));
  const warmerDecidesAt = secondsAfterTouch(270);
  const expected = secondsAfterTouch(280);

  // act
  const handoffAt = window.handoffAt();

  // assert
  assert.deepEqual(handoffAt, expected);
  assert.ok(handoffAt > warmerDecidesAt);
});

test("for a 1 h TTL the handoff starts 3580 s after the touch", () => {
  // arrange
  const window = new CacheWindow(TOUCHED_AT, Duration.ofMinutes(60));
  const expected = secondsAfterTouch(3580);

  // act
  const handoffAt = window.handoffAt();

  // assert
  assert.deepEqual(handoffAt, expected);
});

test("a touch moves the window and keeps the TTL", () => {
  // arrange
  const window = new CacheWindow(TOUCHED_AT, Duration.ofMinutes(5));
  const later = secondsAfterTouch(100);

  // act
  const moved = window.touched(later);

  // assert
  assert.deepEqual(moved.touchedAt, later);
  assert.equal(moved.ttl.milliseconds, window.ttl.milliseconds);
  assert.deepEqual(window.touchedAt, TOUCHED_AT);
});

test("a request is startable until 5 s before expiry", () => {
  // arrange
  const window = new CacheWindow(TOUCHED_AT, Duration.ofMinutes(5));
  const sixSecondsBeforeExpiry = secondsAfterTouch(294);
  const fourSecondsBeforeExpiry = secondsAfterTouch(296);

  // act
  const early = window.startable(sixSecondsBeforeExpiry);
  const late = window.startable(fourSecondsBeforeExpiry);

  // assert
  assert.equal(early, true);
  assert.equal(late, false);
});

test("the TTL override wins over the model's promptCache", () => {
  // arrange
  const model = { provider: "pi-claude", promptCache: { short: 300, long: 3600 } };
  const overrides = new Map([["pi-claude", Duration.ofSeconds(1800)]]);

  // act
  const ttl = cacheTtl(model, overrides, "short");

  // assert
  assert.equal(ttl?.milliseconds, 1_800_000);
});

test("without an override the TTL comes from the model's promptCache for the retention", () => {
  // arrange
  const model = { provider: "anthropic", promptCache: { short: 300, long: 3600 } };

  // act
  const short = cacheTtl(model, new Map(), "short");
  const long = cacheTtl(model, new Map(), "long");

  // assert
  assert.equal(short?.milliseconds, 300_000);
  assert.equal(long?.milliseconds, 3_600_000);
});

test("a model with neither an override nor a promptCache tier has no TTL", () => {
  // arrange
  const bare = { provider: "pi-claude" };
  const withoutTier = { provider: "anthropic", promptCache: { short: 300 } };

  // act
  const fromBare = cacheTtl(bare, new Map(), "short");
  const fromMissingTier = cacheTtl(withoutTier, new Map(), "long");

  // assert
  assert.equal(fromBare, undefined);
  assert.equal(fromMissingTier, undefined);
});

test("the retention is long only when PI_CACHE_RETENTION says so", () => {
  // arrange
  const long = { PI_CACHE_RETENTION: "long" };
  const other = { PI_CACHE_RETENTION: "none" };

  // act
  const fromLong = cacheRetention(long);
  const fromOther = cacheRetention(other);
  const fromUnset = cacheRetention({});

  // assert
  assert.equal(fromLong, "long");
  assert.equal(fromOther, "short");
  assert.equal(fromUnset, "short");
});

function secondsAfterTouch(seconds: number): Date {
  return new Date(TOUCHED_AT.getTime() + seconds * 1000);
}
