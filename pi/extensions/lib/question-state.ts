// The answer flow of the question tool without any pi UI: question-widget.ts maps keys onto these
// methods and renders the state they return.

export class QuestionState {
  readonly options: readonly QuestionOption[];
  readonly selection: SelectionMode;
  readonly freeform: FreeformPolicy;
  readonly highlighted: number;
  readonly checked: ReadonlySet<number>;
  readonly entry: QuestionEntry;

  constructor(
    options: readonly QuestionOption[],
    selection: SelectionMode,
    freeform: FreeformPolicy,
    highlighted: number,
    checked: ReadonlySet<number>,
    entry: QuestionEntry,
  ) {
    this.options = options;
    this.selection = selection;
    this.freeform = freeform;
    this.highlighted = highlighted;
    this.checked = checked;
    this.entry = entry;
  }

  // A question without options starts in the text field, since there is nothing to pick.
  static open(options: readonly QuestionOption[], selection: SelectionMode, freeform: FreeformPolicy): QuestionState {
    return new QuestionState(options, selection, freeform, 0, new Set(), options.length === 0 ? "typing" : "list");
  }

  rows(): readonly QuestionRow[] {
    const optionRows = this.options.map(
      (option, index): QuestionRow => ({ kind: "option", option, checked: this.checked.has(index) }),
    );
    return this.freeform === "allowed" ? [...optionRows, { kind: "freeform" }] : optionRows;
  }

  // Up and down stop at the ends instead of wrapping around, like selectWithDefault.
  moveUp(): QuestionState {
    return this.#withHighlighted(Math.max(0, this.highlighted - 1));
  }

  moveDown(): QuestionState {
    return this.#withHighlighted(Math.min(this.rows().length - 1, this.highlighted + 1));
  }

  // Only option rows of a multi-select question can be checked.
  toggle(): QuestionState {
    if (this.selection === "single" || this.highlighted >= this.options.length) return this;
    const checked = new Set(this.checked);
    if (!checked.delete(this.highlighted)) checked.add(this.highlighted);
    return new QuestionState(this.options, this.selection, this.freeform, this.highlighted, checked, this.entry);
  }

  confirm(): QuestionStep {
    if (this.highlighted >= this.options.length) return { kind: "continue", state: this.#withEntry("typing") };
    if (this.selection === "single") {
      return { kind: "answered", answer: { kind: "selection", selections: [this.options[this.highlighted].title] } };
    }
    if (this.checked.size === 0) return { kind: "continue", state: this };
    return { kind: "answered", answer: { kind: "selection", selections: this.#checkedTitles() } };
  }

  submitText(text: string): QuestionStep {
    const trimmed = text.trim();
    if (trimmed === "") return { kind: "continue", state: this };
    const selections = this.#checkedTitles();
    if (selections.length === 0) return { kind: "answered", answer: { kind: "freeform", text: trimmed } };
    return { kind: "answered", answer: { kind: "selection-and-text", selections, text: trimmed } };
  }

  // Escape in the text field returns to the options, or cancels a question that has none.
  leaveText(): QuestionStep {
    if (this.options.length === 0) return { kind: "cancelled" };
    return { kind: "continue", state: this.#withEntry("list") };
  }

  // The rows to draw when only maxVisible fit, keeping the highlighted row near the middle.
  window(maxVisible: number): RowWindow {
    const count = this.rows().length;
    const visible = Math.min(count, maxVisible);
    const start = Math.max(0, Math.min(this.highlighted - Math.floor(visible / 2), count - visible));
    return { start, end: start + visible };
  }

  #withHighlighted(highlighted: number): QuestionState {
    return new QuestionState(this.options, this.selection, this.freeform, highlighted, this.checked, this.entry);
  }

  #withEntry(entry: QuestionEntry): QuestionState {
    return new QuestionState(this.options, this.selection, this.freeform, this.highlighted, this.checked, entry);
  }

  // Titles in option order, not in the order they were checked.
  #checkedTitles(): string[] {
    return this.options.filter((_option, index) => this.checked.has(index)).map(({ title }) => title);
  }
}

export function describeAnswer(answer: QuestionAnswer): string {
  switch (answer.kind) {
    case "selection":
      return answer.selections.join(", ");
    case "selection-and-text":
      return `${answer.selections.join(", ")}; and wrote: ${answer.text}`;
    case "freeform":
      return answer.text;
  }
}

export type QuestionStep = { kind: "continue"; state: QuestionState } | QuestionEnd;

export type QuestionEnd = { kind: "answered"; answer: QuestionAnswer } | { kind: "cancelled" };

export type QuestionAnswer =
  | { kind: "selection"; selections: string[] }
  | { kind: "selection-and-text"; selections: string[]; text: string }
  | { kind: "freeform"; text: string };

export type QuestionRow = { kind: "option"; option: QuestionOption; checked: boolean } | { kind: "freeform" };

export interface QuestionOption {
  title: string;
  description?: string;
}

export type SelectionMode = "single" | "multiple";
export type FreeformPolicy = "allowed" | "forbidden";
export type QuestionEntry = "list" | "typing";

export interface RowWindow {
  start: number;
  end: number;
}
