import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { readAgentCommentIds, recordAgentComment } from "./tuicr-agent-comments.ts";

test("readAgentCommentIds returns every recorded id", async () => {
  // arrange
  const directory = await mkdtemp(join(tmpdir(), "tuicr-agent-comments-"));
  const expected = new Set(["79c9b3e1", "a1b2c3d4"]);

  try {
    // act
    await recordAgentComment(directory, "79c9b3e1");
    await recordAgentComment(directory, "a1b2c3d4");
    const ids = await readAgentCommentIds(directory);

    // assert
    assert.deepEqual(ids, expected);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("readAgentCommentIds returns an empty set when nothing was recorded", async () => {
  // arrange
  const directory = await mkdtemp(join(tmpdir(), "tuicr-agent-comments-"));

  try {
    // act
    const ids = await readAgentCommentIds(directory);

    // assert
    assert.equal(ids.size, 0);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
