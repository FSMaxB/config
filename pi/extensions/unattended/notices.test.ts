import assert from "node:assert/strict";
import { test } from "node:test";
import { noticeMessage, requiredNotice } from "./notices.ts";
import type { UnattendedNotice } from "./notices.ts";

test("unattended mode in an empty context needs the introduction", () => {
  // arrange
  const context: unknown[] = [];
  const expected = "introduction";

  // act
  const notice = requiredNotice("unattended", context);

  // assert
  assert.equal(notice, expected);
});

test("unattended mode with a visible introduction needs nothing", () => {
  // arrange
  const context = [userMessage(), customMessage("introduction")];
  const expected = undefined;

  // act
  const notice = requiredNotice("unattended", context);

  // assert
  assert.equal(notice, expected);
});

test("attended mode after an introduction needs the ended notice", () => {
  // arrange
  const context = [customMessage("introduction")];
  const expected = "ended";

  // act
  const notice = requiredNotice("attended", context);

  // assert
  assert.equal(notice, expected);
});

test("unattended mode after an ended notice needs the resumed notice", () => {
  // arrange
  const context = [customMessage("introduction"), customMessage("ended")];
  const expected = "resumed";

  // act
  const notice = requiredNotice("unattended", context);

  // assert
  assert.equal(notice, expected);
});

test("unattended mode needs the introduction again when compaction dropped it", () => {
  // arrange
  const context = [customMessage("resumed")];
  const expected = "introduction";

  // act
  const notice = requiredNotice("unattended", context);

  // assert
  assert.equal(notice, expected);
});

test("attended mode without any notice needs nothing", () => {
  // arrange
  const context = [userMessage()];
  const expected = undefined;

  // act
  const notice = requiredNotice("attended", context);

  // assert
  assert.equal(notice, expected);
});

function customMessage(notice: UnattendedNotice): { role: "custom"; customType: string; content: string } {
  const { customType, content } = noticeMessage(notice);
  return { role: "custom", customType, content };
}

function userMessage(): { role: "user"; content: string } {
  return { role: "user", content: "hi" };
}
