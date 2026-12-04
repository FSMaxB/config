import assert from "node:assert/strict";
import test from "node:test";
import { isIdleHandoffSession, latestIdleHandoff } from "./idle-handoff.ts";

test("a complete idle-handoff entry parses", () => {
  // arrange
  const data = { provider: "anthropic", modelId: "claude", thinkingLevel: "high", prompt: "Carry on." };
  const sessionManager = { getEntries: () => [handoffEntry(data)] };

  // act
  const handoff = latestIdleHandoff(sessionManager);

  // assert
  assert.deepEqual(handoff, data);
  assert.equal(isIdleHandoffSession(sessionManager), true);
});

test("an entry with a missing or non-string field is not a handoff", () => {
  // arrange
  const missing = { getEntries: () => [handoffEntry({ provider: "anthropic", modelId: "claude", thinkingLevel: "high" })] };
  const wrongType = { getEntries: () => [handoffEntry({ provider: "anthropic", modelId: "claude", thinkingLevel: 3, prompt: "Carry on." })] };

  // act
  const fromMissing = latestIdleHandoff(missing);
  const fromWrongType = latestIdleHandoff(wrongType);

  // assert
  assert.equal(fromMissing, undefined);
  assert.equal(fromWrongType, undefined);
  assert.equal(isIdleHandoffSession(missing), false);
});

test("the newest of two entries wins", () => {
  // arrange
  const older = handoffEntry({ provider: "a", modelId: "m", thinkingLevel: "low", prompt: "old" });
  const newer = handoffEntry({ provider: "b", modelId: "n", thinkingLevel: "high", prompt: "new" });
  const sessionManager = { getEntries: () => [older, newer] };

  // act
  const handoff = latestIdleHandoff(sessionManager);

  // assert
  assert.equal(handoff?.prompt, "new");
});

function handoffEntry(data: Record<string, unknown>): { type: string; customType: string; data: Record<string, unknown> } {
  return { type: "custom", customType: "idle-handoff", data };
}
