import type { ExtensionAPI, ExtensionContext } from "@earendil-works/pi-coding-agent";
import { onFooterStatusClick } from "../lib/footer-status-click.ts";
import { sessionIsEmpty } from "../lib/session-empty.ts";
import { latestCustomEntry } from "../lib/session-entries.ts";
import { currentAttendance, setAttendance } from "../lib/unattended-state.ts";
import type { Attendance } from "../lib/unattended-state.ts";
import { isRecord } from "../lib/untyped.ts";
import { unattendedBlockReason } from "./gate.ts";
import { noticeMessage, requiredNotice } from "./notices.ts";

const ENTRY_TYPE = "unattended-mode";
const STATUS_KEY = "unattended";
const FLAG = "unattended";

// Unattended mode: nothing waits for the user. Permission prompts deny themselves in askPermission
// (lib/permission-prompt.ts), tools that wait for the user are blocked here, and hidden notices
// tell the model the rules.
export default function (pi: ExtensionAPI): void {
  onFooterStatusClick(pi.events, STATUS_KEY, async (context) => {
    switchTo(toggled(currentAttendance()), context);
  });

  pi.registerFlag(FLAG, {
    description: "Start in unattended mode: no questions or permission prompts, everything that would ask is denied automatically",
    type: "boolean",
    default: false,
  });

  pi.registerCommand("unattended", {
    description: "Toggle unattended mode (no questions or permission prompts): /unattended [on|off]",
    handler: async (commandArguments, context) => {
      const next = requestedAttendance(commandArguments.trim().toLowerCase(), currentAttendance());
      if (next === undefined) {
        context.ui.notify("Usage: /unattended [on|off]", "warning");
        return;
      }
      switchTo(next, context);
    },
  });

  pi.on("session_start", async (_event, context) => {
    const recorded = recordedAttendance(context);
    // The flag outranks the branch's recorded state, like --plan and --explore.
    if (pi.getFlag(FLAG) === true && recorded !== "unattended") {
      switchTo("unattended", context);
      return;
    }
    apply(recorded, context);
  });
  pi.on("session_tree", async (_event, context) => {
    apply(recordedAttendance(context), context);
  });
  pi.on("session_compact", async (_event, context) => {
    syncNotice(context);
  });
  // Returning the message would put it after the user prompt; pi flushes messages sent here
  // before it appends the prompt.
  pi.on("before_agent_start", async (_event, context) => {
    sendRequiredNotice(context);
  });

  pi.on("tool_call", async (event) => {
    if (currentAttendance() === "attended") return undefined;
    const reason = unattendedBlockReason(event.toolName, event.input);
    return reason === undefined ? undefined : { block: true, reason };
  });

  function switchTo(next: Attendance, context: ExtensionContext): void {
    pi.appendEntry(ENTRY_TYPE, { attendance: next } satisfies UnattendedEntry);
    apply(next, context);
    context.ui.notify(next === "unattended" ? "Unattended mode on: questions and permission prompts are answered automatically" : "Unattended mode off", "info");
  }

  function apply(attendance: Attendance, context: ExtensionContext): void {
    setAttendance(attendance);
    updateStatus(attendance, context);
    syncNotice(context);
  }

  // An empty session gets its notice from before_agent_start with the first prompt, so switching
  // before the first prompt leaves no trace in the context.
  function syncNotice(context: ExtensionContext): void {
    if (sessionIsEmpty(context.sessionManager.getBranch())) return;
    sendRequiredNotice(context);
  }

  function sendRequiredNotice(context: ExtensionContext): void {
    const notice = requiredNotice(currentAttendance(), context.sessionManager.buildSessionProjection().messages);
    if (notice === undefined) return;
    pi.sendMessage(noticeMessage(notice), { triggerTurn: false });
  }
}

interface UnattendedEntry {
  attendance: Attendance;
}

function requestedAttendance(argument: string, current: Attendance): Attendance | undefined {
  switch (argument) {
    case "":
      return toggled(current);
    case "on":
      return "unattended";
    case "off":
      return "attended";
    default:
      return undefined;
  }
}

function toggled(attendance: Attendance): Attendance {
  return attendance === "unattended" ? "attended" : "unattended";
}

function recordedAttendance(context: ExtensionContext): Attendance {
  const data = latestCustomEntry(context.sessionManager.getBranch(), ENTRY_TYPE)?.data;
  if (isRecord(data) && (data.attendance === "attended" || data.attendance === "unattended")) return data.attendance;
  return "attended";
}

// A dim label while off keeps the toggle clickable in the footer.
function updateStatus(attendance: Attendance, context: ExtensionContext): void {
  if (!context.hasUI) return;
  const { theme } = context.ui;
  context.ui.setStatus(STATUS_KEY, attendance === "unattended" ? theme.fg("warning", "● unattended") : theme.fg("dim", "○ attended"));
}
