# pi-claude-bridge (fork)

A Pi provider that uses a logged-in Claude Code account through the Claude Agent SDK. You keep Pi's terminal interface and tools while Claude Code handles model requests.

## About this fork

This directory is a fork of [`@vanillagreen/pi-claude-bridge`](https://github.com/vanillagreencom/kendex/tree/main/pi-extensions/pi-claude-bridge) 4.0.2 by Eli Dickinson (vanillagreen), published under the MIT license. The upstream copyright notice and license text are kept in [LICENSE](LICENSE); modifications made here are copyright Max Bruckner and released under the same license. The first commit touching this directory is the unmodified upstream import, so `jj diff` from that commit shows every local change.

Differences from upstream:

- Pi loads the extension from source: outer `index.ts` forwards the default extension factory from `src/index.ts`; named APIs live in `src/index.ts`. There is no `bundle/` build step or `esbuild`.
- Dependencies come from this directory's own `package.json`; `@modelcontextprotocol/sdk` is declared explicitly because the bundle no longer inlines it.
- Pi tools are served to Claude Code through a low-level MCP server (`src/tool-server.ts`) that forwards their JSON Schema unchanged (except for `edit`, below), instead of the upstream TypeBox-to-Zod conversion, which dropped `integer`, min/max bounds and other keywords.
- The `edit` tool is advertised to Claude with flat `path`/`oldText`/`newText` string parameters instead of pi's `edits` array (`src/flat-edit.ts`): Sonnet and Haiku often wrote the nested array as broken JSON. pi's edit tool folds the flat arguments into `edits` itself.
- The provider reads Pi 0.86+ transcripts: the system prompt and tool set come from the transcript's system messages through pi-ai's replay helpers, and the bridge's cursors count conversation messages only. Pi 0.86 or later is required.
- Configuration uses only nested `claude-bridge.json` files. The extension manager, account router and cloud connector integrations are removed. SDK tools are restricted to Pi's bridge.
- The global AGENTS context file from the Pi agent directory is forwarded on every query, ahead of the nearest working-directory file. Upstream forwards only the nearest file and uses the global one as a fallback, so standing instructions vanish inside any repository that has its own `AGENTS.md`.
- A request that offers no tools gets its own system prompt verbatim instead of the Claude Code preset, with no AGENTS, skills or `APPEND_SYSTEM.md` forwarding. Pi's agent loop always offers tools, so such a request is a one-shot from another extension (memory extraction, compaction summaries) whose prompt is the whole instruction. Upstream sends the preset unconditionally, so a caller's instructions never reach the model.
- The provider is re-registered on `session_start` only when the Claude credential probe's answer changed since the last registration into the current session's model registry. Upstream re-registers unconditionally, which restarts Pi's availability refresh and can leave the bridge models missing from the model list for a moment after a new session starts.
- A Pi warning is shown whenever an existing Claude session is rewritten or replaced (provider switch, compaction, tree navigation, ...), naming the reason, because every such rebuild discards the conversation's prompt cache.
- `/tree` navigation to a point the bridge produced resumes the Claude Code session there instead of rebuilding it (truncating with `resumeSessionAt` and forking into a new session id when the point is not the transcript's tail), so the prompt cache stays warm. Navigation with a summary, to a tool result, to a message that calls tools, to an aborted or foreign-provider message, or during a running query still rebuilds and shows the warning.
- A user abort interrupts Claude Code instead of killing it. Claude Code records the interruption itself (a rejected result for each pending tool call, or the partial message) and exits by itself, and the next turn resumes the same Claude session with a warm prompt cache. Upstream rebuilt and rotated the session after every abort. The bridge still rebuilds when the child ignores the interrupt, when queued user input was dropped, or when the transcript lacks a result for an interrupted call; only a child that is still running after the 3 s grace rotates the id. Limitation: after an aborted parallel batch Claude sees every call of the batch as rejected, including a sibling that finished before the abort.
- Signed thinking from Pi's native Anthropic provider (`api: "anthropic-messages"`) is replayed as thinking on a rebuild, and its messages get no provenance prefix. Upstream only recognizes `api: "anthropic"`, which Pi no longer uses, so that thinking was dropped.
- A request with `cacheRetention: "none"` (Pi's compaction and summary one-shots, pi-web-access's answer mode) always runs as its own query in a private request lane, even when it carries the session id of a conversation whose query is running. Upstream routes it into that conversation's lane, where it is taken for a tool-result callback of the running query, never answered, and releasing the lane deletes the conversation's session state.
- A request with `disableContinuation: true` (and no `cacheRetention: "none"`) runs as a side request: it forks the conversation's live Claude Code session at its tail, runs one query in a private lane, deletes the fork and leaves the conversation's record untouched, so it reads the prompt cache without moving the session. It is refused (an error and no query) unless the context is the recorded conversation plus exactly one user message and that conversation has no running query. The fork is deleted once its Claude Code process has exited; a process still running after the 3 s grace leaves it in place.
- Every Claude Code refusal fallback is announced. Claude Code picks the fallback model per refusal category (for example Opus 5 for bio refusals of Fable 5.2), so upstream's rule of announcing only the bridge's own pairing hid most reroutes.
- Claude Code always runs from the binary bundled with the Claude Agent SDK unless `pathToClaudeCodeExecutable` names another one. Upstream prefers a `claude` found on `PATH`, which can be older than the SDK and not know newer models: Claude Code 2.1.319 gives an unknown Fable 5.2 a 200k window instead of 1M, so long sessions fail with "Prompt is too long".
- The TypeScript follows this repo's code style (the `code-style` skill) and typechecks in strict mode: full words instead of `ctx`, `msg`, `idx` and similar abbreviations (`ctx()` is `currentQueryContext()`), no `any` or non-null assertions, the Agent SDK's and pi-ai's types for messages, stream events and tool arguments, checking parsers for config files and session records, `undefined` instead of `null` for absent values, readonly parameters, interfaces for object shapes, explicit return types and named constants. The only casts left are commented: process-global stores, untyped `require()` results and the MCP `Server` class the Agent SDK bundles separately.
- The `AssistantMessageEventStream` constructor fallback for pi-ai before 0.66 is gone; the factory exists in every Pi this fork supports (0.86 and later).

## Install

The extension lives in `~/config/pi/extensions/claude-bridge/`, which `install.sh` symlinks into `~/.pi/agent/extensions/`. Run `npm ci` in this directory once so `node_modules/` exists (`install.sh` does this when it is missing), then restart Pi. A Claude Code login is required. The bridge runs the Claude Code binary bundled with the SDK; a `claude` on `PATH` is not used.

`npm test` runs offline unit tests and `npm run typecheck` runs `tsc`. `npm run test:int` is separate; it needs a logged-in Claude account and the `pi` binary on `PATH`. Restart Pi after changing extension files.

Fable 5.2 requires [Claude Code 2.1.322 or later](https://code.claude.com/docs/en/model-config#work-with-fable) (2.1.319 does not know the model and gives it a 200k window); the bundled CLI of SDK 0.3.322 is 2.1.322. An executable chosen through `pathToClaudeCodeExecutable` must meet the same minimum. Account access and usage-credit requirements still apply.

## Features

- Select Claude models from Pi's model menu.
- Run Pi tool calls during Claude conversations.
- Resume the Claude conversation across Pi turns.
- Configure model effort and forwarded prompt context.

## How it works

- You pick one of the `pi-claude` models in Pi's model menu; **Claude Fable 5.2** is `pi-claude/claude-fable-5-2`.
- The bridge starts Claude Code, or resumes it, through the Claude Agent SDK, Anthropic's library for driving Claude Code from another program.
- It sends your prompt to Claude Code and offers it only Pi's tools, through the bridge MCP server. Claude Code built-ins, cloud connectors and other MCP servers cannot execute through this provider.
- When Claude Code calls a tool, Pi runs the tool and sends the result back to Claude Code.
- Pi shows the reply and remembers which Claude Code conversation it belongs to, so your next message continues it.

## Settings

Write nested JSON to `<piUserDirectory>/claude-bridge.json` (normally `~/.pi/agent/claude-bridge.json`; `PI_CODING_AGENT_DIR` changes the directory). A trusted project's `.pi/claude-bridge.json` overrides the user file. Project trust must explicitly report `true`; otherwise the project file is ignored. Starting Pi in a nested project directory still finds its project root. With `CLAUDE_BRIDGE_ISOLATED=1`, only the user file is read. Built-in defaults apply when neither file sets a value.

```json
{
  "enabled": true,
  "provider": {
    "appendSystemPrompt": true,
    "fastMode": false,
    "forceEffort": "high",
    "modelEffortOverrides": { "claude-opus-4-8": "max" },
    "pathToClaudeCodeExecutable": "/path/to/claude"
  },
  "promptContext": { "includeAppendSystemPromptMd": true }
}
```

All fields are optional. `enabled: false` hides the provider after a Pi restart. `appendSystemPrompt` defaults to true and forwards AGENTS and skills; `includeAppendSystemPromptMd` opts into forwarding global and project `.pi/APPEND_SYSTEM.md` with XML escaping. `forceEffort` and `modelEffortOverrides` accept `low`, `medium`, `high`, `xhigh` or `max`; override keys may be bare model ids, `pi-claude/<id>` or `*`, and a per-model entry wins. The executable override is optional; without it the SDK's bundled binary runs.

When `appendSystemPrompt` is true, the SDK reads no filesystem setting sources even if `settingSources` is configured. When false, it uses the configured list or defaults to `["user", "project"]`. MCP discovery remains blocked by mandatory strict MCP configuration; only the Pi bridge server can be registered. Filesystem settings may still affect other Claude Code settings, including environment values, so select `project` or `local` only for trusted directories.

**Manual migration:** move surviving flat options from `kendex.extensionManager.config["@vanillagreen/pi-claude-bridge"]` in user/project `settings.json` or from top-level `claude-bridge.json` keys into the nested `provider` or `promptContext` objects above; move `enabled` to the JSON root. The bridge no longer reads manager settings or flat bridge keys. Remove obsolete `strictMcpConfig`, `enableConnectors`, `connectorWriteMode`, `includeProjectAgentsHook`, `includeTaskPanelHook` and `includeCavemanHook`: they have no effect. Do not rely on the old settings panel for this extension. `/pi-claude` displays status and a billing-settings notice; `/pi-claude:connectors` no longer exists. The bridge never rewrites old configuration files.

Environment variables:

- `CLAUDE_BRIDGE_STREAM_IDLE_TIMEOUT`: how long a turn may stay silent before its first output; bare numbers are seconds, `ms`, `s` and `m` suffixes are accepted, `0` disables.
- `CLAUDE_BRIDGE_DEBUG=1`: write the bridge log, the integrity diagnostics and per-query Claude Code CLI logs under the Pi agent directory; `CLAUDE_BRIDGE_DEBUG_PATH` and `CLAUDE_BRIDGE_DIAG_PATH` move the two log files. Nothing is written to disk without it.
- `CLAUDE_BRIDGE_ISOLATED=1`: for embedding hosts that own every config directory; the bridge then reads nothing from the working directory or home. Details in [DEVELOPMENT.md](DEVELOPMENT.md).

Tool-result integrity problems always surface as a Pi error notification plus a metadata-only `claude-bridge-integrity` entry in the Pi session file, so a lost tool result can be analysed from the session alone.

Maintainer notes, embedding behavior and test commands are in [DEVELOPMENT.md](DEVELOPMENT.md).

## Prompt context

When the request offers tools, the bridge sends the Claude Code preset system prompt plus the global AGENTS context file from the Pi agent directory, the nearest one found walking up from the working directory, and Pi's skills list. A request without tools, such as a memory-extraction or compaction one-shot from another extension, gets its own system prompt verbatim and none of the appends. Per directory it checks `AGENTS.override.md`, `AGENTS.md` and `AGENTS.MD`; the global file comes first, and a file reachable under both paths is sent once. Claude Code loads its own CLAUDE.md files. Optional `APPEND_SYSTEM.md` is the only additional forwarded prompt source.

## Session and tool boundaries

The bridge uses the process's ordinary Claude login and `CLAUDE_CONFIG_DIR`. A companion account router cannot supply credentials, select a model or rotate profiles. Ordinary unscoped Pi session markers can resume; old markers with `accountProfileId` are rejected and the Claude session is rebuilt from Pi history without deleting old account files.

Every query, including deferred-input continuations, uses `tools: []`, the Pi MCP permission allowlist, the built-in denylist, strict MCP configuration, only the Pi MCP server and a fail-closed `PreToolUse` hook. `ENABLE_CLAUDEAI_MCP_SERVERS` is forced to `0`. Neither obsolete settings nor connector environment flags can opt out. Unexpected child-side calls are not dispatched as Pi tools and prevent unsafe automatic history restarts.
