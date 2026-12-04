import type { ExtensionUIContext, Theme } from "@earendil-works/pi-coding-agent";
import { DynamicBorder, keyText } from "@earendil-works/pi-coding-agent";
import { Input, truncateToWidth, visibleWidth, wrapTextWithAnsi } from "@earendil-works/pi-tui";
import type { Component, Focusable, KeybindingsManager, TUI } from "@earendil-works/pi-tui";
import type { QuestionEnd, QuestionRow, QuestionState, QuestionStep } from "./question-state.ts";
import { detailsHeight, detailsLines } from "./select-details.ts";
import type { TextMeasure } from "./select-details.ts";
import { MINIMUM_VISIBLE_ROWS } from "./select-with-default.ts";

const measure: TextMeasure = { width: visibleWidth, wrap: wrapTextWithAnsi };

// Widgets are keyed by name, so a second widget with this key would replace the question.
const WIDGET_KEY = "question";
const FREEFORM_LABEL = "✏️  Type custom response...";
// Rows the editor and footer need below the widget, so a long option list cannot push the editor off screen.
const EDITOR_RESERVE_ROWS = 8;
// The two borders, the spacers around the heading and above the hints, the hint line and the scroll position line.
const WIDGET_CHROME_ROWS = 7;
// "[x] " in front of every option of a multi-select question.
const CHECKBOX_COLUMNS = 4;
// " › " in front of the highlighted row, blanks in front of the others.
const ROW_PREFIX_COLUMNS = 3;
// A label stops one column before the right edge, like the rows of selectWithDefault.
const ROW_RIGHT_MARGIN = 1;
// The heading, the details pane and the text field are indented by one column.
const INDENT = " ";

// Shows the question as a widget above the editor, so the editor stays usable for steering messages.
export async function askInWidget(
  ui: ExtensionUIContext,
  heading: QuestionHeading,
  initial: QuestionState,
  signal: AbortSignal | undefined,
): Promise<QuestionEnd> {
  if (signal?.aborted) return { kind: "cancelled" };
  // The overlay is never drawn. It makes pi treat the question like ui.select(): notify-ask.ts gets
  // ui_prompt_start, and the terminal gets the blocked program status (OSC 7501) until done(). The
  // question itself is a widget above the editor.
  return await ui.custom<QuestionEnd>(
    (tui, theme, keybindings, done) => {
      const editor = focusedComponent(tui);
      const widget = new QuestionWidget(heading, initial, tui, theme, keybindings, (end) => {
        finish(end);
      });
      const stopListening = ui.onTerminalInput((data) => switchFocus(data, tui, keybindings, widget, editor));
      const onAbort = (): void => {
        finish({ kind: "cancelled" });
      };
      const finish = (end: QuestionEnd): void => {
        signal?.removeEventListener("abort", onAbort);
        stopListening();
        const widgetHadFocus = focusedComponent(tui) === widget;
        ui.setWidget(WIDGET_KEY, undefined);
        if (widgetHadFocus) tui.setFocus(editor);
        done(end);
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      ui.setWidget(WIDGET_KEY, () => widget);
      tui.setFocus(widget);
      return new InvisibleAnchor();
    },
    {
      overlay: true,
      overlayOptions: { nonCapturing: true, visible: () => false },
      blocked: { kind: "question", message: heading.question },
    },
  );
}

// Tab moves focus between the question and the editor. The editor keeps Tab while its autocomplete
// list is open, so accepting a suggestion still works.
function switchFocus(
  data: string,
  tui: TUI,
  keybindings: KeybindingsManager,
  widget: Component,
  editor: Component | null,
): { consume: boolean } | undefined {
  if (!keybindings.matches(data, "tui.input.tab") || editor === null) return undefined;
  const focused = focusedComponent(tui);
  if (focused === widget) return moveFocus(tui, editor);
  if (focused !== editor || showsAutocomplete(editor)) return undefined;
  return moveFocus(tui, widget);
}

// pi's TUI interface does not declare getFocusedComponent, but its implementation has it. The widget
// cannot work without it: it has to hand focus back to whatever had it before.
function focusedComponent(tui: TUI): Component | null {
  if (!hasFocusedComponent(tui)) {
    throw new Error("The question widget needs TUI.getFocusedComponent(), which this pi version does not provide.");
  }
  return tui.getFocusedComponent();
}

function hasFocusedComponent(tui: TUI): tui is TUI & FocusAware {
  return "getFocusedComponent" in tui && typeof tui.getFocusedComponent === "function";
}

interface FocusAware {
  getFocusedComponent(): Component | null;
}

function moveFocus(tui: TUI, target: Component): { consume: boolean } {
  tui.setFocus(target);
  tui.requestRender();
  return { consume: true };
}

// Custom editors (setEditorComponent) are not guaranteed to extend pi-tui's Editor, and instanceof
// is unreliable across module copies.
function showsAutocomplete(component: Component): boolean {
  return hasAutocomplete(component) && component.isShowingAutocomplete();
}

function hasAutocomplete(component: Component): component is Component & AutocompleteAware {
  return "isShowingAutocomplete" in component && typeof component.isShowingAutocomplete === "function";
}

interface AutocompleteAware {
  isShowingAutocomplete(): boolean;
}

class InvisibleAnchor implements Component {
  render(): string[] {
    return [];
  }

  invalidate(): void {}
}

class QuestionWidget implements Component, Focusable {
  focused = false;
  #state: QuestionState;
  readonly #heading: QuestionHeading;
  readonly #tui: TUI;
  readonly #theme: Theme;
  readonly #keybindings: KeybindingsManager;
  readonly #finish: (end: QuestionEnd) => void;
  readonly #input = new Input({ prompt: "> ", placeholder: "Type your answer..." });

  constructor(
    heading: QuestionHeading,
    state: QuestionState,
    tui: TUI,
    theme: Theme,
    keybindings: KeybindingsManager,
    finish: (end: QuestionEnd) => void,
  ) {
    this.#heading = heading;
    this.#state = state;
    this.#tui = tui;
    this.#theme = theme;
    this.#keybindings = keybindings;
    this.#finish = finish;
    this.#input.onSubmit = (value) => {
      this.#apply(this.#state.submitText(value));
    };
    this.#input.onEscape = () => {
      this.#apply(this.#state.leaveText());
    };
  }

  handleInput(data: string): void {
    if (this.#state.entry === "typing") {
      this.#input.handleInput(data);
      this.#tui.requestRender();
      return;
    }
    this.#handleListInput(data);
  }

  render(width: number): string[] {
    const theme = this.#theme;
    const state = this.#state;
    const focused = this.focused;
    const multiple = state.selection === "multiple";
    const border = new DynamicBorder((text) => theme.fg(focused ? "borderAccent" : "borderMuted", text));

    const heading = this.#headingLines(width);
    const labels = this.#labels();
    const paneWidth = width - (multiple ? CHECKBOX_COLUMNS : 0);
    const paneHeight = detailsHeight(labels, paneWidth, measure);
    const paneRows = paneHeight > 0 ? paneHeight + 1 : 0;
    const typingRows = state.entry === "typing" ? 2 : 0;
    const maxVisible = Math.max(
      MINIMUM_VISIBLE_ROWS,
      this.#tui.terminal.rows -
        EDITOR_RESERVE_ROWS -
        WIDGET_CHROME_ROWS -
        heading.length -
        paneRows -
        typingRows,
    );
    const window = state.window(maxVisible);
    const rowCount = state.rows().length;

    const lines = [...border.render(width), "", ...heading, ""];
    lines.push(...this.#rowLines(labels, window.start, window.end, width));
    if (window.end - window.start < rowCount) {
      lines.push(theme.fg("muted", `${" ".repeat(ROW_PREFIX_COLUMNS)}(${state.highlighted + 1}/${rowCount})`));
    }
    const details = detailsLines(labels, state.highlighted, paneWidth, measure);
    if (details.length > 0) lines.push("", ...details.map((line) => `${INDENT}${theme.fg("text", line)}`));
    if (state.entry === "typing") {
      this.#input.focused = focused;
      lines.push("", ...this.#input.render(width - INDENT.length).map((line) => `${INDENT}${line}`));
    }
    lines.push("", this.#hints(), ...border.render(width));
    return lines;
  }

  invalidate(): void {
    this.#input.invalidate();
  }

  #handleListInput(data: string): void {
    const keybindings = this.#keybindings;
    if (keybindings.matches(data, "tui.select.up") || data === "k") {
      this.#update(this.#state.moveUp());
      return;
    }
    if (keybindings.matches(data, "tui.select.down") || data === "j") {
      this.#update(this.#state.moveDown());
      return;
    }
    if (data === " ") {
      this.#update(this.#state.toggle());
      return;
    }
    if (keybindings.matches(data, "tui.select.confirm") || data === "\n") {
      this.#apply(this.#state.confirm());
      return;
    }
    if (keybindings.matches(data, "tui.select.cancel")) {
      this.#finish({ kind: "cancelled" });
    }
  }

  #apply(step: QuestionStep): void {
    if (step.kind === "continue") {
      this.#update(step.state);
      return;
    }
    this.#finish(step);
  }

  #update(state: QuestionState): void {
    this.#state = state;
    this.#tui.requestRender();
  }

  #headingLines(width: number): string[] {
    const theme = this.#theme;
    const textWidth = width - INDENT.length - ROW_RIGHT_MARGIN;
    const question = wrapTextWithAnsi(this.#heading.question, textWidth).map(
      (line) => `${INDENT}${theme.fg(this.focused ? "accent" : "muted", theme.bold(line))}`,
    );
    if (this.#heading.context === undefined) return question;
    const context = wrapTextWithAnsi(this.#heading.context, textWidth).map(
      (line) => `${INDENT}${theme.fg("muted", line)}`,
    );
    return [...question, "", ...context];
  }

  #labels(): string[] {
    return this.#state.rows().map(rowLabel);
  }

  #rowLines(labels: readonly string[], start: number, end: number, width: number): string[] {
    const theme = this.#theme;
    const state = this.#state;
    const multiple = state.selection === "multiple";
    const rows = state.rows();
    const lines: string[] = [];
    for (let index = start; index < end; index++) {
      const row = rows[index];
      const highlighted = index === state.highlighted;
      const prefix = `${highlighted ? " › " : "   "}${multiple ? checkbox(row) : ""}`;
      const label = truncateToWidth(labels[index], width - visibleWidth(prefix) - ROW_RIGHT_MARGIN, "…");
      const color = highlighted && this.focused ? "accent" : "text";
      lines.push(theme.fg(color, `${prefix}${label}`));
    }
    return lines;
  }

  #hints(): string {
    const theme = this.#theme;
    const line = this.#hintItems()
      .map(({ keys, description }) => theme.fg("dim", keys) + theme.fg("muted", ` ${description}`))
      .join("  ");
    return `${INDENT}${line}`;
  }

  #hintItems(): HintItem[] {
    const state = this.#state;
    const tab = keyText("tui.input.tab");
    const cancel = { keys: keyText("tui.select.cancel"), description: "cancel" };
    const confirm = keyText("tui.select.confirm");
    if (!this.focused) return [{ keys: tab, description: "back to the question" }];
    const toEditor = { keys: tab, description: "editor" };
    if (state.entry === "typing") {
      const back = { keys: cancel.keys, description: state.options.length === 0 ? "cancel" : "back to options" };
      return [{ keys: confirm, description: "submit" }, back, toEditor];
    }
    const navigate = { keys: "↑↓", description: "navigate" };
    if (state.selection === "single") return [navigate, { keys: confirm, description: "select" }, cancel, toEditor];
    const confirmDescription = state.checked.size === 0 ? "confirm (check an option first)" : "confirm";
    return [navigate, { keys: "space", description: "check" }, { keys: confirm, description: confirmDescription }, cancel, toEditor];
  }
}

interface HintItem {
  keys: string;
  description: string;
}

function rowLabel(row: QuestionRow): string {
  if (row.kind === "freeform") return FREEFORM_LABEL;
  const { title, description } = row.option;
  return description ? `${title} — ${description}` : title;
}

function checkbox(row: QuestionRow): string {
  if (row.kind === "freeform") return " ".repeat(CHECKBOX_COLUMNS);
  return row.checked ? "[x] " : "[ ] ";
}

export interface QuestionHeading {
  question: string;
  context: string | undefined;
}
