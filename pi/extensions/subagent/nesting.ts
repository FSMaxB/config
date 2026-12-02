// A subagent normally gets no subagent tool. A child running an agent with `subagents: one-level`
// does, when it was dispatched from an unrestricted session; it never passes the marker on, so
// its own children cannot dispatch.
export const SUBAGENT_CHILD_ENV = "PI_SUBAGENT_CHILD";
export const NESTED_DISPATCH_ENV = "PI_SUBAGENT_NESTED_DISPATCH";
// Set by the parent only in plan and explore mode; a restricted child must never dispatch.
export const ALLOWED_TOOLS_ENV = "PI_SUBAGENT_ALLOWED_TOOLS";
export const RESTRICTING_MODE_ENV = "PI_SUBAGENT_RESTRICTING_MODE";

// Lenient like the other frontmatter parsers: a bad value must not take down the agent file.
export function parseSubagentAccess(value: unknown): SubagentAccess {
  return value === "one-level" ? "one-level" : "none";
}

export function dispatchLevel(environment: NodeJS.ProcessEnv = process.env): DispatchLevel {
  if (!environment[SUBAGENT_CHILD_ENV]) return "session";
  if (environment[NESTED_DISPATCH_ENV] !== "1" || environment[ALLOWED_TOOLS_ENV] !== undefined) return "leaf";
  return "nested";
}

export function grantsNestedDispatch(level: DispatchLevel, access: SubagentAccess, restriction: RestrictionState): boolean {
  return level === "session" && access === "one-level" && restriction === "unrestricted";
}

export function dispatchableAgents<T extends { subagents: SubagentAccess }>(level: DispatchLevel, agents: readonly T[]): T[] {
  return level === "nested" ? agents.filter((agent) => agent.subagents === "none") : [...agents];
}

export type SubagentAccess = "none" | "one-level";
export type DispatchLevel = "session" | "nested" | "leaf";
export type RestrictionState = "restricted" | "unrestricted";
