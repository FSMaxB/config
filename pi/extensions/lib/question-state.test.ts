import assert from "node:assert/strict";
import { test } from "node:test";
import { describeAnswer, QuestionState } from "./question-state.ts";
import type { QuestionAnswer, QuestionOption, QuestionStep } from "./question-state.ts";

const options: QuestionOption[] = [{ title: "A" }, { title: "B" }, { title: "C" }];

test("single select answers with the highlighted option", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed");
  const expected: QuestionAnswer = { kind: "selection", selections: ["B"] };

  // act
  const step = state.moveDown().confirm();

  // assert
  assert.deepEqual(answerOf(step), expected);
});

test("moveDown stops at the freeform row", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed");
  const freeformRow = 3;

  // act
  const moved = state.moveDown().moveDown().moveDown().moveDown();

  // assert
  assert.equal(moved.highlighted, freeformRow);
});

test("confirm on the freeform row opens the text field", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed").moveDown().moveDown().moveDown();

  // act
  const step = state.confirm();

  // assert
  assert.equal(stateOf(step).entry, "typing");
});

test("multi select with nothing checked does not answer on confirm", () => {
  // arrange
  const state = QuestionState.open(options, "multiple", "allowed");

  // act
  const step = state.confirm();

  // assert
  assert.equal(answerOf(step), undefined);
  assert.equal(stateOf(step).entry, "list");
});

test("multi select answers in option order", () => {
  // arrange
  const state = QuestionState.open(options, "multiple", "allowed");
  const expected: QuestionAnswer = { kind: "selection", selections: ["A", "C"] };

  // act
  const step = state.moveDown().moveDown().toggle().moveUp().moveUp().toggle().confirm();

  // assert
  assert.deepEqual(answerOf(step), expected);
});

test("toggle twice leaves the option unchecked", () => {
  // arrange
  const state = QuestionState.open(options, "multiple", "allowed");

  // act
  const toggled = state.toggle().toggle();

  // assert
  assert.equal(toggled.checked.size, 0);
});

test("toggle checks nothing in a single select question", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed");

  // act
  const toggled = state.toggle();

  // assert
  assert.equal(toggled.checked.size, 0);
});

test("submitText with a checked option answers with both", () => {
  // arrange
  const state = QuestionState.open(options, "multiple", "allowed").toggle();
  const expected: QuestionAnswer = { kind: "selection-and-text", selections: ["A"], text: "note" };

  // act
  const step = state.submitText("  note ");

  // assert
  assert.deepEqual(answerOf(step), expected);
});

test("submitText without a checked option answers with the text", () => {
  // arrange
  const state = QuestionState.open(options, "multiple", "allowed");
  const expected: QuestionAnswer = { kind: "freeform", text: "text" };

  // act
  const step = state.submitText("text");

  // assert
  assert.deepEqual(answerOf(step), expected);
});

test("submitText ignores blank text", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed");

  // act
  const step = state.submitText("   ");

  // assert
  assert.equal(answerOf(step), undefined);
});

test("a question without options starts typing and cancels on leaveText", () => {
  // arrange
  const state = QuestionState.open([], "single", "allowed");

  // act
  const step = state.leaveText();

  // assert
  assert.equal(state.entry, "typing");
  assert.deepEqual(step, { kind: "cancelled" });
});

test("leaveText returns to the list when there are options", () => {
  // arrange
  const state = QuestionState.open(options, "single", "allowed").moveDown().moveDown().moveDown();
  const typing = stateOf(state.confirm());

  // act
  const step = typing.leaveText();

  // assert
  assert.equal(stateOf(step).entry, "list");
});

test("window keeps the highlighted row visible at the end of a long list", () => {
  // arrange
  const many = Array.from({ length: 10 }, (_unused, index) => ({ title: `option ${index}` }));
  const state = QuestionState.open(many, "single", "forbidden");
  const expected = { start: 7, end: 10 };

  // act
  let moved = state;
  for (let step = 0; step < 9; step++) moved = moved.moveDown();
  const window = moved.window(3);

  // assert
  assert.deepEqual(window, expected);
});

test("describeAnswer joins selections and text", () => {
  // arrange
  const answer: QuestionAnswer = { kind: "selection-and-text", selections: ["A", "C"], text: "note" };
  const expected = "A, C; and wrote: note";

  // act
  const description = describeAnswer(answer);

  // assert
  assert.equal(description, expected);
});

function answerOf(step: QuestionStep): QuestionAnswer | undefined {
  return step.kind === "answered" ? step.answer : undefined;
}

function stateOf(step: QuestionStep): QuestionState {
  assert.equal(step.kind, "continue");
  return step.state;
}
