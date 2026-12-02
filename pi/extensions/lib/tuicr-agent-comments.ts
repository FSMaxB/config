import { appendFile, mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { errorCode } from "./errors.ts";

// tuicr has no notion of agent comments, and a subagent adding comments runs in another process.
// The session scratch directory is shared by a session and its subagents, so the ids live there.
const FILE_NAME = "tuicr-agent-comments";

export async function recordAgentComment(directory: string, id: string): Promise<void> {
  await mkdir(directory, { recursive: true });
  // Appends are atomic for lines this short, so concurrent subagents cannot overwrite each other.
  await appendFile(join(directory, FILE_NAME), `${id}\n`);
}

export async function readAgentCommentIds(directory: string): Promise<Set<string>> {
  let content: string;
  try {
    content = await readFile(join(directory, FILE_NAME), "utf8");
  } catch (error) {
    if (errorCode(error) === "ENOENT") return new Set();
    throw error;
  }
  return new Set(content.split("\n").filter(Boolean));
}
