import { isRecord } from "./untyped.ts";

export function parseSessionEntries(value: unknown): SessionEntry[] {
  if (!Array.isArray(value)) throw new Error("tuicr listed its sessions in an unexpected format.");
  return value.map((item: unknown) => {
    if (!isRecord(item) || typeof item.slug !== "string" || typeof item.updated_at !== "string" || typeof item.active !== "boolean") {
      throw new Error("tuicr listed a session in an unexpected format.");
    }
    return { slug: item.slug, updated_at: item.updated_at, active: item.active };
  });
}

export function parseComment(value: unknown): TuicrComment {
  if (!isRecord(value)) throw new Error("tuicr returned a comment in an unexpected format.");
  const { id, location, path, side, comment_type, content, author, start_line, end_line } = value;
  if (typeof id !== "string" || typeof location !== "string" || typeof comment_type !== "string" || typeof content !== "string") {
    throw new Error("tuicr returned a comment in an unexpected format.");
  }
  return {
    id,
    location,
    path: typeof path === "string" ? path : undefined,
    side: side === "old" || side === "new" ? side : undefined,
    comment_type,
    content,
    author: typeof author === "string" ? author : undefined,
    lines: typeof start_line === "number"
      ? { start: start_line, end: typeof end_line === "number" ? end_line : start_line }
      : undefined,
  };
}

// One session's comments, split by who wrote them. tuicr has no threads, so the agent comments
// written at the same place as a user comment stand in for the comment the user replies to.
export class SessionComments {
  readonly #comments: readonly TuicrComment[];
  readonly #agentIds: ReadonlySet<string>;

  constructor(comments: readonly TuicrComment[], agentIds: ReadonlySet<string>) {
    this.#comments = comments;
    this.#agentIds = agentIds;
  }

  unseen(seen: ReadonlySet<string>): UnseenComments {
    const unseen = this.#comments.filter((comment) => !seen.has(comment.id));
    return {
      fromUser: unseen.filter((comment) => !this.#agentIds.has(comment.id)),
      fromAgents: unseen.filter((comment) => this.#agentIds.has(comment.id)),
    };
  }

  formatForUser(userComments: readonly TuicrComment[], newAgentComments: number): string {
    const blocks = userComments.length === 0
      ? ["No new comments from the user."]
      : userComments.map((comment) => this.#formatWithContext(comment));
    if (newAgentComments > 0) {
      blocks.push(`(${newAgentComments} new agent comment(s) since the last wait are not listed; pass all: true to tuicr_wait to see them.)`);
    }
    return blocks.join("\n\n");
  }

  formatAll(): string {
    if (this.#comments.length === 0) return "No comments.";
    return this.#comments
      .map((comment) => formatComment(comment, this.#agentIds.has(comment.id) ? comment.author ?? "agent" : undefined))
      .join("\n\n");
  }

  #formatWithContext(comment: TuicrComment): string {
    const context = this.#comments.filter((other) => this.#agentIds.has(other.id) && sameLocation(comment, other));
    return [
      formatComment(comment, undefined),
      ...context.map((agentComment) =>
        `  ↳ at agent comment by ${agentComment.author ?? "agent"} (${agentComment.location}):\n    ${agentComment.content.replace(/\n/g, "\n    ")}`),
    ].join("\n");
  }
}

export interface UnseenComments {
  fromUser: TuicrComment[];
  fromAgents: TuicrComment[];
}

// Review-level matches review-level, file-level the same file, and line comments the same
// file and side with overlapping lines.
function sameLocation(first: TuicrComment, second: TuicrComment): boolean {
  if (first.path !== second.path) return false;
  if (first.lines === undefined || second.lines === undefined) return first.lines === second.lines;
  return (first.side ?? "new") === (second.side ?? "new") &&
    first.lines.start <= second.lines.end && second.lines.start <= first.lines.end;
}

// The session tuicr just opened is an active one that was not active before the
// launch. Re-reviewing the same target reuses the same slug, so the path cannot
// tell old from new. Ties go to the most recently updated entry.
export function pickNewSession(
  entries: readonly SessionEntry[],
  activeBefore: ReadonlySet<string>,
): SessionEntry | undefined {
  return entries
    .filter((entry) => entry.active && !activeBefore.has(entry.slug))
    .sort((a, b) => b.updated_at.localeCompare(a.updated_at))
    .at(0);
}

export function activeSlugs(entries: readonly SessionEntry[]): Set<string> {
  return new Set(entries.filter((entry) => entry.active).map((entry) => entry.slug));
}

export interface SessionEntry {
  slug: string;
  updated_at: string;
  active: boolean;
}

// Tracks when the set of unseen comments last grew. The wait tool returns once
// `quietMs` has passed since that moment.
export function advanceQuiet(
  previous: QuietState | undefined,
  unseenCount: number,
  now: number,
): QuietState | undefined {
  if (unseenCount === 0) return undefined;
  if (previous?.count === unseenCount) return previous;
  return { count: unseenCount, since: now };
}

export function quietElapsed(
  state: QuietState | undefined,
  now: number,
  quietMs: number,
): boolean {
  return state !== undefined && now - state.since >= quietMs;
}

export interface QuietState {
  count: number;
  since: number;
}

// Mirrors the crit skill's reading of comment types so the agent treats them
// the same way: issue = fix, suggestion = consider, note = acknowledge, praise = none.
function formatComment(comment: TuicrComment, author: string | undefined): string {
  const { location, path, side, comment_type, content } = comment;
  const where = path ? `${location}${side === "old" ? " (old side)" : ""}` : "review-level";
  const type = comment_type === "none" ? "" : `[${comment_type}] `;
  const writer = author === undefined ? "" : ` (by ${author})`;
  return `- ${type}${where}${writer}\n  ${content.replace(/\n/g, "\n  ")}`;
}

// tuicr's JSON field names. comment_type stays open: tuicr may add types this extension
// does not know yet, and they are shown as they are.
export interface TuicrComment {
  id: string;
  location: string;
  path: string | undefined;
  side: "old" | "new" | undefined;
  comment_type: string;
  content: string;
  author: string | undefined;
  lines: LineRange | undefined;
}

export interface LineRange {
  start: number;
  end: number;
}
