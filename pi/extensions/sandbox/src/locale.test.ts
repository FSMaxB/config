import assert from "node:assert/strict";
import test from "node:test";
import type { BashSpawnContext } from "@earendil-works/pi-coding-agent";
import { withEnglishLocale } from "./locale.ts";

test("LC_ALL and LANGUAGE are forced to English", () => {
  // arrange
  const context = spawnContext({ LANG: "de_DE.UTF-8", LC_ALL: "de_DE.UTF-8", LANGUAGE: "de", PATH: "/usr/bin" });
  const expected = { LANG: "de_DE.UTF-8", LC_ALL: "en_US.UTF-8", LANGUAGE: "en", PATH: "/usr/bin" };

  // act
  const result = withEnglishLocale(context);

  // assert
  assert.deepEqual(result.env, expected);
});

test("command and working directory are unchanged", () => {
  // arrange
  const context = spawnContext({ LANG: "de_DE.UTF-8" });

  // act
  const result = withEnglishLocale(context);

  // assert
  assert.equal(result.command, context.command);
  assert.equal(result.cwd, context.cwd);
});

function spawnContext(environment: NodeJS.ProcessEnv): BashSpawnContext {
  return { command: "ls", cwd: "/repo", env: environment };
}
