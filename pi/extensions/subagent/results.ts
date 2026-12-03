import type { Usage } from "@earendil-works/pi-ai";
import type { UsageRecord } from "@earendil-works/pi-coding-agent";

// The `kind` of the usage entries a top-level session writes for its subagents.
const SUBAGENT_USAGE_KIND = "subagent";

export function subagentOutcome(results: readonly SubagentOutcome[], destination: UsageDestination): SubagentAccounting {
  const isError = results.some(isFailedResult);
  const nestedUsage = sumUsage(results.flatMap((result) => result.messages.map((message) => toolResultUsage(message))));
  const modelRecords = results.flatMap((result) => modelUsageRecords(result));
  if (destination === "tool-result") {
    return { isError, usage: sumUsage([nestedUsage, ...modelRecords.map((record) => record.usage)]), usageRecords: [] };
  }
  return { isError, usage: nestedUsage, usageRecords: modelRecords };
}

function toolResultUsage(message: UsageMessage): Usage | undefined {
  return message.role === "toolResult" ? message.usage : undefined;
}

// One record per model the child answered with, named like /session names the session's own messages.
function modelUsageRecords(result: SubagentOutcome): UsageRecord[] {
  const records = new Map<string, UsageRecord>();
  for (const message of result.messages) {
    if (message.role !== "assistant") continue;
    const model = message.responseModel ?? message.model;
    const key = `${message.provider}/${model}`;
    records.set(key, {
      kind: SUBAGENT_USAGE_KIND,
      provider: message.provider,
      model,
      usage: sumUsage([records.get(key)?.usage, message.usage]),
      note: result.agent,
    });
  }
  return [...records.values()];
}

// The exit code of a task whose child process has not exited yet.
export const RUNNING_EXIT_CODE = -1;

export function isFailedResult(result: { exitCode: number; stopReason?: string }): boolean {
  if (isRunningResult(result)) return false;
  return result.exitCode !== 0 || result.stopReason === "error" || result.stopReason === "aborted";
}

export function isRunningResult(result: { exitCode: number }): boolean {
  return result.exitCode === RUNNING_EXIT_CODE;
}

// A failure can leave its cause in any of these, so every distinct one is shown. A single source
// needs no label, which keeps policy rejections (stored in stderr) readable.
export function failureEvidence({ errorMessage, stderr, assistantOutput }: FailureSources): string {
  const sources = [
    ["Error", errorMessage],
    ["stderr", stderr],
    ["Assistant output", assistantOutput],
  ] as const;
  const distinct = new Map<string, string>();
  for (const [label, value] of sources) {
    const text = value?.trim();
    if (text && ![...distinct.values()].includes(text)) distinct.set(label, text);
  }
  if (distinct.size === 0) return "(no output)";
  if (distinct.size === 1) return [...distinct.values()][0];
  return [...distinct].map(([label, text]) => `${label}: ${text}`).join("\n\n");
}

export interface FailureSources {
  errorMessage?: string;
  stderr: string;
  assistantOutput: string;
}

export function truncateTaskOutput(output: string, capBytes: number): string {
  const byteLength = Buffer.byteLength(output, "utf8");
  if (byteLength <= capBytes) return output;

  let truncated = output.slice(0, capBytes);
  while (Buffer.byteLength(truncated, "utf8") > capBytes) {
    truncated = truncated.slice(0, -1);
  }
  // The byte-trimming loop above can stop right after a lone high surrogate.
  if (/[\uD800-\uDBFF]$/.test(truncated)) truncated = truncated.slice(0, -1);
  return `${truncated}\n\n[Output truncated: ${byteLength - Buffer.byteLength(truncated, "utf8")} bytes omitted. Full output preserved in tool details.]`;
}

export function finalizedMessageUsage(
  message: { role: string; usage?: Usage; toolCallId?: string },
  completedToolCalls: ReadonlySet<string>,
): Usage | undefined {
  if (message.role === "assistant") return message.usage;
  if (message.role !== "toolResult" || !message.toolCallId || completedToolCalls.has(message.toolCallId)) return undefined;
  return message.usage;
}

export function sumUsage(usages: Iterable<Usage | undefined>): Usage {
  const total = emptyUsage();
  for (const usage of usages) {
    if (!usage) continue;
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "totalTokens"] as const) {
      total[field] += usage[field];
    }
    for (const field of ["input", "output", "cacheRead", "cacheWrite", "total"] as const) {
      total.cost[field] += usage.cost[field];
    }
    for (const field of ["reasoning", "cacheWrite1h"] as const) {
      if (usage[field] !== undefined) total[field] = (total[field] ?? 0) + usage[field];
    }
  }
  return total;
}

export function emptyUsage(): Usage {
  return { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
}

export interface SubagentOutcome {
  agent: string;
  exitCode: number;
  stopReason?: string;
  messages: readonly UsageMessage[];
}

// The fields of a child's messages that carry usage; pi-ai's `Message` is assignable to it.
export type UsageMessage =
  | { role: "assistant"; provider: string; model: string; responseModel?: string; usage: Usage }
  | { role: "toolResult"; usage?: Usage }
  | { role: "user" | "system" };

// Where a finished dispatch reports its children's usage. A top-level session writes usage
// entries, so /session attributes the usage to each child's model. A nested child's parent reads
// only its tool results, so a nested child reports everything there.
export type UsageDestination = "session-entries" | "tool-result";

export interface SubagentAccounting {
  isError: boolean;
  // For the tool result's `usage`.
  usage: Usage;
  // For `pi.appendUsage()`.
  usageRecords: UsageRecord[];
}
