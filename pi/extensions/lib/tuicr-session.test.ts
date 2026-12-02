import assert from "node:assert/strict";
import test from "node:test";
import { floatingPaneCommands, shellQuote } from "./panes.ts";
import {
  SessionComments,
  advanceQuiet,
  parseComment,
  pickNewSession,
  quietElapsed,
} from "./tuicr-session.ts";
import type {
  SessionEntry,
  TuicrComment,
} from "./tuicr-session.ts";

test("pickNewSession ignores inactive entries and entries active before launch, picking the most recently updated of the rest", () => {
  // arrange
  const entries = [
    entry({ slug: "already-active", active: true, updated_at: "2026-05-22T17:00:00Z" }),
    entry({ slug: "inactive", active: false, updated_at: "2026-05-22T18:00:00Z" }),
    entry({ slug: "new-old", active: true, updated_at: "2026-05-22T17:10:00Z" }),
    entry({ slug: "new-newest", active: true, updated_at: "2026-05-22T17:30:00Z" }),
  ];
  const activeBefore = new Set(["already-active"]);

  // act
  const picked = pickNewSession(entries, activeBefore);

  // assert
  assert.equal(picked?.slug, "new-newest");
});

test("pickNewSession returns undefined when nothing new is active", () => {
  // arrange
  const entries = [
    entry({ slug: "already-active", active: true }),
    entry({ slug: "inactive", active: false }),
  ];
  const activeBefore = new Set(["already-active"]);

  // act
  const picked = pickNewSession(entries, activeBefore);

  // assert
  assert.equal(picked, undefined);
});

function entry(overrides: Partial<SessionEntry>): SessionEntry {
  return {
    slug: "owner/repo@main/worktree",
    updated_at: "2026-05-22T17:20:00Z",
    active: true,
    ...overrides,
  };
}

test("advanceQuiet returns undefined for zero unseen comments", () => {
  // arrange
  const previous = undefined;

  // act
  const state = advanceQuiet(previous, 0, 1000);

  // assert
  assert.equal(state, undefined);
});

test("advanceQuiet sets since when count first becomes non-zero", () => {
  // arrange
  const previous = undefined;

  // act
  const state = advanceQuiet(previous, 2, 1000);

  // assert
  assert.deepEqual(state, { count: 2, since: 1000 });
});

test("advanceQuiet keeps the same state when count is unchanged", () => {
  // arrange
  const previous = { count: 2, since: 1000 };

  // act
  const state = advanceQuiet(previous, 2, 5000);

  // assert
  assert.deepEqual(state, { count: 2, since: 1000 });
});

test("advanceQuiet resets since when count grows", () => {
  // arrange
  const previous = { count: 2, since: 1000 };

  // act
  const state = advanceQuiet(previous, 3, 5000);

  // assert
  assert.deepEqual(state, { count: 3, since: 5000 });
});

test("quietElapsed is false before quietMs and true at or after it", () => {
  // arrange
  const state = { count: 1, since: 1000 };

  // act
  const before = quietElapsed(state, 10_999, 10_000);
  const atThreshold = quietElapsed(state, 11_000, 10_000);
  const after = quietElapsed(state, 20_000, 10_000);

  // assert
  assert.equal(before, false);
  assert.equal(atThreshold, true);
  assert.equal(after, true);
});

test("formatComments renders a review-level comment without a path as review-level", () => {
  // arrange
  const comments = [comment({ path: undefined, location: "review", comment_type: "none" })];

  // act
  const formatted = new SessionComments(comments, new Set()).formatAll();

  // assert
  assert.match(formatted, /review-level/);
});

test("formatComments renders a line comment as path:line", () => {
  // arrange
  const comments = [
    comment({ path: "src/main.rs", location: "src/main.rs:42", comment_type: "none" }),
  ];

  // act
  const formatted = new SessionComments(comments, new Set()).formatAll();

  // assert
  assert.match(formatted, /src\/main\.rs:42/);
});

test("formatComments renders type none without a tag", () => {
  // arrange
  const comments = [comment({ comment_type: "none" })];

  // act
  const formatted = new SessionComments(comments, new Set()).formatAll();

  // assert
  assert.doesNotMatch(formatted, /\[none\]/);
});

test("parseComment reads the author and the line range", () => {
  // arrange
  const raw = { id: "1", location: "a.ts:40-44", path: "a.ts", side: "new", comment_type: "none", content: "x", author: "user", start_line: 40, end_line: 44 };
  const expected = { start: 40, end: 44 };

  // act
  const parsed = parseComment(raw);

  // assert
  assert.equal(parsed.author, "user");
  assert.deepEqual(parsed.lines, expected);
});

test("parseComment ends a range at its start when only start_line is given", () => {
  // arrange
  const raw = { id: "1", location: "a.ts:42", path: "a.ts", comment_type: "none", content: "x", start_line: 42, end_line: undefined };
  const expected = { start: 42, end: 42 };

  // act
  const parsed = parseComment(raw);

  // assert
  assert.deepEqual(parsed.lines, expected);
});

test("unseen puts registry ids in fromAgents, the rest in fromUser, and skips seen ids", () => {
  // arrange
  const comments = [comment({ id: "user-new" }), comment({ id: "agent-new" }), comment({ id: "user-seen" }), comment({ id: "agent-seen" })];
  const session = new SessionComments(comments, new Set(["agent-new", "agent-seen"]));
  const seen = new Set(["user-seen", "agent-seen"]);

  // act
  const { fromUser, fromAgents } = session.unseen(seen);

  // assert
  assert.deepEqual(fromUser.map((item) => item.id), ["user-new"]);
  assert.deepEqual(fromAgents.map((item) => item.id), ["agent-new"]);
});

test("formatForUser shows an agent comment on overlapping lines of the same file and side under a user comment", () => {
  // arrange
  const user = comment({ id: "user", path: "a.ts", side: "new", location: "a.ts:42", lines: { start: 42, end: 42 } });
  const agent = comment({ id: "agent", path: "a.ts", side: "new", location: "a.ts:40-44", lines: { start: 40, end: 44 }, content: "Agent finding.", author: "pi (gpt-6-astra)" });
  const session = new SessionComments([user, agent], new Set(["agent"]));

  // act
  const formatted = session.formatForUser([user], 0);

  // assert
  assert.match(formatted, /↳ at agent comment by pi \(gpt-6-astra\) \(a\.ts:40-44\):\n {4}Agent finding\./);
});

test("formatForUser hides agent comments on another file, the old side or other lines", () => {
  // arrange
  const user = comment({ id: "user", path: "a.ts", side: "new", location: "a.ts:42", lines: { start: 42, end: 42 } });
  const otherFile = comment({ id: "file", path: "b.ts", side: "new", lines: { start: 42, end: 42 } });
  const oldSide = comment({ id: "side", path: "a.ts", side: "old", lines: { start: 42, end: 42 } });
  const otherLines = comment({ id: "lines", path: "a.ts", side: "new", lines: { start: 50, end: 52 } });
  const session = new SessionComments([user, otherFile, oldSide, otherLines], new Set(["file", "side", "lines"]));

  // act
  const formatted = session.formatForUser([user], 0);

  // assert
  assert.doesNotMatch(formatted, /↳/);
});

test("formatForUser matches a file-level user comment only with file-level agent comments of the same path", () => {
  // arrange
  const user = comment({ id: "user", path: "a.ts", lines: undefined });
  const fileLevel = comment({ id: "file", path: "a.ts", lines: undefined, content: "File-level." });
  const lineLevel = comment({ id: "line", path: "a.ts", lines: { start: 1, end: 1 }, content: "Line-level." });
  const session = new SessionComments([user, fileLevel, lineLevel], new Set(["file", "line"]));

  // act
  const formatted = session.formatForUser([user], 0);

  // assert
  assert.match(formatted, /File-level\./);
  assert.doesNotMatch(formatted, /Line-level\./);
});

test("formatForUser matches a review-level user comment with review-level agent comments", () => {
  // arrange
  const user = comment({ id: "user", path: undefined, lines: undefined });
  const agent = comment({ id: "agent", path: undefined, lines: undefined, content: "Overall verdict." });
  const session = new SessionComments([user, agent], new Set(["agent"]));

  // act
  const formatted = session.formatForUser([user], 0);

  // assert
  assert.match(formatted, /Overall verdict\./);
});

test("formatForUser reports new agent comments when the user wrote none", () => {
  // arrange
  const session = new SessionComments([], new Set());

  // act
  const formatted = session.formatForUser([], 2);

  // assert
  assert.match(formatted, /2 new agent comment\(s\)/);
});

test("formatAll labels agent comments with their author and leaves user comments unlabelled", () => {
  // arrange
  const user = comment({ id: "user", path: undefined, content: "User words." });
  const agent = comment({ id: "agent", path: undefined, content: "Agent words.", author: "pi (gpt-6-astra)" });
  const session = new SessionComments([user, agent], new Set(["agent"]));

  // act
  const formatted = session.formatAll();

  // assert
  assert.match(formatted, /review-level \(by pi \(gpt-6-astra\)\)\n {2}Agent words\./);
  assert.match(formatted, /review-level\n {2}User words\./);
});

function comment(overrides: Partial<TuicrComment>): TuicrComment {
  return {
    id: "79c9b3e1",
    location: "src/main.rs:42",
    path: undefined,
    side: undefined,
    comment_type: "none",
    content: "Handle the empty case here.",
    author: "user",
    lines: undefined,
    ...overrides,
  };
}

test("shellQuote escapes single quotes", () => {
  // arrange
  const value = "a'b";

  // act
  const quoted = shellQuote(value);

  // assert
  assert.equal(quoted, "'a'\\''b'");
});

const LAYOUT = `layout {
    cwd "/home/user"
    tab name="Tab #1" {
        pane size=1 borderless=true {
            plugin location="zellij:tab-bar"
        }
        pane cwd="other"
        floating_panes {
            pane command="claude" cwd="other"
        }
    }
    tab name="Tab #2" focus=true hide_floating_panes=true {
        pane command="nvim" cwd="config"
        floating_panes {
            pane command="/opt/homebrew/bin/pi" cwd="config" focus=true {
                args "--yolo"
            }
        }
    }
    new_tab_template {
        pane
    }
}
`;

test("floatingPaneCommands returns the focused tab's floating pane commands by basename", () => {
  // arrange
  const layout = LAYOUT;

  // act
  const commands = floatingPaneCommands(layout);

  // assert
  assert.deepEqual([...commands], ["pi"]);
});

test("floatingPaneCommands ignores tiled panes and floating panes of unfocused tabs", () => {
  // arrange
  const layout = LAYOUT;

  // act
  const commands = floatingPaneCommands(layout);

  // assert
  assert.equal(commands.has("nvim"), false);
  assert.equal(commands.has("claude"), false);
});

test("floatingPaneCommands finds nothing when the focused tab has no floating panes", () => {
  // arrange
  const layout = `layout {
    tab name="Tab #1" focus=true {
        pane command="nvim" cwd="config"
    }
    tab name="Tab #2" {
        floating_panes {
            pane command="pi"
        }
    }
}
`;

  // act
  const commands = floatingPaneCommands(layout);

  // assert
  assert.equal(commands.size, 0);
});

test("floatingPaneCommands is not thrown off by braces inside quoted arguments", () => {
  // arrange
  const layout = `layout {
    tab name="Tab #1" focus=true {
        pane command="bash" {
            args "-c" "f() { :; }"
        }
        floating_panes {
            pane command="pi"
        }
    }
}
`;

  // act
  const commands = floatingPaneCommands(layout);

  // assert
  assert.deepEqual([...commands], ["pi"]);
});
