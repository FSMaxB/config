import assert from "node:assert/strict";
import test from "node:test";
import { promptPreview } from "./preview.ts";

test("a short prompt is returned unchanged", () => {
  // arrange
  const prompt = numberedLines(5);

  // act
  const preview = promptPreview(prompt);

  // assert
  assert.equal(preview, prompt);
});

test("a 20-line prompt is cut to 12 lines plus a count of the rest", () => {
  // arrange
  const prompt = numberedLines(20);
  const expected = `${numberedLines(12)}\n… 8 more lines`;

  // act
  const preview = promptPreview(prompt);

  // assert
  assert.equal(preview, expected);
});

function numberedLines(count: number): string {
  return Array.from({ length: count }, (_unused, index) => `line ${index + 1}`).join("\n");
}
