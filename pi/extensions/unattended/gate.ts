import { SUBMIT_PLAN } from "../lib/plan-tools.ts";
import { isRecord } from "../lib/untyped.ts";

// Tools that wait for the user to answer, review or approve. Nobody would ever answer while
// unattended mode is on, so their calls are blocked with a reason the model can act on.
export function unattendedBlockReason(toolName: string, input: unknown): string | undefined {
  // Only the curator workflow waits; the other web_search workflows run on their own.
  if (toolName === "web_search") return isRecord(input) && input.workflow === "summary-review" ? CURATOR_REASON : undefined;
  return WAITING_TOOLS.get(toolName);
}

const REVIEW_REASON = "Unattended mode is on, so nobody can review. Skip the review and list it as still open in your final summary.";
const CURATOR_REASON = "Unattended mode is on, so nobody can curate search results. Call web_search again with workflow none or auto-summary.";
const WAITING_TOOLS: ReadonlyMap<string, string> = new Map([
  ["question", "Unattended mode is on, so nobody can answer. Make the most reasonable choice yourself, continue, and list the question with your choice in your final summary."],
  [SUBMIT_PLAN, "Unattended mode is on, so nobody can approve the plan. Leave the plan file as it is, stay in plan mode, stop, and say in your final summary that the plan waits for review and approval."],
  ["crit_review", REVIEW_REASON],
  ["tuicr_open", REVIEW_REASON],
  ["tuicr_wait", REVIEW_REASON],
]);
