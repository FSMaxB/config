import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

// Statuses are sorted by key, so this one sits between the mode labels and the token rate.
const STATUS_KEY = "session-id";

export default function (pi: ExtensionAPI): void {
  pi.on("session_start", async (_event, context) => {
    if (!context.hasUI) return;
    context.ui.setStatus(STATUS_KEY, context.ui.theme.fg("dim", context.sessionManager.getSessionId()));
  });
}
