import type { AgentToolResult, ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { Text } from "@earendil-works/pi-tui";
import { Type } from "typebox";
import { registerToolWithGuidelines } from "./lib/register-tool.ts";
import { describeAnswer, QuestionState } from "./lib/question-state.ts";
import type { QuestionAnswer, QuestionOption } from "./lib/question-state.ts";
import { askInWidget } from "./lib/question-widget.ts";
import { isRecord, nonEmpty, stringProperty } from "./lib/untyped.ts";

export default function (pi: ExtensionAPI): void {
  registerToolWithGuidelines(pi, {
    name: "question",
    exposure: "model-only",
    label: "Question",
    // The MCP bridge drops descriptions from optional and nested parameters (it does
    // forward the nested structure itself), so the flag defaults only survive in here.
    description:
      "Ask the user a question with optional multiple-choice answers. Use this to gather information interactively. " +
      "Set allowMultiple to true to let the user pick several options (default false), or allowFreeform to false to require one of the listed options (default true).",
    promptSnippet:
      "Ask the user one focused question with optional multiple-choice answers to gather information interactively",
    promptGuidelines: [
      "Before calling question, gather context with tools and pass a short summary via the context field.",
      "Use question when the user's intent is ambiguous, when a decision requires explicit user input, or when multiple valid options exist.",
      "Ask exactly one focused question per question call.",
    ],
    // Flips the whole tool batch out of parallel mode, but calls the model emitted
    // before this one still run first. Prevents concurrency, not ordering.
    executionMode: "sequential",
    parameters: Type.Object({
      question: Type.String({ description: "The question to ask the user" }),
      context: Type.Optional(
        Type.String({
          description:
            "Relevant context to show before the question (summary of findings)",
        }),
      ),
      options: Type.Optional(
        Type.Array(
          // Flat object rather than a union: several providers strip union item
          // schemas, leaving the model to guess the shape.
          Type.Object({
            title: Type.String({ description: "Short title for this option" }),
            description: Type.Optional(
              Type.String({
                description: "Longer description explaining this option",
              }),
            ),
          }),
          { description: "List of options for the user to choose from" },
        ),
      ),
      allowFreeform: Type.Optional(
        Type.Boolean({
          description: "Add a freeform text option. Default: true",
        }),
      ),
      allowMultiple: Type.Optional(
        Type.Boolean({
          description: "Allow selecting multiple options. Default: false",
        }),
      ),
    }),

    async execute(_toolCallId, parameters, signal, _onUpdate, context): Promise<AgentToolResult<QuestionDetails>> {
      const {
        question,
        context: contextText,
        options: rawOptions = [],
        allowFreeform = true,
        allowMultiple = false,
      } = parameters;
      const normalizedContext = nonEmpty(contextText?.trim());
      const options = rawOptions
        .map(coerceOption)
        .filter((option) => option !== undefined);

      // Tool details are stored as JSON, so a missing response is null.
      const result = (text: string, response: QuestionAnswer | null, error?: string): AgentToolResult<QuestionDetails> => ({
        content: [{ type: "text", text }],
        details: {
          question,
          context: normalizedContext,
          options,
          response,
          ...(error ? { error } : {}),
        },
      });
      const cancelled = (text: string): AgentToolResult<QuestionDetails> => result(text, null);
      const failure = (error: string): AgentToolResult<QuestionDetails> => result(error, null, error);

      if (signal?.aborted) return cancelled("Cancelled");

      if (rawOptions.length > 0 && options.length === 0) {
        return failure(
          `All ${rawOptions.length} option(s) were malformed, so nothing could be shown to the user. Each option needs a "title" that is not empty or whitespace-only, plus an optional "description". Call question again with corrected options.`,
        );
      }

      if (options.length === 0 && !allowFreeform) {
        return failure(
          "allowFreeform is false but no options were given, leaving the user nothing to pick. Call question again with at least one option, or allow freeform answers.",
        );
      }

      if (!context.hasUI) {
        const prompt = buildPrompt(question, normalizedContext);
        const optionText =
          options.length > 0
            ? `\n\nOptions:\n${formatOptionList(options)}`
            : "";
        const freeformHint = allowFreeform
          ? "\n\nYou may also answer freely."
          : "";
        return cancelled(
          `Interactive UI is unavailable. Please answer directly:\n\n${prompt}${optionText}${freeformHint}`,
        );
      }

      const state = QuestionState.open(
        options,
        allowMultiple ? "multiple" : "single",
        allowFreeform ? "allowed" : "forbidden",
      );
      const end = await askInWidget(context.ui, { question, context: normalizedContext }, state, signal);
      if (end.kind === "cancelled") return cancelled("User cancelled the question");
      return result(`User answered: ${describeAnswer(end.answer)}`, end.answer);
    },

    renderCall(toolArguments, theme) {
      const rawOptions = Array.isArray(toolArguments.options) ? toolArguments.options : [];
      let text = theme.fg("toolTitle", theme.bold("question "));
      text += theme.fg("muted", stringProperty(toolArguments, "question") ?? "");
      if (rawOptions.length > 0) {
        const titles = rawOptions.map(
          (option: unknown) => coerceOption(option)?.title ?? "<invalid>",
        );
        text +=
          "\n" +
          theme.fg(
            "dim",
            `  ${rawOptions.length} option(s): ${titles.join(", ")}`,
          );
      }
      if (toolArguments.allowMultiple) {
        text += theme.fg("dim", " [multi-select]");
      }
      return new Text(text, 0, 0);
    },

    renderResult(result, renderOptions, theme) {
      // Stored sessions can hold details from older versions, so read them without trusting their type.
      const details: unknown = result.details;
      const fields = isRecord(details) ? details : {};

      if (renderOptions.isPartial) {
        return new Text(theme.fg("muted", "Waiting for your answer..."), 0, 0);
      }
      const error = stringProperty(fields, "error");
      if (error) {
        return new Text(theme.fg("error", `✗ ${error}`), 0, 0);
      }
      const response = parseResponse(fields.response);
      if (!response) {
        return new Text(theme.fg("warning", "Cancelled"), 0, 0);
      }

      let text = theme.fg("success", "✓ ");
      if (response.kind === "freeform") {
        text += theme.fg("muted", "(wrote) ");
      }
      text += theme.fg("accent", describeAnswer(response));

      if (renderOptions.expanded) {
        text += "\n" + theme.fg("dim", `Q: ${stringProperty(fields, "question") ?? ""}`);
        const contextText = stringProperty(fields, "context");
        if (contextText) {
          text += "\n" + theme.fg("dim", contextText);
        }
      }
      return new Text(text, 0, 0);
    },
  });
}

function parseResponse(value: unknown): QuestionAnswer | undefined {
  if (!isRecord(value)) return undefined;
  if (value.kind === "freeform" && typeof value.text === "string") return { kind: "freeform", text: value.text };
  if (!Array.isArray(value.selections)) return undefined;
  const unknownSelections: unknown[] = value.selections;
  const selections = unknownSelections.filter((selection) => typeof selection === "string");
  if (value.kind === "selection") return { kind: "selection", selections };
  if (value.kind === "selection-and-text" && typeof value.text === "string") {
    return { kind: "selection-and-text", selections, text: value.text };
  }
  return undefined;
}

interface QuestionDetails {
  question: string;
  context?: string;
  options: QuestionOption[];
  // null when the user cancelled or the question failed.
  response: QuestionAnswer | null;
  error?: string;
}

function buildPrompt(question: string, context: string | undefined): string {
  return context ? `${question}\n\nContext:\n${context}` : question;
}

function formatOptionList(options: readonly QuestionOption[]): string {
  return options
    .map(
      ({ title, description }, index) =>
        `${index + 1}. ${title}${description ? ` — ${description}` : ""}`,
    )
    .join("\n");
}

function coerceOption(option: unknown): QuestionOption | undefined {
  // renderCall feeds this partially-streamed, unvalidated arguments, so bare strings and
  // missing fields arrive here even though the parameter schema forbids them.
  if (typeof option === "string") {
    const title = option.trim();
    return title ? { title } : undefined;
  }
  if (!isRecord(option)) return undefined;
  const { title, description } = option;
  if (typeof title !== "string" || !title.trim()) return undefined;
  const trimmedDescription = typeof description === "string" ? description.trim() : undefined;
  return trimmedDescription ? { title: title.trim(), description: trimmedDescription } : { title: title.trim() };
}
