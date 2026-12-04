import assert from "node:assert/strict";
import test from "node:test";
import { Duration } from "./duration.ts";
import { DEFAULT_MIN_CONTEXT_TOKENS, parseIdleHandoffSettings } from "./settings.ts";

test("a missing block gives the defaults", () => {
  // arrange
  const settings = {};

  // act
  const parsed = parseIdleHandoffSettings(settings);

  // assert
  assert.deepEqual(parsed, { enabled: true, minContextTokens: DEFAULT_MIN_CONTEXT_TOKENS, cacheTtlOverrides: new Map() });
});

test("every key is parsed", () => {
  // arrange
  const settings = { idleHandoff: { enabled: false, minContextTokens: 5000, cacheTtlSeconds: { "pi-claude": 3600 } } };
  const expectedOverrides = new Map([["pi-claude", Duration.ofSeconds(3600)]]);

  // act
  const parsed = parseIdleHandoffSettings(settings);

  // assert
  assert.equal(parsed.enabled, false);
  assert.equal(parsed.minContextTokens, 5000);
  assert.deepEqual(parsed.cacheTtlOverrides, expectedOverrides);
});

test("a key with the wrong type falls back on its own", () => {
  // arrange
  const settings = { idleHandoff: { enabled: "yes", minContextTokens: 7000, cacheTtlSeconds: "long" } };

  // act
  const parsed = parseIdleHandoffSettings(settings);

  // assert
  assert.equal(parsed.enabled, true);
  assert.equal(parsed.minContextTokens, 7000);
  assert.equal(parsed.cacheTtlOverrides.size, 0);
});

test("a TTL that is not a positive finite number is dropped", () => {
  // arrange
  const settings = { idleHandoff: { cacheTtlSeconds: { zero: 0, negative: -5, text: "60", infinite: Infinity, valid: 60 } } };

  // act
  const parsed = parseIdleHandoffSettings(settings);

  // assert
  assert.deepEqual([...parsed.cacheTtlOverrides.keys()], ["valid"]);
});
