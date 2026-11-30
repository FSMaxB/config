import { homedir } from "node:os";
import { join } from "node:path";

/**
 * pi's agent config directory, for modules that must run without pi's packages (plain-node tests and scripts).
 * Modules that can import pi use its getAgentDir() instead. Both read PI_CODING_AGENT_DIR, which `--agent-dir` sets.
 */
export function configuredAgentDirectory(environment: NodeJS.ProcessEnv = process.env, home: string = homedir()): string {
  const configured = environment.PI_CODING_AGENT_DIR;
  // pi treats an empty value as unset.
  if (configured === undefined || configured === "") return join(home, ".pi", "agent");
  if (configured === "~") return home;
  if (configured.startsWith("~/")) return join(home, configured.slice("~/".length));
  return configured;
}
