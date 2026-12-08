import { resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { StringEnum } from "@earendil-works/pi-ai";
import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Type } from "typebox";
import { execChecked } from "./lib/exec.ts";
import { detectMultiplexer, openPane } from "./lib/panes.ts";
import { registerToolWithGuidelines } from "./lib/register-tool.ts";
import { findRepositoryRoot } from "./lib/repo.ts";
import { sessionTemporaryDirectory } from "./lib/session-temporary-directory.ts";
import { readAgentCommentIds, recordAgentComment } from "./lib/tuicr-agent-comments.ts";
import { MILLISECONDS_PER_SECOND, SECONDS_PER_MINUTE } from "./lib/units.ts";
import {
  SessionComments,
  activeSlugs,
  advanceQuiet,
  pickNewSession,
  parseComment,
  parseSessionEntries,
  quietElapsed,
} from "./lib/tuicr-session.ts";
import type {
  QuietState,
  SessionEntry,
  TuicrComment,
} from "./lib/tuicr-session.ts";

// Bounds tuicr's own commands, which answer in milliseconds.
const TIMEOUT = 60_000;
// tuicr has no change notification, so new sessions and comments are polled for.
const POLL_INTERVAL = 3_000;
// The pane needs a moment to start tuicr; a session that has not appeared by then never will.
const SESSION_APPEAR_TIMEOUT = 30_000;
// Long enough for the user to write the next comment before the wait returns the batch.
const DEFAULT_QUIET_SECONDS = 10;
// A review rarely takes longer; the agent can wait again.
const DEFAULT_WAIT_TIMEOUT_MINUTES = 30;
const DEFAULT_WAIT_TIMEOUT_SECONDS = DEFAULT_WAIT_TIMEOUT_MINUTES * SECONDS_PER_MINUTE;

// The session opened by tuicr_open (or attached by tuicr_wait), so the other
// tools do not need repo/slug repeated on every call.
let current: Session | undefined;

export default function (pi: ExtensionAPI): void {
  // Module state outlives a session: pi reuses the loaded module for every session in the process.
  pi.on("session_start", () => { current = undefined; });

  registerToolWithGuidelines(pi, {
    name: "tuicr_open",
    exposure: "model-only",
    namespace: TUICR_NAMESPACE,
    label: "Open tuicr",
    description:
      "Open tuicr, the terminal code review TUI, in a new pane of the surrounding multiplexer " +
      "(tmux or zellij) so the user can review a diff and leave inline comments. " +
      "Give range for a commit range or revset (git: main..HEAD; jj: OLDEST::NEWEST, e.g. zsuskuln::kxqpzmro), workingTree for " +
      "uncommitted changes, both to combine them, or neither to let the user pick commits. " +
      "Returns as soon as the review session is running; it does not wait for comments. " +
      "For a single commit pass just that commit as range (a bare change ID in jj, a commit hash in git); " +
      "a range of the same commit on both ends (X..X) is empty and X^..X is not valid jj. " +
      "For several jj commits use OLDEST::NEWEST, which includes both ends; never OLDEST..NEWEST, " +
      "because jj's A..B excludes A and the oldest commit silently drops out of the review. " +
      "In jj, name every revision by its change ID (from jj log), never @, @- or bookmarks such as main: " +
      "they move when you run jj new, jj commit, create fixup commits or fetch, so the review would show different changes. " +
      "The session name in the result shows commit hashes as <newest>..<oldest> (the same hash twice for one commit); " +
      "it is a label, not a range to pass back.",
    promptSnippet: "Open tuicr in a new pane for the user to review",
    promptGuidelines: [
      "After tuicr_open, call tuicr_wait to receive the user's comments; do not poll tuicr yourself through bash.",
      "Do not add your own review findings to a session the user is reviewing unless they ask. Replying to the user's comments with tuicr_comment is expected.",
      "In a jj repository, pass tuicr_open change IDs, never @, revsets relative to it or bookmarks: one change ID (e.g. kxqpzmro) for a single commit, or OLDEST::NEWEST (e.g. zsuskuln::kxqpzmro) for several, which includes both ends. Never use OLDEST..NEWEST: jj's A..B excludes A, so the oldest commit is missing from the review. Never write the same commit on both ends (X..X) or use X^..X.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      range: Type.Optional(
        Type.String({
          description:
            "Commit range or revset passed to tuicr -r, e.g. main..HEAD or, for jj, OLDEST::NEWEST such as zsuskuln::kxqpzmro (change IDs only, no @ or bookmarks; A..B would exclude A). A single commit is just that commit (jj: kxqpzmro, git: its hash), not X..X",
        }),
      ),
      workingTree: Type.Optional(
        Type.Boolean({ description: "Include uncommitted working-tree changes. Default: false" }),
      ),
      path: Type.Optional(Type.String({ description: "Limit the diff to this file or directory" })),
      repo: Type.Optional(
        Type.String({ description: "Repository directory. Default: the repository containing the current directory" }),
      ),
    }),

    async execute(_toolCallId, parameters, signal, onUpdate) {
      const { range, workingTree = false, path } = parameters;
      const repository = resolve(parameters.repo ?? findRepositoryRoot());
      const multiplexer = detectMultiplexer();
      if (!multiplexer) {
        throw new Error(
          "No supported multiplexer detected (tmux or zellij). " +
            `Ask the user to run tuicr in ${repository} themselves, then call tuicr_wait, which attaches to the active session.`,
        );
      }

      const activeBefore = activeSlugs(await listSessions(pi, repository, signal));
      const tuicrArguments = [
        "--no-update-check",
        ...(range ? ["-r", range] : []),
        ...(workingTree ? ["-w"] : []),
        ...(path ? ["-p", path] : []),
      ];
      await openPane(pi, multiplexer, repository, ["tuicr", ...tuicrArguments], signal);
      onUpdate?.({
        content: [{ type: "text", text: `tuicr started in a ${multiplexer} pane, waiting for its session…` }],
        details: {},
      });

      const entry = await waitForSession(pi, repository, activeBefore, signal);
      if (!entry) {
        // Without -r/-w tuicr shows a commit selector and has no session until the
        // user picks; tuicr_wait keeps looking for it.
        current = { repo: repository, slug: "", seen: new Set() };
        return text(
          `tuicr is running in a ${multiplexer} pane for ${repository}, but has no active review session yet ` +
            "(the user may still be choosing commits). Call tuicr_wait; it attaches once a session appears.",
        );
      }
      const existing = await readComments(pi, repository, entry.slug, signal);
      current = { repo: repository, slug: entry.slug, seen: new Set(existing.map((comment) => comment.id)) };
      const carried =
        existing.length > 0
          ? ` The session already holds ${existing.length} comment(s) from an earlier review; pass all: true to tuicr_wait to see them.`
          : "";
      return text(
        `tuicr is running in a ${multiplexer} pane reviewing ${describeTarget(range, workingTree ? "included" : "excluded", path)} in ${repository}.\n` +
          `Session: ${entry.slug}.${carried}\nCall tuicr_wait to receive the user's comments.`,
      );
    },
  });

  registerToolWithGuidelines(pi, {
    name: "tuicr_wait",
    exposure: "model-only",
    namespace: TUICR_NAMESPACE,
    label: "Wait for tuicr comments",
    description:
      "Wait for the user to write comments in the open tuicr review and return the new ones. " +
      "Returns once new comments exist and none were added for quietSeconds, or when the user closes tuicr, " +
      "or after timeoutSeconds with nothing new. With all set it returns every comment in the session immediately " +
      "instead of waiting. Attaches to the active tuicr session for the repository when tuicr_open was not called.",
    promptSnippet: "Wait for the user's tuicr comments",
    promptGuidelines: [
      "Treat the returned comments as review feedback: fix issues first, consider suggestions or say why not, answer notes, praise needs no action.",
      "Reply to every comment you addressed with tuicr_comment, on the same file and line, saying what changed or why not. A reply in chat alone does not count.",
      "If tuicr_wait reports that tuicr is still open after you addressed the comments, call it again; only stop when tuicr has exited or the user says the review is done.",
      "Comments written by agents, including review subagents, are not returned on their own: a user comment at the same place shows them as context (↳), and the count of new agent comments is reported. Treat that context as what the user is responding to.",
    ],
    executionMode: "sequential",
    parameters: Type.Object({
      quietSeconds: Type.Optional(
        Type.Number({ description: `Seconds without new comments before returning. Default: ${DEFAULT_QUIET_SECONDS}` }),
      ),
      timeoutSeconds: Type.Optional(
        Type.Number({ description: `Give up waiting after this long. Default: ${DEFAULT_WAIT_TIMEOUT_SECONDS}` }),
      ),
      all: Type.Optional(
        Type.Boolean({ description: "Return all comments in the session now, including ones already reported. Default: false" }),
      ),
      session: Type.Optional(Type.String({ description: "Session slug from tuicr, when not the one tuicr_open started" })),
      repo: Type.Optional(Type.String({ description: "Repository directory, when not the one tuicr_open used" })),
    }),

    async execute(_toolCallId, parameters, signal, onUpdate, context) {
      const deadline = Date.now() + (parameters.timeoutSeconds ?? DEFAULT_WAIT_TIMEOUT_SECONDS) * MILLISECONDS_PER_SECOND;
      const scratchDirectory = sessionTemporaryDirectory(context.sessionManager.getSessionId());
      let step = await waitStep(pi, parameters, scratchDirectory, deadline, signal, undefined);
      while (step.kind === "waiting") {
        onUpdate?.({ content: [{ type: "text", text: step.progress }], details: {} });
        await sleep(POLL_INTERVAL, undefined, { signal });
        step = await waitStep(pi, parameters, scratchDirectory, deadline, signal, step.quiet);
      }
      return step.result;
    },
  });

  registerToolWithGuidelines(pi, {
    name: "tuicr_comment",
    namespace: TUICR_NAMESPACE,
    label: "Add tuicr comment",
    description:
      "Add comments to the current tuicr review session as the agent. Each entry has body (required); " +
      "path (file relative to the repository; omit for a review-level comment); line and optional endLine " +
      "for a line or range comment; side ('new' for added or unchanged lines, 'old' for removed lines; default new); " +
      "type (issue, suggestion, note or praise; default untyped). Comments are attributed to author so the user " +
      "can tell them from their own. Every comment added this way is recorded as an agent comment, " +
      "so tuicr_wait does not report it as the user's.",
    promptSnippet: "Add agent comments to the current tuicr review",
    promptGuidelines: [
      "Do not add review findings of your own unless the user asked you to review a patch. Always use this tool to reply to the user's comments after addressing them.",
    ],
    parameters: Type.Object({
      comments: Type.Array(
        Type.Object({
          body: Type.String({ description: "Comment text" }),
          path: Type.Optional(Type.String({ description: "File path relative to the repository" })),
          line: Type.Optional(Type.Number({ description: "Line number in the file" })),
          endLine: Type.Optional(Type.Number({ description: "Last line of a range comment" })),
          side: Type.Optional(StringEnum(["old", "new"] as const)),
          type: Type.Optional(Type.String({ description: "issue, suggestion, note or praise" })),
        }),
        { description: "The comments to add" },
      ),
      author: Type.Optional(Type.String({ description: "Attribution. Default: pi (<model id>)" })),
      session: Type.Optional(Type.String({ description: "Session slug, when not the one tuicr_open started" })),
      repo: Type.Optional(Type.String({ description: "Repository directory, when not the one tuicr_open used" })),
    }),

    async execute(_toolCallId, parameters, signal, _onUpdate, context) {
      const { comments } = parameters;
      const author = parameters.author ?? defaultAuthor(context.model);
      const scratchDirectory = sessionTemporaryDirectory(context.sessionManager.getSessionId());
      if (comments.length === 0) throw new Error("tuicr_comment needs at least one comment.");
      // deadline = now: attach only if a session is already active
      const session = await resolveSession(pi, parameters, Date.now(), signal);

      for (const comment of comments) {
        const { body, path, line, endLine, side, type } = comment;
        if ((line !== undefined || endLine !== undefined) && !path)
          throw new Error("A line comment needs a path.");
        if (endLine !== undefined && line === undefined) throw new Error("endLine needs line.");
        const output = await execChecked(
          pi,
          "tuicr",
          [
            "review",
            "add",
            "--repo",
            session.repo,
            "--session",
            session.slug,
            "--username",
            author,
            ...(type ? ["--type", type] : []),
            ...(path ? ["--target-file", path] : []),
            ...(line !== undefined ? ["--line", String(line)] : []),
            ...(endLine !== undefined ? ["--end-line", String(endLine)] : []),
            ...(side ? ["--side", side] : []),
            body,
          ],
          { signal, timeout: TIMEOUT },
        );
        // Only the comment just added counts as seen. Marking everything in the
        // session would swallow user comments written since the last tuicr_wait.
        const added = parseComment(JSON.parse(output));
        markSeen(session, [added]);
        // Per comment, so the ids of comments added before a later one fails stay recorded.
        await recordAgentComment(scratchDirectory, added.id);
      }

      return text(`Added ${comments.length} comment(s) to ${session.slug} as ${author}.`);
    },
  });
}

// The model in the name tells a review subagent's comments from the session's own replies.
function defaultAuthor(model: { id: string } | undefined): string {
  return model === undefined ? "pi" : `pi (${model.id})`;
}

function describeTarget(range: string | undefined, workingTree: "included" | "excluded", path: string | undefined): string {
  let target: string;
  if (range && workingTree === "included") target = `${range} plus the working tree`;
  else if (range) target = range;
  else if (workingTree === "included") target = "the working tree";
  else target = "commits the user picks";
  return path ? `${target} (limited to ${path})` : target;
}

// One poll of tuicr_wait: either the finished tool result or the progress to report before polling again.
async function waitStep(
  pi: ExtensionAPI,
  parameters: WaitParameters,
  scratchDirectory: string,
  deadline: number,
  signal: AbortSignal | undefined,
  previousQuiet: QuietState | undefined,
): Promise<WaitStep> {
  const { quietSeconds = DEFAULT_QUIET_SECONDS, timeoutSeconds = DEFAULT_WAIT_TIMEOUT_SECONDS, all = false } = parameters;
  const session = await resolveSession(pi, parameters, deadline, signal);
  const entry = (await listSessions(pi, session.repo, signal)).find((candidate) => candidate.slug === session.slug);
  const raw = entry ? await readComments(pi, session.repo, session.slug, signal) : [];
  const comments = new SessionComments(raw, await readAgentCommentIds(scratchDirectory));
  const { fromUser, fromAgents } = comments.unseen(session.seen);

  if (all) {
    markSeen(session, raw);
    return { kind: "done", result: text(comments.formatAll(), { comments: raw }) };
  }

  // A session that vanished or went inactive means the TUI exited (tuicr
  // deletes empty sessions on exit, so absence counts as exit too).
  if (!entry?.active) {
    markSeen(session, raw);
    const body = `${comments.formatForUser(fromUser, fromAgents.length)}\n\ntuicr has exited; the review is over.`;
    return { kind: "done", result: text(body, { comments: fromUser, exited: true }) };
  }

  const now = Date.now();
  // Only the user's comments end a wait; a review subagent posting in parallel must not.
  const quiet = advanceQuiet(previousQuiet, fromUser.length, now);
  if (quietElapsed(quiet, now, quietSeconds * MILLISECONDS_PER_SECOND)) {
    markSeen(session, [...fromUser, ...fromAgents]);
    return {
      kind: "done",
      result: text(
        `${comments.formatForUser(fromUser, fromAgents.length)}\n\ntuicr is still open. Address these comments, then call tuicr_wait again.`,
        { comments: fromUser, exited: false },
      ),
    };
  }
  if (now >= deadline) {
    return {
      kind: "done",
      result: text(
        `No new comments after ${Math.round(timeoutSeconds / SECONDS_PER_MINUTE)} minutes; tuicr is still open. Call tuicr_wait again to keep waiting.`,
        { comments: [], exited: false },
      ),
    };
  }

  const progress =
    fromUser.length > 0
      ? `${fromUser.length} new comment(s), waiting for the user to pause…`
      : `Waiting for comments in ${session.slug}…`;
  return { kind: "waiting", progress, quiet };
}

interface WaitParameters extends SessionParameters {
  quietSeconds?: number;
  timeoutSeconds?: number;
  all?: boolean;
}

type WaitStep =
  | { kind: "done"; result: AgentToolResult<unknown> }
  | { kind: "waiting"; progress: string; quiet: QuietState | undefined };

async function waitForSession(
  pi: ExtensionAPI,
  repository: string,
  activeBefore: ReadonlySet<string>,
  signal: AbortSignal | undefined,
): Promise<SessionEntry | undefined> {
  const deadline = Date.now() + SESSION_APPEAR_TIMEOUT;
  return await pollUntil(deadline, signal, async () => pickNewSession(await listSessions(pi, repository, signal), activeBefore));
}

async function resolveSession(
  pi: ExtensionAPI,
  parameters: SessionParameters,
  deadline: number,
  signal: AbortSignal | undefined,
): Promise<Session> {
  if (parameters.session) {
    const repository = resolve(parameters.repo ?? current?.repo ?? findRepositoryRoot());
    const seen = current?.slug === parameters.session ? current.seen : new Set<string>();
    current = { repo: repository, slug: parameters.session, seen };
    return current;
  }
  if (current && current.slug !== "") return current;

  const repository = current?.repo ?? resolve(parameters.repo ?? findRepositoryRoot());
  const picked = await pollUntil(deadline, signal, async () => newestActive(await listSessions(pi, repository, signal)));
  if (picked === undefined) {
    throw new Error(`No active tuicr session in ${repository}. Call tuicr_open, or ask the user to start tuicr there.`);
  }
  current = { repo: repository, slug: picked.slug, seen: new Set() };
  return current;
}

interface SessionParameters {
  session?: string;
  repo?: string;
}

function newestActive(entries: readonly SessionEntry[]): SessionEntry | undefined {
  return entries
    .filter((entry) => entry.active)
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .at(0);
}

// Calls `probe` until it returns a value or `deadline` passes, waiting POLL_INTERVAL between calls.
async function pollUntil<T>(deadline: number, signal: AbortSignal | undefined, probe: () => Promise<T | undefined>): Promise<T | undefined> {
  let result = await probe();
  while (result === undefined && Date.now() < deadline) {
    await sleep(POLL_INTERVAL, undefined, { signal });
    result = await probe();
  }
  return result;
}

function markSeen(session: Session, comments: readonly TuicrComment[]): void {
  for (const comment of comments) session.seen.add(comment.id);
}

interface Session {
  repo: string;
  slug: string;
  seen: Set<string>;
}

const TUICR_NAMESPACE = { name: "tuicr", description: "Run terminal reviews and exchange review feedback." };

async function listSessions(
  pi: ExtensionAPI,
  repository: string,
  signal: AbortSignal | undefined,
): Promise<SessionEntry[]> {
  const output = await execChecked(pi, "tuicr", ["review", "list", "--repo", repository], {
    signal,
    timeout: TIMEOUT,
  });
  return parseSessionEntries(JSON.parse(output));
}

// tuicr removes empty sessions when the TUI exits, so a failing read between the
// list and here just means "gone": report no comments rather than failing the wait.
async function readComments(
  pi: ExtensionAPI,
  repository: string,
  slug: string,
  signal: AbortSignal | undefined,
): Promise<TuicrComment[]> {
  try {
    const output = await execChecked(pi, "tuicr", ["review", "comments", "--repo", repository, "--session", slug], {
      signal,
      timeout: TIMEOUT,
    });
    const parsed: unknown = JSON.parse(output);
    return Array.isArray(parsed) ? parsed.map(parseComment) : [];
  } catch {
    return [];
  }
}

function text(body: string, details: unknown = {}): AgentToolResult<unknown> {
  return { content: [{ type: "text", text: body }], details };
}
