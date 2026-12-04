import assert from "node:assert/strict";
import test from "node:test";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { ConversationSnapshot } from "./conversation-snapshot.ts";

const NOW = new Date("2026-01-01T12:00:00Z");

test("the instruction is appended as exactly one user message after the prefix", () => {
  // arrange
  const prefix = [userMessage("first"), userMessage("second")];
  const snapshot = new ConversationSnapshot(prefix);
  const expectedInstruction = { role: "user", content: [{ type: "text", text: "continue" }], timestamp: NOW.getTime() };

  // act
  const messages = snapshot.withInstruction("continue", NOW);

  // assert
  assert.deepEqual(messages, [...prefix, expectedInstruction]);
});

test("a reply extends a new snapshot and leaves the receiver alone", () => {
  // arrange
  const snapshot = new ConversationSnapshot([userMessage("first")]);
  const reply = userMessage("reply");

  // act
  const replied = snapshot.replied(reply);

  // assert
  assert.equal(snapshot.messages.length, 1);
  assert.deepEqual(replied.messages, [userMessage("first"), reply]);
});

function userMessage(text: string): AgentMessage {
  return { role: "user", content: [{ type: "text", text }], timestamp: 1 };
}
