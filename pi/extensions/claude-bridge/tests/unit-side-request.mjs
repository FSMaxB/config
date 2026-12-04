/** A disableContinuation request forks the conversation's recorded Claude Code
 *  session, runs one query in a private lane and leaves the record alone. */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { createSession } from "cc-session-io";
import { __testGetBridgeIntegrityState, __testSetBridgeIntegrityState, __testSetSdkQueryFactory } from "../src/index.ts";
import { __testSharedSessionLaneCount, setExtensionApi } from "../src/bridge-state.ts";
import { __testQueryLaneCount, currentQueryContext, resetStack } from "../src/query-state.ts";
import { runInRequestLane } from "../src/request-lane.ts";
import { planSideRequest } from "../src/session-persistence.ts";
import { streamNormalized } from "./lib/stream-normalized.mjs";
import { waitFor } from "./lib/wait-for.mjs";

const model = {
	id: "claude-haiku-4-5", name: "Claude Haiku", api: "claude-bridge", provider: "pi-claude", baseUrl: "claude-bridge",
	reasoning: true, input: ["text", "image"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
	contextWindow: 200000, maxTokens: 8192,
};
const PARENT = "parent-session";
const ORIGINAL_ID = randomUUID();
const FORK_ID = randomUUID();
const INSTRUCTION = "write the continuation prompt";
// Prompts whose fake query stays open until its gate opens, like a real query waiting on the model.
const WAITING_PROMPTS = new Set(["hang"]);

const queries = new Map();
let root;
let previousEnv;

const userMessage = (text) => ({ role: "user", content: text, timestamp: Date.now() });
const assistantMessage = (text) => ({
	role: "assistant", content: [{ type: "text", text }], api: model.api, provider: model.provider, model: model.id,
	usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
	stopReason: "stop", timestamp: Date.now(),
});

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "bridge-side-request-"));
	const env = { CLAUDE_CONFIG_DIR: root, PI_CODING_AGENT_DIR: root, CLAUDE_CODE_OAUTH_TOKEN: "offline-test", CLAUDE_BRIDGE_STREAM_IDLE_TIMEOUT: "0" };
	previousEnv = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
	Object.assign(process.env, env);
	resetStack();
	__testSetBridgeIntegrityState({ sharedSession: undefined, ui: { notify() {} } });
	setExtensionApi({ events: { emit() {} }, appendEntry() {} });
	__testSetSdkQueryFactory(fakeSdk);
});

afterEach(async () => {
	for (const { gate } of queries.values()) gate.resolve();
	await waitFor(() => runInRequestLane(PARENT, () => currentQueryContext().activeQuery === undefined));
	queries.clear();
	__testSetSdkQueryFactory();
	setExtensionApi(undefined);
	__testSetBridgeIntegrityState({ sharedSession: undefined, ui: undefined });
	resetStack();
	for (const [key, value] of Object.entries(previousEnv)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
	rmSync(root, { recursive: true, force: true });
});

describe("side requests", () => {
	it("forks the recorded session, sends only the new user message and leaves the record alone", { timeout: 5000 }, async () => {
		// arrange
		const recordedTurn = await runRecordedTurn();
		const before = parentRecord();
		const sessionLanesBefore = __testSharedSessionLaneCount();
		const queryLanesBefore = __testQueryLaneCount();

		// act
		const answer = await collect(streamNormalized(model, { messages: [...recordedTurn, userMessage(INSTRUCTION)] }, { sessionId: PARENT, disableContinuation: true, cwd: root }));

		// assert
		assert.deepEqual(textDeltas(answer), [`answer-${INSTRUCTION}`]);
		assert.equal(answer.at(-1).type, "done");
		const { options } = queries.get(INSTRUCTION);
		assert.equal(options.resume, ORIGINAL_ID);
		assert.equal(options.forkSession, true);
		assert.equal(options.resumeSessionAt, undefined, "the fork continues at the tail");
		assert.deepEqual(parentRecord(), before);
		assert.equal(await waitFor(() => __testSharedSessionLaneCount() === sessionLanesBefore), true, "the side lane's record is released");
		assert.equal(await waitFor(() => __testQueryLaneCount() === queryLanesBefore), true, "the side lane's query state is released");
	});

	it("deletes the fork's session file and keeps the recorded one", { timeout: 5000 }, async () => {
		// arrange
		const recordedTurn = await runRecordedTurn();
		const original = writeSessionFile(ORIGINAL_ID);
		const fork = writeSessionFile(FORK_ID);

		// act
		await collect(streamNormalized(model, { messages: [...recordedTurn, userMessage(INSTRUCTION)] }, { sessionId: PARENT, disableContinuation: true, cwd: root }));

		// assert
		assert.equal(await waitFor(() => !existsSync(fork)), true, "the fork is deleted");
		assert.equal(existsSync(original), true, "the recorded session is never deleted");
	});

	it("deletes the fork of an aborted side request", { timeout: 5000 }, async () => {
		// arrange
		const recordedTurn = await runRecordedTurn();
		const fork = writeSessionFile(FORK_ID);
		const abort = new AbortController();
		const hanging = "hang";
		const answer = collect(streamNormalized(model, { messages: [...recordedTurn, userMessage(hanging)] }, { sessionId: PARENT, disableContinuation: true, signal: abort.signal, cwd: root }));
		assert.equal(await waitFor(() => queries.get(hanging)?.streamed === true), true, "the side query streamed its first text");

		// act
		abort.abort();

		// assert
		assert.deepEqual(errorReasons(await answer), ["aborted"]);
		assert.equal(await waitFor(() => !existsSync(fork)), true, "the fork is deleted");
	});

	it("is refused while the conversation has a running query", { timeout: 5000 }, async () => {
		// arrange
		const parent = collect(streamNormalized(model, { messages: [userMessage("hang")] }, { sessionId: PARENT, cwd: root }));
		assert.equal(await waitFor(() => queries.has("hang")), true, "the parent query started");
		const queriesBefore = queries.size;

		// act
		const answer = await collect(streamNormalized(model, { messages: [userMessage("hello"), assistantMessage("hi"), userMessage(INSTRUCTION)] }, { sessionId: PARENT, disableContinuation: true, cwd: root }));

		// assert
		assert.deepEqual(errorReasons(answer), ["error"]);
		assert.match(answer.at(-1).error.errorMessage, /Side request not served: the conversation has a running query/);
		assert.equal(queries.size, queriesBefore, "no query was spawned");
		assert.ok(runInRequestLane(PARENT, () => currentQueryContext().activeQuery), "the parent query keeps running");

		// act
		queries.get("hang").gate.resolve();

		// assert
		assert.equal((await parent).at(-1).type, "done");
	});

	it("is refused without spawning a query when the context adds two user messages", { timeout: 5000 }, async () => {
		// arrange
		const recordedTurn = await runRecordedTurn();
		const queriesBefore = queries.size;

		// act
		const answer = await collect(streamNormalized(model, { messages: [...recordedTurn, userMessage("one"), userMessage("two")] }, { sessionId: PARENT, disableContinuation: true, cwd: root }));

		// assert
		assert.deepEqual(errorReasons(answer), ["error"]);
		assert.match(answer.at(-1).error.errorMessage, /exactly one user message/);
		assert.equal(queries.size, queriesBefore);
	});

	it("is refused without spawning a query when the record waits for a rebuild", { timeout: 5000 }, async () => {
		// arrange
		const recordedTurn = await runRecordedTurn();
		runInRequestLane(PARENT, () => __testSetBridgeIntegrityState({ sharedSession: { ...parentRecord(), needsRebuild: true } }));
		const queriesBefore = queries.size;

		// act
		const answer = await collect(streamNormalized(model, { messages: [...recordedTurn, userMessage(INSTRUCTION)] }, { sessionId: PARENT, disableContinuation: true, cwd: root }));

		// assert
		assert.deepEqual(errorReasons(answer), ["error"]);
		assert.match(answer.at(-1).error.errorMessage, /waiting for a rebuild/);
		assert.equal(queries.size, queriesBefore);
		assert.equal(parentRecord().needsRebuild, true, "the record is untouched");
	});

	it("is refused when the request names no session", { timeout: 5000 }, async () => {
		// act
		const answer = await collect(streamNormalized(model, { messages: [userMessage("hello"), assistantMessage("hi"), userMessage(INSTRUCTION)] }, { disableContinuation: true, cwd: root }));

		// assert
		assert.deepEqual(errorReasons(answer), ["error"]);
		assert.match(answer.at(-1).error.errorMessage, /names no session/);
	});
});

describe("planSideRequest", () => {
	const record = { sessionId: ORIGINAL_ID, cursor: 2, cwd: "/work" };
	const turn = [userMessage("hello"), assistantMessage("hi")];

	it("forks a record whose conversation gains exactly one user message", () => {
		// arrange
		const messages = [...turn, userMessage("instruction")];
		const expected = { kind: "fork", sessionId: ORIGINAL_ID, promptStart: 2, forkAt: undefined };

		// act
		const plan = planSideRequest(messages, record);

		// assert
		assert.deepEqual(plan, expected);
	});

	it("carries the record's fork point", () => {
		// arrange
		const messages = [...turn, userMessage("instruction")];

		// act
		const plan = planSideRequest(messages, { ...record, forkAt: "record-uuid" });

		// assert
		assert.equal(plan.kind === "fork" && plan.forkAt, "record-uuid");
	});

	for (const { name, messages, state, reason } of [
		{ name: "no record", messages: [...turn, userMessage("x")], state: undefined, reason: /no Claude Code session is recorded/ },
		{ name: "a record waiting for a rebuild", messages: [...turn, userMessage("x")], state: { ...record, needsRebuild: true }, reason: /waiting for a rebuild/ },
		{ name: "another conversation", messages: [userMessage("something else"), assistantMessage("hi"), userMessage("x")], state: { ...record, conversationFingerprint: "u:000000000000" }, reason: /another conversation/ },
		{ name: "two new user messages", messages: [...turn, userMessage("x"), userMessage("y")], state: record, reason: /exactly one user message/ },
		{ name: "a context that ends with an assistant message", messages: [...turn, assistantMessage("again")], state: record, reason: /exactly one user message/ },
	]) {
		it(`rejects ${name}`, () => {
			// act
			const plan = planSideRequest(messages, state);

			// assert
			assert.equal(plan.kind, "rejected");
			assert.match(plan.reason, reason);
		});
	}
});

/** Runs a normal turn in the PARENT lane, so the lane holds a recorded session, and returns that turn's context. */
async function runRecordedTurn() {
	const first = userMessage("hello");
	await collect(streamNormalized(model, { messages: [first] }, { sessionId: PARENT, cwd: root }));
	assert.equal(await waitFor(() => parentRecord()?.sessionId === ORIGINAL_ID), true, "the turn recorded its session");
	return [first, assistantMessage("answer-hello")];
}

function writeSessionFile(sessionId) {
	const session = createSession({ projectPath: root, claudeDir: root, sessionId });
	session.importMessages([{ role: "user", content: "hi" }]);
	session.save();
	return session.jsonlPath;
}

function parentRecord() {
	return runInRequestLane(PARENT, () => __testGetBridgeIntegrityState().sharedSession);
}

function fakeSdk({ prompt, options }) {
	const label = String(prompt);
	const gate = Promise.withResolvers();
	queries.set(label, { options, gate });
	let closed = false;
	return {
		async *[Symbol.asyncIterator]() {
			yield { type: "system", subtype: "init", session_id: options.forkSession ? FORK_ID : ORIGINAL_ID };
			yield* streamedText(`answer-${label}`);
			// The consumer asks for this only after it has handled everything yielded so far.
			queries.get(label).streamed = true;
			if (WAITING_PROMPTS.has(label)) await gate.promise;
			if (closed) return;
			yield { type: "result", subtype: "success", result: `done-${label}` };
		},
		close() { closed = true; gate.resolve(); },
		async interrupt() { closed = true; gate.resolve(); },
	};
}

function* streamedText(text) {
	yield { type: "stream_event", event: { type: "message_start", message: { model: model.id, usage: { input_tokens: 1 } } } };
	yield { type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } } };
	yield { type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } } };
}

async function collect(stream) {
	const events = [];
	for await (const event of stream) events.push(event);
	return events;
}

const textDeltas = (events) => events.filter((event) => event.type === "text_delta").map((event) => event.delta);
const errorReasons = (events) => events.filter((event) => event.type === "error").map((event) => event.reason);
