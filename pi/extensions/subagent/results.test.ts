import assert from "node:assert/strict";
import { test } from "node:test";
import type { Usage } from "@earendil-works/pi-ai";
import {
  emptyUsage,
  failureEvidence,
  finalizedMessageUsage,
  isFailedResult,
  isRunningResult,
  RUNNING_EXIT_CODE,
  subagentOutcome,
  sumUsage,
  truncateTaskOutput,
} from "./results.ts";
import type { SubagentOutcome } from "./results.ts";

test("native usage sums token and cost components without double-counting subsets", () => {
  // arrange
  const first = { ...emptyUsage(), input: 10, output: 5, cacheRead: 2, cacheWrite: 3,
    totalTokens: 20, reasoning: 4, cacheWrite1h: 1,
    cost: { input: 1, output: 2, cacheRead: 3, cacheWrite: 4, total: 10 } };
  const second = { ...emptyUsage(), input: 6, output: 2, totalTokens: 8,
    cost: { input: 0.5, output: 1, cacheRead: 0, cacheWrite: 0, total: 1.5 } };
  // act
  const total = sumUsage([first, undefined, second]);
  // assert
  assert.deepEqual(total, { input: 16, output: 7, cacheRead: 2, cacheWrite: 3,
    totalTokens: 28, reasoning: 4, cacheWrite1h: 1,
    cost: { input: 1.5, output: 3, cacheRead: 3, cacheWrite: 4, total: 11.5 } });
  assert.equal(first.input, 10);
  assert.equal(sumUsage([second]).reasoning, undefined);
  assert.equal(sumUsage([{ ...second, reasoning: 0 }]).reasoning, 0);
});

test("completed child tool calls contribute usage once across event paths", () => {
  // arrange
  const assistant = { role: "assistant", usage: { ...emptyUsage(), input: 2, totalTokens: 2 } };
  const tool = { role: "toolResult", toolCallId: "nested-1", usage: { ...emptyUsage(), output: 3, totalTokens: 3 } };
  const completed = new Set<string>();
  // act
  const assistantUsage = finalizedMessageUsage(assistant, completed);
  const nestedUsage = finalizedMessageUsage(tool, completed);
  completed.add(tool.toolCallId);
  const duplicateUsage = finalizedMessageUsage(tool, completed);
  const ignoredUsage = finalizedMessageUsage({ role: "user", usage: assistant.usage }, completed);
  // assert
  assert.equal(sumUsage([assistantUsage, nestedUsage, duplicateUsage, ignoredUsage]).totalTokens, 5);
  assert.equal(duplicateUsage, undefined);
  assert.equal(ignoredUsage, undefined);
});

test("a top-level outcome records each child model's usage and keeps nested tool usage on the tool result", () => {
  // arrange
  const results = [exploreResult(), { agent: "review", exitCode: 1, messages: [{ role: "user" as const }] }];
  const expectedRecords = [
    { kind: "subagent", provider: "pi-claude", model: "claude-haiku-5-5", usage: tokens(3), note: "explore" },
    { kind: "subagent", provider: "openrouter", model: "glm-5.3", usage: tokens(4), note: "explore" },
  ];
  const expectedToolResultUsage = tokens(10);

  // act
  const outcome = subagentOutcome(results, "session-entries");

  // assert
  assert.equal(outcome.isError, true);
  assert.deepEqual(outcome.usageRecords, expectedRecords);
  assert.deepEqual(outcome.usage, expectedToolResultUsage);
});

test("a nested child's outcome reports all of its children's usage on the tool result", () => {
  // arrange
  const expectedUsage = tokens(17);

  // act
  const outcome = subagentOutcome([exploreResult()], "tool-result");

  // assert
  assert.equal(outcome.isError, false);
  assert.deepEqual(outcome.usageRecords, []);
  assert.deepEqual(outcome.usage, expectedUsage);
});

test("error and aborted stop reasons fail a finished result", () => {
  // act
  const errored = isFailedResult({ exitCode: 0, stopReason: "error" });
  const aborted = isFailedResult({ exitCode: 0, stopReason: "aborted" });
  const stopped = isFailedResult({ exitCode: 0, stopReason: "stop" });

  // assert
  assert.equal(errored, true);
  assert.equal(aborted, true);
  assert.equal(stopped, false);
});

test("a running result is neither failed nor finished, while an aborted one stays failed", () => {
  // arrange
  const running = { exitCode: RUNNING_EXIT_CODE };
  const aborted = { exitCode: 0, stopReason: "aborted" };

  // act
  const runningFailed = isFailedResult(running);
  const runningState = isRunningResult(running);
  const abortedFailed = isFailedResult(aborted);

  // assert
  assert.equal(runningFailed, false);
  assert.equal(runningState, true);
  assert.equal(abortedFailed, true);
});

test("a failure with a single evidence source shows it unlabelled", () => {
  // act
  const evidence = failureEvidence({ stderr: " policy rejected ", assistantOutput: "" });

  // assert
  assert.equal(evidence, "policy rejected");
});

test("a failure with several distinct evidence sources labels each of them", () => {
  // act
  const evidence = failureEvidence({
    errorMessage: "boom",
    stderr: "trace",
    assistantOutput: "I could not finish",
  });

  // assert
  assert.equal(evidence, "Error: boom\n\nstderr: trace\n\nAssistant output: I could not finish");
});

test("duplicate evidence appears once and loses its label when it is the only source", () => {
  // act
  const duplicated = failureEvidence({ errorMessage: "boom", stderr: " boom\n", assistantOutput: "other" });
  const only = failureEvidence({ errorMessage: "boom", stderr: " boom\n", assistantOutput: "" });

  // assert
  assert.equal(duplicated, "Error: boom\n\nAssistant output: other");
  assert.equal(only, "boom");
});

test("a failure without any evidence reports no output", () => {
  // act
  const evidence = failureEvidence({ stderr: "  ", assistantOutput: "" });

  // assert
  assert.equal(evidence, "(no output)");
});

test("task output within the cap is unchanged and longer output is cut with a note", () => {
  // act
  const short = truncateTaskOutput("abc", 10);
  const long = truncateTaskOutput("x".repeat(20), 10);

  // assert
  assert.equal(short, "abc");
  assert.ok(long.startsWith("x".repeat(10)));
  assert.ok(long.endsWith("[Output truncated: 10 bytes omitted. Full output preserved in tool details.]"));
});

// Two answers from one model, a nested tool call, and an answer whose provider reports the model it routed to.
function exploreResult(): SubagentOutcome {
  return {
    agent: "explore",
    exitCode: 0,
    stopReason: "stop",
    messages: [
      { role: "assistant" as const, provider: "pi-claude", model: "claude-haiku-5-5", usage: tokens(1) },
      { role: "toolResult" as const, usage: tokens(10) },
      { role: "assistant" as const, provider: "pi-claude", model: "claude-haiku-5-5", usage: tokens(2) },
      { role: "assistant" as const, provider: "openrouter", model: "auto", responseModel: "glm-5.3", usage: tokens(4) },
    ],
  };
}

function tokens(input: number): Usage {
  return { ...emptyUsage(), input, totalTokens: input };
}
