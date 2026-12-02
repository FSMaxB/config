import type { RestrictedMode } from "../lib/agent-mode.ts";
import { CHILD_POLICY_ENV } from "../lib/path-permission-snapshot.ts";
import { TEMPORARY_DIRECTORY_ENV } from "../lib/session-temporary-directory.ts";
import {
  ALLOWED_TOOLS_ENV,
  NESTED_DISPATCH_ENV,
  RESTRICTING_MODE_ENV,
  SUBAGENT_CHILD_ENV,
  grantsNestedDispatch,
} from "./nesting.ts";
import type { DispatchLevel, SubagentAccess } from "./nesting.ts";

export function childEnvironment(parent: NodeJS.ProcessEnv, input: ChildEnvironmentInput): NodeJS.ProcessEnv {
  const { level, access, restriction } = input;
  // An undefined value leaves the variable out of the child's environment.
  const environment: NodeJS.ProcessEnv = {
    ...parent,
    [SUBAGENT_CHILD_ENV]: "1",
    [ALLOWED_TOOLS_ENV]: undefined,
    [RESTRICTING_MODE_ENV]: undefined,
    [NESTED_DISPATCH_ENV]: undefined,
    [CHILD_POLICY_ENV]: input.pathPolicy,
    [TEMPORARY_DIRECTORY_ENV]: input.temporaryDirectory,
  };
  if (grantsNestedDispatch(level, access, restriction === undefined ? "unrestricted" : "restricted")) {
    environment[NESTED_DISPATCH_ENV] = "1";
  }
  if (restriction) {
    environment[ALLOWED_TOOLS_ENV] = [...restriction.allowedTools].sort().join(",");
    environment[RESTRICTING_MODE_ENV] = restriction.mode;
  }
  return environment;
}

// A nested child forwards the policy it inherited unchanged: re-capturing it would lose the
// parent's session grants and defaults, which the path engine keeps outside its own session rules.
export function forwardedPathPolicy(level: DispatchLevel, environment: NodeJS.ProcessEnv = process.env): string | undefined {
  return level === "nested" ? environment[CHILD_POLICY_ENV] : undefined;
}

export interface ChildEnvironmentInput {
  level: DispatchLevel;
  access: SubagentAccess;
  restriction: { mode: RestrictedMode; allowedTools: ReadonlySet<string> } | undefined;
  // Already serialized for the child's environment.
  pathPolicy: string;
  temporaryDirectory: string;
}
