import assert from "node:assert/strict";
import test from "node:test";
import { childEnvironment, forwardedPathPolicy } from "./child-environment.ts";
import type { ChildEnvironmentInput } from "./child-environment.ts";

test("childEnvironment sets the nesting marker for a one-level agent dispatched from an unrestricted session", () => {
  // arrange
  const input = dispatch({ level: "session", access: "one-level", restriction: undefined });

  // act
  const environment = childEnvironment({}, input);

  // assert
  assert.equal(environment.PI_SUBAGENT_CHILD, "1");
  assert.equal(environment.PI_SUBAGENT_NESTED_DISPATCH, "1");
});

test("childEnvironment sets no marker for an agent without nesting access", () => {
  // arrange
  const input = dispatch({ level: "session", access: "none", restriction: undefined });

  // act
  const environment = childEnvironment({}, input);

  // assert
  assert.equal(environment.PI_SUBAGENT_NESTED_DISPATCH, undefined);
});

test("childEnvironment sets no marker from a restricted session and passes the restriction on", () => {
  // arrange
  const input = dispatch({
    level: "session",
    access: "one-level",
    restriction: { mode: "exploring", allowedTools: new Set(["read", "grep"]) },
  });

  // act
  const environment = childEnvironment({}, input);

  // assert
  assert.equal(environment.PI_SUBAGENT_NESTED_DISPATCH, undefined);
  assert.equal(environment.PI_SUBAGENT_ALLOWED_TOOLS, "grep,read");
  assert.equal(environment.PI_SUBAGENT_RESTRICTING_MODE, "exploring");
});

test("childEnvironment never passes the marker on from a nested dispatcher", () => {
  // arrange
  const parent = { PI_SUBAGENT_CHILD: "1", PI_SUBAGENT_NESTED_DISPATCH: "1" };
  const input = dispatch({ level: "nested", access: "none", restriction: undefined });

  // act
  const environment = childEnvironment(parent, input);

  // assert
  assert.equal(environment.PI_SUBAGENT_NESTED_DISPATCH, undefined);
});

test("childEnvironment replaces the inherited restriction, path policy and scratch directory", () => {
  // arrange
  const parent = {
    PI_SUBAGENT_ALLOWED_TOOLS: "read",
    PI_SUBAGENT_RESTRICTING_MODE: "planning",
    PI_SUBAGENT_PATH_POLICY: "old-policy",
    PI_SESSION_TEMP_DIR: "/old",
  };
  const input = dispatch({ level: "session", access: "none", restriction: undefined });

  // act
  const environment = childEnvironment(parent, input);

  // assert
  assert.equal(environment.PI_SUBAGENT_ALLOWED_TOOLS, undefined);
  assert.equal(environment.PI_SUBAGENT_RESTRICTING_MODE, undefined);
  assert.equal(environment.PI_SUBAGENT_PATH_POLICY, "new-policy");
  assert.equal(environment.PI_SESSION_TEMP_DIR, "/scratch");
});

test("forwardedPathPolicy returns the inherited policy for a nested dispatcher only", () => {
  // arrange
  const environment = { PI_SUBAGENT_PATH_POLICY: "inherited-policy" };

  // act
  const nested = forwardedPathPolicy("nested", environment);
  const session = forwardedPathPolicy("session", environment);

  // assert
  assert.equal(nested, "inherited-policy");
  assert.equal(session, undefined);
});

function dispatch(overrides: Pick<ChildEnvironmentInput, "level" | "access" | "restriction">): ChildEnvironmentInput {
  return { pathPolicy: "new-policy", temporaryDirectory: "/scratch", ...overrides };
}
