import assert from "node:assert/strict";
import test from "node:test";
import { mentionItem } from "./file-mention.ts";

test("a path with whitespace is quoted behind the trigger", () => {
  // arrange
  const expectedPlain = '@"docs/my notes.md"';
  const expectedIdeographic = '@"docs/my\u3000notes.md"';

  // act
  const plain = mentionItem("docs/my notes.md");
  const ideographic = mentionItem("docs/my\u3000notes.md");

  // assert
  assert.equal(plain.value, expectedPlain);
  assert.equal(ideographic.value, expectedIdeographic);
});

test("a path starting with ! cannot turn the prompt into a shell command", () => {
  // arrange
  const expected = "@./!important.md";

  // act
  const item = mentionItem("!important.md");

  // assert
  assert.equal(item.value, expected);
});

test("a folder keeps its trailing slash in the value and the label, which pi reads to continue completing in it", () => {
  // arrange
  const expected = { value: "@src/lib/", label: "lib/", description: "src/lib", trigger: "@" };

  // act
  const item = mentionItem("src/lib/");

  // assert
  assert.deepEqual(item, expected);
});
