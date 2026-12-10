import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { detectVcs } from "./lib/repo.ts";

export default function (pi: ExtensionAPI): void {
  // Re-detected on every agent start rather than once at load, so a repository
  // initialized mid-session is still announced correctly.
  pi.on("before_agent_start", async (event) => {
    const vcs = detectVcs();
    const line =
      vcs.kind === "none"
        ? `There is no jj or git repository at or above ${vcs.root}.`
        : `The current directory is inside a ${vcs.kind}${vcs.kind === "jj" && vcs.colocated ? " (colocated jj/git)" : ""} repository rooted at ${vcs.root}.`;
    // A section instead of a returned `systemPrompt`: an override freezes the rendered prompt, so sections that
    // pi adds after this handler (`codemode`, `mcp_servers`) would never reach the request.
    event.systemPromptOptions.sections.version_control = line;
  });
}
