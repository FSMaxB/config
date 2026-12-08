import assert from "node:assert/strict";
import test from "node:test";
import { withoutPythonBytecode } from "./python-bytecode.ts";

test("bytecode writing is switched off and other variables stay", () => {
  // arrange
  const environment = { PATH: "/usr/bin" };
  const expected = { PATH: "/usr/bin", PYTHONDONTWRITEBYTECODE: "1" };

  // act
  const result = withoutPythonBytecode(environment);

  // assert
  assert.deepEqual(result, expected);
});

test("a value the caller exports wins", () => {
  // arrange
  const environment = { PYTHONDONTWRITEBYTECODE: "" };

  // act
  const result = withoutPythonBytecode(environment);

  // assert
  assert.equal(result.PYTHONDONTWRITEBYTECODE, "");
});
