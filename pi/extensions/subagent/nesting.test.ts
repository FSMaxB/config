import assert from "node:assert/strict";
import test from "node:test";
import { dispatchableAgents, dispatchLevel, grantsNestedDispatch, parseSubagentAccess } from "./nesting.ts";
import type { SubagentAccess } from "./nesting.ts";

test("dispatchLevel is session outside a subagent child", () => {
  // arrange
  const environment = {};

  // act
  const level = dispatchLevel(environment);

  // assert
  assert.equal(level, "session");
});

test("dispatchLevel is nested for a child that carries the nesting marker", () => {
  // arrange
  const environment = { PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_NESTED_DISPATCH: "1" };

  // act
  const level = dispatchLevel(environment);

  // assert
  assert.equal(level, "nested");
});

test("dispatchLevel is leaf for a child without the nesting marker", () => {
  // arrange
  const environment = { PI_SUBAGENT_CHILD: "1" };

  // act
  const level = dispatchLevel(environment);

  // assert
  assert.equal(level, "leaf");
});

test("dispatchLevel is leaf for a restricted child even with the nesting marker", () => {
  // arrange
  const environment = { PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_NESTED_DISPATCH: "1", PI_SUBAGENT_ALLOWED_TOOLS: "read" };

  // act
  const level = dispatchLevel(environment);

  // assert
  assert.equal(level, "leaf");
});

test("grantsNestedDispatch is true for a one-level agent dispatched from an unrestricted session", () => {
  // arrange
  const access: SubagentAccess = "one-level";

  // act
  const granted = grantsNestedDispatch("session", access, "unrestricted");

  // assert
  assert.equal(granted, true);
});

test("grantsNestedDispatch is false from a restricted session", () => {
  // arrange
  const access: SubagentAccess = "one-level";

  // act
  const granted = grantsNestedDispatch("session", access, "restricted");

  // assert
  assert.equal(granted, false);
});

test("grantsNestedDispatch is false for a dispatcher that is itself nested", () => {
  // arrange
  const access: SubagentAccess = "one-level";

  // act
  const granted = grantsNestedDispatch("nested", access, "unrestricted");

  // assert
  assert.equal(granted, false);
});

test("grantsNestedDispatch is false for an agent without nesting access", () => {
  // arrange
  const access: SubagentAccess = "none";

  // act
  const granted = grantsNestedDispatch("session", access, "unrestricted");

  // assert
  assert.equal(granted, false);
});

test("dispatchableAgents drops nesting-capable agents for a nested dispatcher and keeps them for a session", () => {
  // arrange
  const agents = [
    { name: "explore", subagents: "none" as const },
    { name: "review", subagents: "one-level" as const },
  ];
  const expectedNested = ["explore"];
  const expectedSession = ["explore", "review"];

  // act
  const nested = dispatchableAgents("nested", agents).map((agent) => agent.name);
  const session = dispatchableAgents("session", agents).map((agent) => agent.name);

  // assert
  assert.deepEqual(nested, expectedNested);
  assert.deepEqual(session, expectedSession);
});

test("parseSubagentAccess treats a non-string value as none", () => {
  // arrange
  const value = ["one-level"];

  // act
  const access = parseSubagentAccess(value);

  // assert
  assert.equal(access, "none");
});
