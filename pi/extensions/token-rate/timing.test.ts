import assert from "node:assert/strict";
import { test } from "node:test";
import { finishResponse, receiveDelta, ResponseTiming, TimingHistory, TOKEN_RATE_ENTRY } from "./timing.ts";
import type { FinishedMessage, ResponseStream } from "./timing.ts";

test("finishResponse measures TTFT from the request start and generation from the first token", () => {
  // arrange
  const requestStart = 1000;
  const firstDeltaAt = 2300;
  const endAt = 14_500;
  const expectedTimeToFirstTokenMs = 1300;
  const expectedGenerationMs = 12_200;
  const streaming = receiveDelta({ kind: "awaiting-first-token" }, firstDeltaAt);

  // act
  const finished = finishResponse(streaming, message({ timestamp: requestStart, usage: { output: 512 } }), endAt);

  // assert
  assert.equal(finished.kind, "finished");
  assert.equal(finished.timing.timeToFirstTokenMs, expectedTimeToFirstTokenMs);
  assert.equal(finished.timing.generationMs, expectedGenerationMs);
  assert.equal(finished.timing.outputTokens, 512);
});

for (const stopReason of ["aborted", "error"]) {
  test(`finishResponse records nothing for a ${stopReason} response`, () => {
    // arrange
    const expected: ResponseStream = { kind: "idle" };
    const streaming: ResponseStream = { kind: "streaming", firstTokenAt: 2000 };

    // act
    const finished = finishResponse(streaming, message({ stopReason }), 5000);

    // assert
    assert.deepEqual(finished, expected);
  });
}

test("finishResponse records nothing when no delta arrived", () => {
  // arrange
  const expected: ResponseStream = { kind: "idle" };
  const awaiting: ResponseStream = { kind: "awaiting-first-token" };

  // act
  const finished = finishResponse(awaiting, message({}), 5000);

  // assert
  assert.deepEqual(finished, expected);
});

test("a generation under 250 ms has no rate", () => {
  // arrange
  const timing = new ResponseTiming({
    provider: "anthropic",
    model: "claude",
    outputTokens: 20,
    timeToFirstTokenMs: 400,
    generationMs: 100,
  });

  // act
  const rate = timing.tokensPerSecond();

  // assert
  assert.equal(rate, undefined);
});

test("footerText is token-weighted and limited to the model", () => {
  // arrange
  const expected = "50 tok/s · 0.5s TTFT · avg 60 tok/s";
  const history = new TimingHistory([
    timing("x", { outputTokens: 100, generationMs: 1000, timeToFirstTokenMs: 200 }),
    timing("y", { outputTokens: 1000, generationMs: 1000, timeToFirstTokenMs: 100 }),
    timing("x", { outputTokens: 200, generationMs: 4000, timeToFirstTokenMs: 500 }),
  ]);

  // act
  const text = history.footerText({ provider: "p", model: "x" });

  // assert
  assert.equal(text, expected);
});

test("footerText is undefined for a model with only unmeasurable responses", () => {
  // arrange
  const history = new TimingHistory([timing("x", { outputTokens: 10, generationMs: 100, timeToFirstTokenMs: 200 })]);

  // act
  const text = history.footerText({ provider: "p", model: "x" });

  // assert
  assert.equal(text, undefined);
});

test("fromBranch round-trips stored timings and skips everything else", () => {
  // arrange
  const stored = timing("x", { outputTokens: 512, generationMs: 12_200, timeToFirstTokenMs: 1300 });
  const expected = [stored.toData()];

  // act
  const history = TimingHistory.fromBranch([
    { type: "message" },
    { type: "custom", customType: "other", data: stored.toData() },
    { type: "custom", customType: TOKEN_RATE_ENTRY, data: { ...stored.toData(), outputTokens: "512" } },
    { type: "custom", customType: TOKEN_RATE_ENTRY, data: stored.toData() },
  ]);

  // assert
  assert.deepEqual(
    history.timings.map((entry) => entry.toData()),
    expected,
  );
});

function timing(model: string, overrides: TimingOverrides): ResponseTiming {
  return new ResponseTiming({ provider: "p", model, ...overrides });
}

interface TimingOverrides {
  outputTokens: number;
  generationMs: number;
  timeToFirstTokenMs: number;
}

function message(overrides: Partial<FinishedMessage>): FinishedMessage {
  return {
    provider: "p",
    model: "x",
    timestamp: 1000,
    stopReason: "stop",
    usage: { output: 100 },
    ...overrides,
  };
}
