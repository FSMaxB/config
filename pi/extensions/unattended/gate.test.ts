import assert from "node:assert/strict";
import { test } from "node:test";
import { unattendedBlockReason } from "./gate.ts";

test("only calls that wait for the user are blocked", () => {
  // arrange
  const calls = [
    { toolName: "question", input: { question: "Which?" } },
    { toolName: "tuicr_wait", input: {} },
    { toolName: "web_search", input: { query: "x", workflow: "summary-review" } },
    { toolName: "web_search", input: { query: "x", workflow: "auto-summary" } },
    { toolName: "web_search", input: { query: "x" } },
    { toolName: "bash", input: { command: "ls" } },
  ];
  const expected = [true, true, true, false, false, false];

  // act
  const blocked = calls.map(({ toolName, input }) => unattendedBlockReason(toolName, input) !== undefined);

  // assert
  assert.deepEqual(blocked, expected);
});
