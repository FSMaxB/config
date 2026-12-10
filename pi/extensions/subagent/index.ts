// Each subagent runs as a separate `pi` process in JSON mode, which gives it an isolated context
// window and lets this extension read its messages as structured events.

import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { existsSync, rmSync } from "node:fs";
import { mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AgentToolResult, ThinkingLevel } from "@earendil-works/pi-agent-core";
import type { Api, Message, Model, ModelThinkingLevel } from "@earendil-works/pi-ai";
import { clampThinkingLevel, getSupportedThinkingLevels, StringEnum } from "@earendil-works/pi-ai";
import { getAgentDir, getMarkdownTheme } from "@earendil-works/pi-coding-agent";
import type { ExtensionAPI, ExtensionContext, KeybindingHints, Theme } from "@earendil-works/pi-coding-agent";
import { Container, Markdown, Spacer, Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { formatDuration, shortenPath } from "../lib/format.ts";
import { createLineSplitter } from "../lib/lines.ts";
import { AgentMode, MODE_IDENTITIES, READ_ONLY_JJ_NOTE } from "../lib/agent-mode.ts";
import type { RestrictedMode } from "../lib/agent-mode.ts";
import { isRecord, nonEmpty } from "../lib/untyped.ts";
import { BYTES_PER_KIBIBYTE, MILLISECONDS_PER_SECOND } from "../lib/units.ts";
import { readPersistedDecisions } from "../lib/mode-decisions.ts";
import { activeRestrictedMode } from "../lib/mode-entry.ts";
import { captureChildPathPolicy } from "../lib/path-permissions.ts";
import { serializeChildPathPolicy } from "../lib/path-permission-snapshot.ts";
import { registerToolWithGuidelines } from "../lib/register-tool.ts";
import { ALL_DURATIONS, askPermission } from "../lib/permission-prompt.ts";
import { permissionUI } from "../lib/permission-ui.ts";
import { sandboxStatus } from "../lib/sandbox-state.ts";
import { announceSessionGrantsChanged, provideSessionGrants } from "../lib/session-grants.ts";
import { sessionTemporaryDirectory } from "../lib/session-temporary-directory.ts";
import { serialize } from "../lib/ui-queue.ts";
import { discoverAgents, THINKING_LEVELS } from "./agents.ts";
import type { AgentConfig } from "./agents.ts";
import { EXIT_GRACE_MILLISECONDS, phaseAfterEvent } from "./exit-watchdog.ts";
import type { ChildPhase } from "./exit-watchdog.ts";
import { crossProviderPrompt, emptyProviderDecisions, providerList, resolveProviderAnswer, settleProvider } from "./cross-provider.ts";
import type { ProviderDecisions, ProviderOutcome } from "./cross-provider.ts";
import { CROSS_PROVIDER_RULE, crossProviderTargets, guidanceTable, loadPolicyConfig, resolveSubagentModel } from "./model-policy.ts";
import type { ProviderVerdict, SubagentModelConfig } from "./model-policy.ts";
import { ChildToolVerdict, childToolVerdict, effectiveChildTools, restrictedModeAllowedTools } from "./mode-restrictions.ts";
import type { PersistedModeDecisions } from "./mode-restrictions.ts";
import { childEnvironment, forwardedPathPolicy } from "./child-environment.ts";
import {
  ALLOWED_TOOLS_ENV,
  NESTED_DISPATCH_ENV,
  RESTRICTING_MODE_ENV,
  dispatchLevel,
  dispatchableAgents,
} from "./nesting.ts";
import type { DispatchLevel } from "./nesting.ts";
import { parseProviderCommand, providerCompletions } from "./provider-command.ts";
import { loadProviderDecisions, updateProviderDecisions } from "./provider-decisions-file.ts";
import {
  emptyUsage,
  failureEvidence,
  finalizedMessageUsage,
  isFailedResult,
  isRunningResult,
  RUNNING_EXIT_CODE,
  subagentOutcome,
  truncateTaskOutput,
} from "./results.ts";
import type { SubagentAccounting, UsageDestination } from "./results.ts";

const EXTENSION_DIRECTORY = dirname(fileURLToPath(import.meta.url));
// Lives next to the other agent state files, which the path engine protects from the file tools.
const PROVIDER_DECISIONS_FILE_NAME = "subagent-providers.json";

// More parallel tasks rarely pay off: each child is a full pi process with its own context.
const MAX_PARALLEL_TASKS = 8;
// Bounded so a parallel dispatch does not saturate the machine or the provider's rate limits.
const MAX_CONCURRENCY = 4;
// SIGTERM lets the child run its shutdown handlers; past this it is killed outright.
const KILL_GRACE_MILLISECONDS = 5000;
// One line of a call preview in the tool call header.
const TASK_PREVIEW_CHARACTERS = 60;
const ARGUMENTS_PREVIEW_CHARACTERS = 50;
// Collapsed results show the start of each text block, enough to recognise it.
const COLLAPSED_TEXT_LINES = 3;
// Each parallel task shows fewer items than a single one, so the whole result stays on screen.
const PARALLEL_COLLAPSED_ITEM_COUNT = 5;
// The latest items of a running subagent, enough to follow it without flooding the transcript.
const COLLAPSED_ITEM_COUNT = 10;
// Keeps one chatty task from filling the parent's context; the full output stays in the session.
const PER_TASK_OUTPUT_CAP_KIBIBYTES = 50;
const PER_TASK_OUTPUT_CAP = PER_TASK_OUTPUT_CAP_KIBIBYTES * BYTES_PER_KIBIBYTE;
// A parallel call lists its first tasks only, so the header stays short.
const MAX_PREVIEWED_TASKS = 3;
// Each task of a parallel call gets a shorter preview line, so several fit under the header.
const PARALLEL_TASK_PREVIEW_CHARACTERS = 40;
const COST_DECIMALS = 4;
const THOUSAND = 1000;
const MILLION = 1_000_000;
// Below this, "1.2k" adds information; above it, "12k" is enough.
const ONE_DECIMAL_LIMIT = 10_000;

export default function (pi: ExtensionAPI): void {
  // Leaf children only enforce restrictions; not registering the subagent tool there rules out
  // dispatch below the first nested level. A nested child is unrestricted by construction
  // (`dispatchLevel` returns `leaf` when the restriction variable is set), so it needs no restrictions.
  const level = dispatchLevel();
  if (level === "leaf") {
    registerChildRestrictions(pi);
    return;
  }
  const usageDestination: UsageDestination = level === "session" ? "session-entries" : "tool-result";

  const providerDecisionsFile = join(getAgentDir(), PROVIDER_DECISIONS_FILE_NAME);
  // Deliberately not persisted in the session: a resumed session asks again before using another provider.
  let sessionProviders: ProviderDecisions = emptyProviderDecisions();

  provideSessionGrants(pi.events, () => sessionProviders.sessionGrants());

  pi.on("before_agent_start", (event, context) => {
    if (!event.systemPromptOptions.selectedTools.includes("subagent")) return;

    const guidance = guidanceTable({
      mainModel: context.model,
      availableModels: context.modelRegistry.getAvailable(),
      config: loadPolicyConfig(EXTENSION_DIRECTORY),
    });
    if (!guidance) return;

    // A section instead of a returned `systemPrompt`: an override freezes the rendered prompt, so sections that
    // pi adds after this handler (`codemode`, `mcp_servers`) would never reach the request.
    event.systemPromptOptions.sections.subagent_model_guidance = guidance;
  });

  pi.on("session_start", (_event, context) => {
    sessionProviders = emptyProviderDecisions();
    announceSessionGrantsChanged(pi.events);
    const { skipped } = discoverAgents();
    if (context.hasUI && skipped.length > 0) context.ui.notify(skipped.join("\n"), "warning");
  });

  const agentListing = dispatchableAgents(level, discoverAgents().agents)
    .map(({ name, description }) => `${name} (${description})`)
    .join(", ");

  registerToolWithGuidelines<typeof SubagentParameters, SubagentDetails | undefined>(pi, {
    name: "subagent",
    exposure: "model-only",
    label: "Subagent",
    description:
      [
        "Delegate tasks to specialized subagents with isolated context.",
        ...(agentListing ? [`Available agents: ${agentListing}.`] : []),
        "Modes: single (agent + task) or parallel (tasks array).",
        'Model policy: omitting "model" inherits the session model and is always valid.',
        "A different cloud model must belong to the session model's provider family, and a session on a local model may only use local models; local models are always allowed.",
        CROSS_PROVIDER_RULE,
        "On a local session, switching models is discouraged — prefer lowering thinkingLevel on the inherited model instead.",
        "Lowering thinkingLevel is generally the cheapest lever for easy tasks.",
      ].join(" "),
    promptSnippet: "Delegate exploration and other self-contained tasks to isolated subagents",
    promptGuidelines: [
      "Prefer dispatching the explore subagent for multi-file codebase exploration instead of reading many files into the main context; it returns a compressed report.",
      "Dispatch independent explorations in parallel, and trust the returned report instead of re-reading the same files yourself.",
      "Pick a cheaper model or a lower thinkingLevel for subagent tasks that don't need the session model's full capability.",
      "Never set crossProvider on your own initiative: only when the user explicitly asks for a subagent on a model from another provider.",
      "For a review of a diff, commit range, branch, plan or files, dispatch the review agent. Name the exact target (change IDs or commit hashes, or the file path) and say whether it should post its findings to the active tuicr session. Pass model and crossProvider only when the user asked for a model from another provider.",
    ],
    parameters: SubagentParameters,

    async execute(_toolCallId, parameters, signal, onUpdate, context) {
      const active = activeRestrictedMode(context.sessionManager);
      const restriction = active.mode !== AgentMode.Execution
        ? {
            mode: active.mode,
            allowedTools: restrictedModeAllowedTools(
              {
                sessionGrants: active.entry.sessionGrants,
                sessionDenials: active.entry.sessionDenials.map((denial) => denial.name),
              },
              await persistedModeDecisions(active.mode),
              pi.getAllTools(),
              sandboxStatus(),
            ),
          }
        : undefined;
      const agents = dispatchableAgents(level, discoverAgents().agents);

      const hasTasks = (parameters.tasks?.length ?? 0) > 0;
      const hasSingle = Boolean(parameters.agent && parameters.task);
      const modeCount = Number(hasTasks) + Number(hasSingle);

      if (modeCount !== 1) {
        const available = agents.map((agent) => `"${agent.name}"`).join(", ") || "none";
        return {
          content: [
            {
              type: "text",
              text: `Invalid parameters. Provide exactly one mode.\nAvailable agents: ${available}`,
            },
          ],
          details: { mode: "single", results: [] },
          isError: true,
          usage: emptyUsage(),
        };
      }

      if (parameters.tasks && parameters.tasks.length > MAX_PARALLEL_TASKS) {
        return {
          content: [
            {
              type: "text",
              text: `Too many parallel tasks (${parameters.tasks.length}). Max is ${MAX_PARALLEL_TASKS}.`,
            },
          ],
          details: { mode: "parallel", results: [] },
          isError: true,
          usage: emptyUsage(),
        };
      }

      const mainModel = context.model;
      const availableModels = context.modelRegistry.getAvailable();
      const policyConfig = loadPolicyConfig(EXTENSION_DIRECTORY);
      const taskRequests = hasTasks ? (parameters.tasks ?? []) : [{ agent: parameters.agent, model: parameters.model }];
      const targets = parameters.crossProvider === true
        ? crossProviderTargets({
            requested: taskRequests.map(({ agent: name, model }) => model ?? agents.find((agent) => agent.name === name)?.model),
            mainModel,
            availableModels,
            config: policyConfig,
          })
        : [];
      const dispatch: DispatchContext = {
        mainModel,
        thinkingLevel: context.thinkingLevel,
        availableModels,
        policyConfig,
        providerVerdicts: await authorizeProviders(targets, mainModel, context),
        restriction,
        level,
        pathPolicy: await childPathPolicy(level),
        temporaryDirectory: sessionTemporaryDirectory(context.sessionManager.getSessionId()),
      };

      if (parameters.tasks && parameters.tasks.length > 0) {
        const allResults = new Array<SingleResult>(parameters.tasks.length);
        for (let index = 0; index < parameters.tasks.length; index++) {
          const taskItem = parameters.tasks[index];
          const agent = agents.find((candidate) => candidate.name === taskItem.agent);
          const config = agent
            ? resolveTaskConfig(agent, { model: taskItem.model, thinkingLevel: taskItem.thinkingLevel }, dispatch)
            : {
                model:
                  taskItem.model ??
                  (dispatch.mainModel ? `${dispatch.mainModel.provider}/${dispatch.mainModel.id}` : undefined),
                thinkingLevel: taskItem.thinkingLevel ?? dispatch.thinkingLevel,
              };
          allResults[index] = {
            agent: taskItem.agent,
            task: taskItem.task,
            exitCode: RUNNING_EXIT_CODE,
            messages: [],
            stderr: "",
            usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
            model: config.model,
            thinkingLevel: config.thinkingLevel,
          };
        }

        const emitParallelUpdate = () => {
          if (!onUpdate) return;
          const running = allResults.filter((result) => isRunningResult(result)).length;
          const done = allResults.filter((result) => !isRunningResult(result)).length;
          onUpdate({
            content: [
              { type: "text", text: `Parallel: ${done}/${allResults.length} done, ${running} running...` },
            ],
            details: { mode: "parallel", results: [...allResults] },
          });
        };

        const results = await mapWithConcurrencyLimit(parameters.tasks, MAX_CONCURRENCY, async (taskItem, index) => {
          const result = await runSingleAgent(
            context.cwd,
            dispatch,
            agents,
            taskItem.agent,
            taskItem.task,
            { model: taskItem.model, thinkingLevel: taskItem.thinkingLevel },
            taskItem.cwd,
            signal,
            (partial) => {
              const first = partial.details.results.at(0);
              if (!first) return;
              allResults[index] = first;
              emitParallelUpdate();
            },
            "parallel",
          );
          allResults[index] = result;
          emitParallelUpdate();
          return result;
        });

        const successCount = results.filter((result) => !isFailedResult(result)).length;
        const summaries = results.map((result) => {
          const output = truncateTaskOutput(getResultOutput(result), PER_TASK_OUTPUT_CAP);
          const status = isFailedResult(result)
            ? `failed${result.stopReason && result.stopReason !== "end" ? ` (${result.stopReason})` : ""}`
            : "completed";
          return `### [${result.agent}] ${status}\n\n${output}`;
        });
        return {
          content: [
            {
              type: "text",
              text: `Parallel: ${successCount}/${results.length} succeeded\n\n${summaries.join("\n\n---\n\n")}`,
            },
          ],
          details: { mode: "parallel", results },
          ...settleOutcome(pi, results, usageDestination),
        };
      }

      const { agent: agentName, task } = parameters;
      if (!agentName || !task) throw new Error("Unreachable: exactly one mode is set");
      const result = await runSingleAgent(
        context.cwd,
        dispatch,
        agents,
        agentName,
        task,
        { model: parameters.model, thinkingLevel: parameters.thinkingLevel },
        parameters.cwd,
        signal,
        onUpdate,
        "single",
      );
      if (isFailedResult(result)) {
        const errorMessage = truncateTaskOutput(getResultOutput(result), PER_TASK_OUTPUT_CAP);
        return {
          content: [{ type: "text", text: `Agent ${result.stopReason ?? "failed"}: ${errorMessage}` }],
          details: { mode: "single", results: [result] },
          ...settleOutcome(pi, [result], usageDestination),
        };
      }
      return {
        content: [{ type: "text", text: truncateTaskOutput(getResultOutput(result), PER_TASK_OUTPUT_CAP) }],
        details: { mode: "single", results: [result] },
        ...settleOutcome(pi, [result], usageDestination),
      };
    },

    renderCall(toolArguments, theme, _context) {
      if (toolArguments.tasks && toolArguments.tasks.length > 0) {
        let text =
          theme.fg("toolTitle", theme.bold("subagent ")) +
          theme.fg("accent", `parallel (${toolArguments.tasks.length} tasks)`);
        for (const taskItem of toolArguments.tasks.slice(0, MAX_PREVIEWED_TASKS)) {
          const preview = taskItem.task.length > PARALLEL_TASK_PREVIEW_CHARACTERS ? `${taskItem.task.slice(0, PARALLEL_TASK_PREVIEW_CHARACTERS)}...` : taskItem.task;
          text +=
            `\n  ${theme.fg("accent", taskItem.agent)}` +
            formatAgentConfig(taskItem.model, taskItem.thinkingLevel, "inherit", theme) +
            theme.fg("dim", ` ${preview}`);
        }
        if (toolArguments.tasks.length > MAX_PREVIEWED_TASKS) text += `\n  ${theme.fg("muted", `... +${toolArguments.tasks.length - MAX_PREVIEWED_TASKS} more`)}`;
        return new Text(text, 0, 0);
      }
      const agentName = nonEmpty(toolArguments.agent) ?? "...";
      const preview = toolArguments.task ? (toolArguments.task.length > TASK_PREVIEW_CHARACTERS ? `${toolArguments.task.slice(0, TASK_PREVIEW_CHARACTERS)}...` : toolArguments.task) : "...";
      let text =
        theme.fg("toolTitle", theme.bold("subagent ")) +
        theme.fg("accent", agentName) +
        formatAgentConfig(toolArguments.model, toolArguments.thinkingLevel, "inherit", theme);
      text += `\n  ${theme.fg("dim", preview)}`;
      return new Text(text, 0, 0);
    },

    renderResult(result, { expanded }, theme, context) {
      const { durationMs } = context;
      const { details } = result;
      if (!details || details.results.length === 0) {
        const text = result.content.at(0);
        return new Text(text?.type === "text" ? text.text : "(no output)", 0, 0);
      }

      const markdownTheme = getMarkdownTheme();

      if (details.mode === "single") {
        const single = details.results[0];
        const running = isRunningResult(single);
        const isError = isFailedResult(single);
        const icon = running
          ? theme.fg("warning", "⏳")
          : isError
            ? theme.fg("error", "✗")
            : theme.fg("success", "✓");
        let text =
          `${icon} ${theme.fg("toolTitle", theme.bold(single.agent))}` +
          formatAgentConfig(single.model, single.thinkingLevel, "unresolved", theme);
        if (isError && single.stopReason) text += ` ${theme.fg("error", `[${single.stopReason}]`)}`;

        if (expanded) {
          const container = new Container();
          const errorLine = isError && single.errorMessage ? `\n${theme.fg("error", `Error: ${single.errorMessage}`)}` : "";
          renderTaskSection(container, text + errorLine, single, theme, markdownTheme, durationMs);
          return container;
        }

        const displayItems = getDisplayItems(single.messages);
        if (isError && single.errorMessage) text += `\n${theme.fg("error", `Error: ${single.errorMessage}`)}`;
        else if (displayItems.length === 0) text += `\n${theme.fg("muted", running ? "(running...)" : "(no output)")}`;
        else {
          text += `\n${renderCollapsedItems(displayItems, COLLAPSED_ITEM_COUNT, "collapsed", theme)}`;
          if (displayItems.length > COLLAPSED_ITEM_COUNT) text += `\n${expandHint(context, theme)}`;
        }
        const footer = formatRunFooter(formatUsageStats(single.usage), durationMs);
        if (footer) text += `\n${theme.fg("dim", footer)}`;
        return new Text(text, 0, 0);
      }

      const running = details.results.filter((item) => isRunningResult(item)).length;
      const successCount = details.results.filter((item) => !isRunningResult(item) && !isFailedResult(item)).length;
      const failCount = details.results.filter((item) => !isRunningResult(item) && isFailedResult(item)).length;
      const isRunning = running > 0;
      const icon = isRunning
        ? theme.fg("warning", "⏳")
        : failCount > 0
          ? theme.fg("warning", "◐")
          : theme.fg("success", "✓");
      const status = isRunning
        ? `${successCount + failCount}/${details.results.length} done, ${running} running`
        : `${successCount}/${details.results.length} tasks`;

      if (expanded && !isRunning) {
        const container = new Container();
        container.addChild(
          new Text(
            `${icon} ${theme.fg("toolTitle", theme.bold("parallel "))}${theme.fg("accent", status)}`,
            0,
            0,
          ),
        );

        for (const item of details.results) {
          const itemIcon = isFailedResult(item) ? theme.fg("error", "✗") : theme.fg("success", "✓");
          const header =
            theme.fg("muted", "─── ") +
            theme.fg("accent", item.agent) +
            formatAgentConfig(item.model, item.thinkingLevel, "unresolved", theme) +
            ` ${itemIcon}`;
          container.addChild(new Spacer(1));
          renderTaskSection(container, header, item, theme, markdownTheme);
        }

        const footer = formatRunFooter(formatUsageStats(aggregateUsage(details.results)), durationMs);
        if (footer) {
          container.addChild(new Spacer(1));
          container.addChild(new Text(theme.fg("dim", `Total: ${footer}`), 0, 0));
        }
        return container;
      }

      let text = `${icon} ${theme.fg("toolTitle", theme.bold("parallel "))}${theme.fg("accent", status)}`;
      for (const item of details.results) {
        const itemIcon =
          isRunningResult(item)
            ? theme.fg("warning", "⏳")
            : isFailedResult(item)
              ? theme.fg("error", "✗")
              : theme.fg("success", "✓");
        const displayItems = getDisplayItems(item.messages);
        text +=
          `\n\n${theme.fg("muted", "─── ")}${theme.fg("accent", item.agent)}` +
          formatAgentConfig(item.model, item.thinkingLevel, "unresolved", theme) +
          ` ${itemIcon}`;
        if (displayItems.length === 0)
          text += `\n${theme.fg("muted", isRunningResult(item) ? "(running...)" : "(no output)")}`;
        else text += `\n${renderCollapsedItems(displayItems, PARALLEL_COLLAPSED_ITEM_COUNT, expanded ? "expanded" : "collapsed", theme)}`;
      }
      if (!isRunning) {
        const footer = formatRunFooter(formatUsageStats(aggregateUsage(details.results)), durationMs);
        if (footer) text += `\n\n${theme.fg("dim", `Total: ${footer}`)}`;
      }
      if (!expanded) text += `\n${expandHint(context, theme)}`;
      return new Text(text, 0, 0);
    },
  });

  pi.registerCommand("subagent-providers", {
    description: "List or forget the remembered decisions for cross-provider subagents",
    getArgumentCompletions: async (prefix) => {
      const always = await loadProviderDecisions(providerDecisionsFile).catch(() => emptyProviderDecisions());
      return providerCompletions(prefix, [...new Set([...sessionProviders.providers(), ...always.providers()])].sort());
    },
    handler: async (commandArguments, context) => {
      const command = parseProviderCommand(commandArguments);
      if (command.kind === "error") {
        context.ui.notify(command.message, "error");
        return;
      }
      let always: ProviderDecisions;
      try {
        always = await loadProviderDecisions(providerDecisionsFile);
      } catch (error) {
        context.ui.notify(error instanceof Error ? error.message : String(error), "error");
        return;
      }
      if (command.kind === "list") {
        if (sessionProviders.providers().length === 0 && always.providers().length === 0) {
          context.ui.notify("No remembered decisions for cross-provider subagents.", "info");
          return;
        }
        const sessionRows = sessionProviders.rows().map((row) => `  ${row}`);
        const alwaysRows = always.rows().map((row) => `  ${row}`);
        const lines = [
          "Session:",
          ...(sessionRows.length > 0 ? sessionRows : ["  none"]),
          `Always (${providerDecisionsFile}):`,
          ...(alwaysRows.length > 0 ? alwaysRows : ["  none"]),
        ];
        context.ui.notify(lines.join("\n"), "info");
        return;
      }
      const { provider } = command;
      if (!sessionProviders.has(provider) && !always.has(provider)) {
        context.ui.notify(`No remembered decision for provider ${provider}.`, "warning");
        return;
      }
      sessionProviders = sessionProviders.forget(provider);
      if (always.has(provider)) await updateProviderDecisions(providerDecisionsFile, (decisions) => decisions.forget(provider));
      announceSessionGrantsChanged(pi.events);
      context.ui.notify(`Forgot provider ${provider}; the next cross-provider call asks again.`, "info");
    },
  });

  // One prompt for every provider of the call still undecided; queued calls re-settle first, so the first answer covers them.
  async function authorizeProviders(
    targets: readonly Model<Api>[],
    mainModel: Model<Api> | undefined,
    context: ExtensionContext,
  ): Promise<ReadonlyMap<string, ProviderVerdict>> {
    const providers = [...new Set(targets.map((model) => model.provider))].sort();
    if (providers.length === 0) return new Map();
    const settle = async (): Promise<Map<string, ProviderOutcome>> => {
      const situation = { session: sessionProviders, always: await loadProviderDecisions(providerDecisionsFile), hasUI: context.hasUI };
      return new Map(providers.map((provider) => [provider, settleProvider(provider, situation)]));
    };
    const first = await settle();
    if (![...first.values()].some((outcome) => outcome.kind === "ask")) return settledVerdicts(first);
    return await serialize(async () => {
      const latest = await settle();
      const asked = providers.filter((provider) => latest.get(provider)?.kind === "ask");
      if (asked.length === 0) return settledVerdicts(latest);
      const answer = await askPermission(permissionUI(context.ui), {
        title: crossProviderPrompt(
          mainModel ? `${mainModel.provider}/${mainModel.id}` : undefined,
          targets.filter((model) => asked.includes(model.provider)).map((model) => `${model.provider}/${model.id}`),
          asked,
        ),
        subject: `subagents on ${providerList(asked)}`,
        scope: asked,
        narrower: [],
        durations: ALL_DURATIONS,
      });
      const verdicts = settledVerdicts(latest);
      for (const provider of asked) {
        const { verdict, remember, persist } = resolveProviderAnswer(provider, answer);
        verdicts.set(provider, verdict);
        if (remember) sessionProviders = sessionProviders.record(provider, remember);
        if (persist) await updateProviderDecisions(providerDecisionsFile, (decisions) => decisions.record(provider, persist));
      }
      announceSessionGrantsChanged(pi.events);
      return verdicts;
    });
  }
}

// Appends the children's per-model usage to the session and returns what goes on the tool result.
function settleOutcome(
  pi: ExtensionAPI,
  results: readonly SingleResult[],
  destination: UsageDestination,
): Pick<SubagentAccounting, "isError" | "usage"> {
  const { usageRecords, ...outcome } = subagentOutcome(results, destination);
  for (const record of usageRecords) pi.appendUsage(record);
  return outcome;
}

function settledVerdicts(outcomes: ReadonlyMap<string, ProviderOutcome>): Map<string, ProviderVerdict> {
  const verdicts = new Map<string, ProviderVerdict>();
  for (const [provider, outcome] of outcomes) if (outcome.kind !== "ask") verdicts.set(provider, outcome);
  return verdicts;
}

const ModelParameter = Type.Optional(
  Type.String({
    description:
      'Model for this subagent as "provider/id" (a bare id works when unambiguous). Omit to inherit the session model, which is always valid.',
  }),
);

const ThinkingLevelParameter = Type.Optional(
  StringEnum(THINKING_LEVELS, {
    description:
      "Thinking level for this subagent. Omit to inherit the session's level. Lowering it on the inherited model is the cheapest way to scale effort down.",
  }),
);

const TaskItem = Type.Object({
  agent: Type.String({ description: "Name of the agent to invoke" }),
  task: Type.String({ description: "Task to delegate to the agent" }),
  model: ModelParameter,
  thinkingLevel: ThinkingLevelParameter,
  cwd: Type.Optional(Type.String({ description: "Working directory for the agent process" })),
});

const SubagentParameters = Type.Object({
  agent: Type.Optional(Type.String({ description: "Name of the agent to invoke (for single mode)" })),
  task: Type.Optional(Type.String({ description: "Task to delegate (for single mode)" })),
  model: ModelParameter,
  thinkingLevel: ThinkingLevelParameter,
  tasks: Type.Optional(Type.Array(TaskItem, { description: "Array of {agent, task} for parallel execution" })),
  cwd: Type.Optional(Type.String({ description: "Working directory for the agent process (single mode)" })),
  crossProvider: Type.Optional(
    Type.Boolean({
      description:
        "Allow models from a provider outside the session model's family (on a local session: any cloud model) for every task of this call. The user approves each such provider. Only set it when the user explicitly asked for it.",
    }),
  ),
});

async function runSingleAgent(
  defaultCwd: string,
  dispatch: DispatchContext,
  agents: readonly AgentConfig[],
  agentName: string,
  task: string,
  overrides: TaskOverrides,
  cwd: string | undefined,
  signal: AbortSignal | undefined,
  onUpdate: OnUpdateCallback | undefined,
  mode: SubagentDetails["mode"],
): Promise<SingleResult> {
  const agent = agents.find((candidate) => candidate.name === agentName);

  if (!agent) {
    const available = agents.map((candidate) => `"${candidate.name}"`).join(", ") || "none";
    return {
      agent: agentName,
      task,
      exitCode: 1,
      messages: [],
      stderr: `Unknown agent: "${agentName}". Available agents: ${available}.`,
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
      model:
        overrides.model ??
        (dispatch.mainModel ? `${dispatch.mainModel.provider}/${dispatch.mainModel.id}` : undefined),
      thinkingLevel: overrides.thinkingLevel ?? dispatch.thinkingLevel,
    };
  }

  const childArguments: string[] = ["--mode", "json", "-p", "--no-session"];
  const config = resolveTaskConfig(agent, overrides, dispatch);
  if (!config.ok) return policyFailure(agent, task, config.error, config);
  const { model, thinkingLevel } = config;
  if (model) childArguments.push("--model", model);
  if (thinkingLevel) childArguments.push("--thinking", thinkingLevel);

  const { restriction } = dispatch;
  const effectiveTools = effectiveChildTools(agent.tools, restriction?.allowedTools);
  if (restriction && effectiveTools?.length === 0) {
    return policyFailure(
      agent,
      task,
      `${MODE_IDENTITIES[restriction.mode].label} restricts every tool of agent "${agent.name}", so dispatching it would be pointless. ` +
        `Tools currently allowed for subagents: ${[...restriction.allowedTools].sort().join(", ")}.`,
      config,
    );
  }
  if (effectiveTools?.length) childArguments.push("--tools", effectiveTools.join(","));

  let temporaryPromptDirectory: string | undefined;

  const currentResult: SingleResult = {
    agent: agentName,
    task,
    exitCode: RUNNING_EXIT_CODE,
    messages: [],
    stderr: "",
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
    model,
    thinkingLevel,
  };

  const emitUpdate = () => {
    if (onUpdate) {
      onUpdate({
        content: [{ type: "text", text: getFinalOutput(currentResult.messages) || "(running...)" }],
        details: { mode, results: [currentResult] },
      });
    }
  };

  try {
    if (agent.systemPrompt.trim()) {
      const promptPath = await writePromptToTemporaryFile(agent.name, agent.systemPrompt);
      temporaryPromptDirectory = dirname(promptPath);
      childArguments.push("--append-system-prompt", promptPath);
    }

    childArguments.push(`Task: ${task}`);
    let wasAborted = false;

    const environment = childEnvironment(process.env, {
      level: dispatch.level,
      access: agent.subagents,
      restriction: dispatch.restriction,
      pathPolicy: dispatch.pathPolicy,
      temporaryDirectory: dispatch.temporaryDirectory,
    });
    const killScope: KillScope = environment[NESTED_DISPATCH_ENV] === "1" ? "group" : "process";

    const exitCode = await new Promise<number>((resolve) => {
      const invocation = getPiInvocation(childArguments);
      const child = spawn(invocation.command, invocation.args, {
        cwd: cwd ?? defaultCwd,
        shell: false,
        stdio: ["ignore", "pipe", "pipe"],
        env: environment,
        // A child that dispatches subagents gets its own process group, so an abort reaches them too.
        detached: killScope === "group",
      });
      const completedToolCalls = new Set<string>();
      let phase: ChildPhase = "working";
      let exitTimer: NodeJS.Timeout | undefined;
      const processLine = (line: string): void => {
        const event = parseChildEvent(line);
        if (event === undefined) return;

        trackPhase(event);
        const { message: rawMessage } = event;
        const endsMessage = event.type === "message_end" || event.type === "tool_result_end";
        if (!endsMessage || typeof rawMessage !== "object" || rawMessage === null) return;
        // eslint-disable-next-line @typescript-eslint/consistent-type-assertions -- the child is pi in JSON mode, writing its own Message objects
        const message = rawMessage as Message;
        if (message.role === "toolResult" && completedToolCalls.has(message.toolCallId)) return;
        const usage = finalizedMessageUsage(message, completedToolCalls);
        if (message.role === "toolResult") completedToolCalls.add(message.toolCallId);
        currentResult.messages.push(message);
        if (usage) {
          currentResult.usage.input += usage.input || 0;
          currentResult.usage.output += usage.output || 0;
          currentResult.usage.cacheRead += usage.cacheRead || 0;
          currentResult.usage.cacheWrite += usage.cacheWrite || 0;
          currentResult.usage.cost += usage.cost.total || 0;
        }
        if (message.role === "assistant") {
          currentResult.usage.turns++;
          currentResult.usage.contextTokens = message.usage.totalTokens || 0;
          if (!currentResult.model && message.model) currentResult.model = message.model;
          currentResult.stopReason = message.stopReason;
          currentResult.errorMessage = message.errorMessage;
        }
        emitUpdate();
      };

      const trackPhase = (event: ChildEvent): void => {
        const next = phaseAfterEvent(phase, event);
        if (next === phase) return;
        phase = next;
        clearTimeout(exitTimer);
        if (phase === "finished") exitTimer = setTimeout(terminateLingeringChild, EXIT_GRACE_MILLISECONDS);
      };

      const terminateLingeringChild = (): void => {
        currentResult.terminationNote =
          `The subagent finished but its process did not exit within ${EXIT_GRACE_MILLISECONDS / MILLISECONDS_PER_SECOND} s, so it was terminated. Its output is complete; the lingering process points to a handle leak in an extension.`;
        terminateChild();
      };

      const terminateChild = (): void => {
        signalChild(child, "SIGTERM", killScope);
        setTimeout(() => {
          if (child.exitCode === null && child.signalCode === null) signalChild(child, "SIGKILL", killScope);
        }, KILL_GRACE_MILLISECONDS);
      };

      const splitter = createLineSplitter(processLine);
      child.stdout.on("data", (data: Buffer) => splitter.push(data.toString()));

      child.stderr.on("data", (data: Buffer) => {
        currentResult.stderr += data.toString();
      });

      child.on("close", (code, terminationSignal) => {
        splitter.flush();
        clearTimeout(exitTimer);
        if (currentResult.terminationNote) {
          resolve(0);
          return;
        }
        if (code === null) {
          currentResult.stderr += terminationSignal
            ? `Subagent terminated by ${terminationSignal}.`
            : "Subagent terminated without an exit code.";
          resolve(1);
          return;
        }
        resolve(code);
      });

      child.on("error", (error) => {
        currentResult.stderr += `Failed to spawn ${invocation.command}: ${error.message}`;
        resolve(1);
      });

      if (!signal) return;
      const killChild = () => {
        wasAborted = true;
        terminateChild();
      };
      if (signal.aborted) killChild();
      else signal.addEventListener("abort", killChild, { once: true });
    });

    currentResult.exitCode = exitCode;
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition -- killChild sets wasAborted from the abort listener while the child runs
    if (wasAborted) throw new Error("Subagent was aborted");
    return currentResult;
  } finally {
    if (temporaryPromptDirectory) rmSync(temporaryPromptDirectory, { recursive: true, force: true });
  }
}

function signalChild(child: ChildProcess, signal: NodeJS.Signals, scope: KillScope): void {
  if (scope === "group" && child.pid !== undefined) {
    try {
      process.kill(-child.pid, signal);
      return;
    } catch {
      // The group is gone already, or never formed; the child itself may still be alive.
    }
  }
  child.kill(signal);
}

type KillScope = "process" | "group";

type OnUpdateCallback = (partial: AgentToolResult<SubagentDetails>) => void;

interface SubagentDetails {
  mode: "single" | "parallel";
  results: SingleResult[];
}

function resolveTaskConfig(
  agent: AgentConfig,
  overrides: TaskOverrides,
  dispatch: DispatchContext,
): TaskConfig {
  const requestedModel = overrides.model ?? agent.model;
  const fallbackModel =
    requestedModel ?? (dispatch.mainModel ? `${dispatch.mainModel.provider}/${dispatch.mainModel.id}` : undefined);
  const requestedThinkingLevel = overrides.thinkingLevel ?? agent.thinkingLevel;
  const inheritedThinkingLevel = requestedThinkingLevel ?? dispatch.thinkingLevel;
  const resolution = resolveSubagentModel({
    requested: requestedModel,
    mainModel: dispatch.mainModel,
    availableModels: dispatch.availableModels,
    config: dispatch.policyConfig,
    providerVerdicts: dispatch.providerVerdicts,
  });
  if (!resolution.ok) {
    return {
      ok: false,
      error: resolution.error,
      model: fallbackModel,
      thinkingLevel: inheritedThinkingLevel,
    };
  }

  const childModel = resolution.model;
  const model = childModel ? `${childModel.provider}/${childModel.id}` : fallbackModel;
  if (!childModel || !inheritedThinkingLevel) {
    return { ok: true, model, thinkingLevel: inheritedThinkingLevel };
  }

  const supportedLevels = getSupportedThinkingLevels(childModel);
  if (supportedLevels.includes(inheritedThinkingLevel)) {
    return { ok: true, model, thinkingLevel: inheritedThinkingLevel };
  }
  if (requestedThinkingLevel) {
    return {
      ok: false,
      error:
        `Thinking level "${requestedThinkingLevel}" is not supported by ${model}. ` +
        `Supported levels: ${supportedLevels.join(", ")}.`,
      model,
      thinkingLevel: requestedThinkingLevel,
    };
  }
  return {
    ok: true,
    model,
    thinkingLevel: clampThinkingLevel(childModel, inheritedThinkingLevel),
  };
}

interface TaskOverrides {
  model?: string;
  thinkingLevel?: ModelThinkingLevel;
}

// Reused for every dispatch-side policy rejection so failures render with the
// same resolved configuration metadata as successful tasks.
function policyFailure(
  agent: AgentConfig,
  task: string,
  message: string,
  config?: Pick<TaskConfig, "model" | "thinkingLevel">,
): SingleResult {
  return {
    agent: agent.name,
    task,
    exitCode: 1,
    messages: [],
    stderr: message,
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, contextTokens: 0, turns: 0 },
    model: config?.model,
    thinkingLevel: config?.thinkingLevel,
  };
}

type TaskConfig = {
  model?: string;
  thinkingLevel?: ModelThinkingLevel;
} & ({ ok: true } | { ok: false; error: string });

// A nested child forwards the policy it inherited; see forwardedPathPolicy.
async function childPathPolicy(level: DispatchLevel): Promise<string> {
  return forwardedPathPolicy(level) ?? serializeChildPathPolicy(await captureChildPathPolicy());
}

interface DispatchContext {
  mainModel: Model<Api> | undefined;
  thinkingLevel?: ThinkingLevel;
  availableModels: Model<Api>[];
  policyConfig: SubagentModelConfig;
  providerVerdicts: ReadonlyMap<string, ProviderVerdict>;
  restriction: { mode: RestrictedMode; allowedTools: Set<string> } | undefined;
  level: DispatchLevel;
  // Already serialized for the child's environment.
  pathPolicy: string;
  temporaryDirectory: string;
}

function getPiInvocation(childArguments: readonly string[]): { command: string; args: readonly string[] } {
  const currentScript = process.argv.at(1);
  const isBunVirtualScript = currentScript?.startsWith("/$bunfs/root/");
  if (currentScript && !isBunVirtualScript && existsSync(currentScript)) {
    return { command: process.execPath, args: [currentScript, ...childArguments] };
  }

  const execName = basename(process.execPath).toLowerCase();
  const isGenericRuntime = /^(node|bun)(\.exe)?$/.test(execName);
  if (!isGenericRuntime) {
    return { command: process.execPath, args: childArguments };
  }

  return { command: "pi", args: childArguments };
}

async function writePromptToTemporaryFile(agentName: string, prompt: string): Promise<string> {
  const temporaryDirectory = await mkdtemp(join(tmpdir(), "pi-subagent-"));
  const safeName = agentName.replace(/[^\w.-]+/g, "_");
  const filePath = join(temporaryDirectory, `prompt-${safeName}.md`);
  await writeFile(filePath, prompt, { encoding: "utf-8", mode: 0o600 });
  return filePath;
}

function getResultOutput(result: SingleResult): string {
  if (isFailedResult(result)) {
    return failureEvidence({
      errorMessage: result.errorMessage,
      stderr: result.stderr,
      assistantOutput: getFinalOutput(result.messages),
    });
  }
  const output = getFinalOutput(result.messages) || "(no output)";
  if (!result.terminationNote) return output;
  return `${output}\n\n[${result.terminationNote}]`;
}

async function mapWithConcurrencyLimit<TIn, TOut>(
  items: readonly TIn[],
  concurrency: number,
  mapper: (item: TIn, index: number) => Promise<TOut>,
): Promise<TOut[]> {
  const limit = Math.min(concurrency, items.length);
  const results = new Array<TOut>(items.length);
  let nextIndex = 0;
  const workers = new Array(limit).fill(null).map(async () => {
    for (let current = nextIndex++; current < items.length; current = nextIndex++) {
      results[current] = await mapper(items[current], current);
    }
  });
  await Promise.all(workers);
  return results;
}

function renderCollapsedItems(
  items: readonly DisplayItem[],
  limit: number,
  detail: "collapsed" | "expanded",
  theme: Pick<Theme, "fg">,
): string {
  const toShow = items.slice(-limit);
  const skipped = Math.max(0, items.length - limit);
  let text = "";
  if (skipped > 0) text += theme.fg("muted", `... ${skipped} earlier items\n`);
  for (const item of toShow) {
    if (item.type === "text") {
      const preview = detail === "expanded" ? item.text : item.text.split("\n").slice(0, COLLAPSED_TEXT_LINES).join("\n");
      text += `${theme.fg("toolOutput", preview)}\n`;
    } else {
      text += `${theme.fg("muted", "→ ") + formatToolCall(item.name, item.args, theme.fg.bind(theme))}\n`;
    }
  }
  return text.trimEnd();
}

function expandHint(hints: KeybindingHints, theme: Theme): string {
  return `${theme.fg("muted", "(")}${hints.keyHint("app.tools.expand", "to expand")}${theme.fg("muted", ")")}`;
}

// One task in an expanded view: a caller-formatted header, the task text, any tool calls, the
// final markdown output, and usage stats.
function renderTaskSection(
  container: Container,
  header: string,
  item: SingleResult,
  theme: Pick<Theme, "fg">,
  markdownTheme: ReturnType<typeof getMarkdownTheme>,
  durationMs?: number,
): void {
  const displayItems = getDisplayItems(item.messages);
  const finalOutput = getFinalOutput(item.messages);

  container.addChild(new Text(header, 0, 0));
  container.addChild(new Text(theme.fg("muted", "Task: ") + theme.fg("dim", item.task), 0, 0));

  for (const displayItem of displayItems) {
    if (displayItem.type === "toolCall") {
      container.addChild(
        new Text(
          theme.fg("muted", "→ ") + formatToolCall(displayItem.name, displayItem.args, theme.fg.bind(theme)),
          0,
          0,
        ),
      );
    }
  }

  if (finalOutput) {
    container.addChild(new Spacer(1));
    container.addChild(new Markdown(finalOutput.trim(), 0, 0, markdownTheme));
  }

  const footer = formatRunFooter(formatUsageStats(item.usage), durationMs);
  if (footer) container.addChild(new Text(theme.fg("dim", footer), 0, 0));
}

function getFinalOutput(messages: readonly Message[]): string {
  for (let index = messages.length - 1; index >= 0; index--) {
    const message = messages[index];
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "text") return part.text;
      }
    }
  }
  return "";
}

function getDisplayItems(messages: readonly Message[]): DisplayItem[] {
  const items: DisplayItem[] = [];
  for (const message of messages) {
    if (message.role === "assistant") {
      for (const part of message.content) {
        if (part.type === "text") items.push({ type: "text", text: part.text });
        else if (part.type === "toolCall") items.push({ type: "toolCall", name: part.name, args: part.arguments });
      }
    }
  }
  return items;
}

type DisplayItem = { type: "text"; text: string } | { type: "toolCall"; name: string; args: Record<string, unknown> };

function formatToolCall(
  toolName: string,
  toolArguments: Record<string, unknown>,
  themeFg: Theme["fg"],
): string {
  switch (toolName) {
    case "bash": {
      const command = stringArgument(toolArguments, "command") ?? "...";
      const preview = command.length > TASK_PREVIEW_CHARACTERS ? `${command.slice(0, TASK_PREVIEW_CHARACTERS)}...` : command;
      return themeFg("muted", "$ ") + themeFg("toolOutput", preview);
    }
    case "read": {
      const rawPath = stringArgument(toolArguments, "file_path") ?? stringArgument(toolArguments, "path") ?? "...";
      const filePath = shortenPath(rawPath);
      const offset = numberArgument(toolArguments, "offset");
      const limit = numberArgument(toolArguments, "limit");
      let text = themeFg("accent", filePath);
      if (offset !== undefined || limit !== undefined) {
        const startLine = offset ?? 1;
        const endLine = limit !== undefined ? startLine + limit - 1 : "";
        text += themeFg("warning", `:${startLine}${endLine ? `-${endLine}` : ""}`);
      }
      return themeFg("muted", `${toolName} `) + text;
    }
    case "write": {
      const rawPath = stringArgument(toolArguments, "file_path") ?? stringArgument(toolArguments, "path") ?? "...";
      const filePath = shortenPath(rawPath);
      const content = stringArgument(toolArguments, "content") ?? "";
      const lines = content.split("\n").length;
      let text = themeFg("muted", `${toolName} `) + themeFg("accent", filePath);
      if (lines > 1) text += themeFg("dim", ` (${lines} lines)`);
      return text;
    }
    case "edit": {
      const rawPath = stringArgument(toolArguments, "file_path") ?? stringArgument(toolArguments, "path") ?? "...";
      return themeFg("muted", `${toolName} `) + themeFg("accent", shortenPath(rawPath));
    }
    case "ls":
    case "delete": {
      const rawPath = stringArgument(toolArguments, "path") ?? ".";
      return themeFg("muted", `${toolName} `) + themeFg("accent", shortenPath(rawPath));
    }
    case "find": {
      const pattern = stringArgument(toolArguments, "pattern") ?? "*";
      const rawPath = stringArgument(toolArguments, "path") ?? ".";
      return (
        themeFg("muted", `${toolName} `) + themeFg("accent", pattern) + themeFg("dim", ` in ${shortenPath(rawPath)}`)
      );
    }
    case "grep": {
      const pattern = stringArgument(toolArguments, "pattern") ?? "";
      const rawPath = stringArgument(toolArguments, "path") ?? ".";
      return (
        themeFg("muted", `${toolName} `) +
        themeFg("accent", `/${pattern}/`) +
        themeFg("dim", ` in ${shortenPath(rawPath)}`)
      );
    }
    case "subagent": {
      const tasks = toolArguments.tasks;
      if (Array.isArray(tasks)) return themeFg("muted", `${toolName} `) + themeFg("accent", `parallel (${tasks.length} tasks)`);
      const agentName = stringArgument(toolArguments, "agent") ?? "...";
      const task = stringArgument(toolArguments, "task") ?? "";
      const preview = task.length > TASK_PREVIEW_CHARACTERS ? `${task.slice(0, TASK_PREVIEW_CHARACTERS)}...` : task;
      return themeFg("muted", `${toolName} `) + themeFg("accent", agentName) + themeFg("dim", ` ${preview}`);
    }
    default: {
      const argumentsText = JSON.stringify(toolArguments);
      const preview = argumentsText.length > ARGUMENTS_PREVIEW_CHARACTERS ? `${argumentsText.slice(0, ARGUMENTS_PREVIEW_CHARACTERS)}...` : argumentsText;
      return themeFg("accent", toolName) + themeFg("dim", ` ${preview}`);
    }
  }
}

function aggregateUsage(results: readonly SingleResult[]): Omit<UsageStats, "contextTokens"> {
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cost: 0, turns: 0 };
  for (const result of results) {
    total.input += result.usage.input;
    total.output += result.usage.output;
    total.cacheRead += result.usage.cacheRead;
    total.cacheWrite += result.usage.cacheWrite;
    total.cost += result.usage.cost;
    total.turns += result.usage.turns;
  }
  return total;
}

interface SingleResult {
  agent: string;
  task: string;
  exitCode: number;
  messages: Message[];
  stderr: string;
  usage: UsageStats;
  model?: string;
  thinkingLevel?: ModelThinkingLevel;
  stopReason?: string;
  errorMessage?: string;
  // Set when the child did not exit on its own after finishing and the watchdog terminated it.
  terminationNote?: string;
}

interface UsageStats {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens: number;
  turns: number;
}

function formatAgentConfig(
  model: string | undefined,
  thinkingLevel: ModelThinkingLevel | undefined,
  fallback: "inherit" | "unresolved",
  theme: Pick<Theme, "fg">,
): string {
  return theme.fg("dim", ` [model: ${model ?? fallback} · thinking: ${thinkingLevel ?? fallback}]`);
}

function formatUsageStats(usage: {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  cost: number;
  contextTokens?: number;
  turns?: number;
}): string {
  const parts: string[] = [];
  if (usage.turns) parts.push(`${usage.turns} turn${usage.turns > 1 ? "s" : ""}`);
  if (usage.input) parts.push(`↑${formatTokens(usage.input)}`);
  if (usage.output) parts.push(`↓${formatTokens(usage.output)}`);
  if (usage.cacheRead) parts.push(`R${formatTokens(usage.cacheRead)}`);
  if (usage.cacheWrite) parts.push(`W${formatTokens(usage.cacheWrite)}`);
  if (usage.cost) parts.push(`$${usage.cost.toFixed(COST_DECIMALS)}`);
  if (usage.contextTokens && usage.contextTokens > 0) {
    parts.push(`ctx:${formatTokens(usage.contextTokens)}`);
  }
  return parts.join(" ");
}

// One dim footer line per result: usage stats, then the recorded run time once the tool has finished.
function formatRunFooter(usageText: string, durationMs: number | undefined): string {
  const parts = [usageText, durationMs === undefined ? "" : `took ${formatDuration(durationMs)}`].filter(Boolean);
  return parts.join(" · ");
}

function formatTokens(count: number): string {
  if (count < THOUSAND) return count.toString();
  if (count < ONE_DECIMAL_LIMIT) return `${(count / THOUSAND).toFixed(1)}k`;
  if (count < MILLION) return `${Math.round(count / THOUSAND)}k`;
  return `${(count / MILLION).toFixed(1)}M`;
}

function registerChildRestrictions(pi: ExtensionAPI): void {
  const allowedList = process.env[ALLOWED_TOOLS_ENV];
  if (allowedList === undefined) return;

  const restrictingMode = Object.values(MODE_IDENTITIES).find(({ mode }) => mode === process.env[RESTRICTING_MODE_ENV]);
  const modeName = restrictingMode?.label.toLowerCase() ?? "a restricted mode";
  const allowedTools = new Set(allowedList.split(",").filter(Boolean));
  // sandboxStatus() is read inside the handlers, not here, because extension load order is not guaranteed.
  pi.on("tool_call", async (event) => {
    const verdict = childToolVerdict(event.toolName, allowedTools, sandboxStatus());
    if (verdict === ChildToolVerdict.Allowed) return;
    if (verdict === ChildToolVerdict.NoSandbox) {
      return {
        block: true,
        reason:
          `bash is unavailable: the dispatching session is in ${modeName}, which only allows sandboxed bash, and the sandbox is not active in this subagent. Do not retry it.`,
      };
    }
    // The allowlist covers tools this agent may not even have; only name the usable ones.
    const usableTools = pi.getActiveTools().filter((name) => allowedTools.has(name));
    return {
      block: true,
      reason:
        `${event.toolName} is unavailable: the dispatching session is in ${modeName}, which restricts subagents to read-only tools. ` +
        `Do not retry it. Tools you can use: ${usableTools.sort().join(", ")}.`,
    };
  });

  // The child gets no agent-mode message, so tell it what the read-only repository means for jj.
  if (!allowedTools.has("bash")) return;
  pi.on("before_agent_start", (event) => {
    event.systemPromptOptions.sections.restrictions = `The dispatching session is in ${modeName}. ${READ_ONLY_JJ_NOTE}`;
  });
}

async function persistedModeDecisions(mode: RestrictedMode): Promise<PersistedModeDecisions> {
  const { alwaysAllowed, alwaysDenied } = await readPersistedDecisions(mode).catch(() => ({ alwaysAllowed: [], alwaysDenied: [] }));
  return { alwaysAllowed, alwaysDenied: alwaysDenied.map((denial) => denial.name) };
}

function parseChildEvent(line: string): ChildEvent | undefined {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return undefined;
  }
  if (!isRecord(parsed)) return undefined;
  return { type: typeof parsed.type === "string" ? parsed.type : undefined, willRetry: parsed.willRetry, message: parsed.message };
}

interface ChildEvent {
  type: string | undefined;
  willRetry: unknown;
  message: unknown;
}

function stringArgument(toolArguments: Record<string, unknown>, name: string): string | undefined {
  const value = toolArguments[name];
  return typeof value === "string" ? nonEmpty(value) : undefined;
}

function numberArgument(toolArguments: Record<string, unknown>, name: string): number | undefined {
  const value = toolArguments[name];
  return typeof value === "number" ? value : undefined;
}
