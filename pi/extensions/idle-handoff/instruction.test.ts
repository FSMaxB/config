import assert from "node:assert/strict";
import test from "node:test";
import { continuationInstruction } from "./instruction.ts";

test("the transcript path is named only when the session has a file", () => {
  // arrange
  const sessionFile = "/sessions/abc.jsonl";

  // act
  const withFile = continuationInstruction(sessionFile);
  const withoutFile = continuationInstruction(undefined);

  // assert
  assert.ok(withFile.includes("`/sessions/abc.jsonl`"));
  assert.ok(!withoutFile.includes("transcript of this session"));
  assert.ok(withFile.startsWith(withoutFile));
});
