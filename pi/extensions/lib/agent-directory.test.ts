import assert from "node:assert/strict";
import test from "node:test";
import { configuredAgentDirectory } from "./agent-directory.ts";

test("an empty PI_CODING_AGENT_DIR falls back to the default directory", () => {
  // arrange
  const environment = { PI_CODING_AGENT_DIR: "" };
  const expected = "/home/user/.pi/agent";

  // act
  const directory = configuredAgentDirectory(environment, "/home/user");

  // assert
  assert.equal(directory, expected);
});

test("a PI_CODING_AGENT_DIR starting with ~/ resolves against the home directory", () => {
  // arrange
  const environment = { PI_CODING_AGENT_DIR: "~/profiles/work" };
  const expected = "/home/user/profiles/work";

  // act
  const directory = configuredAgentDirectory(environment, "/home/user");

  // assert
  assert.equal(directory, expected);
});
