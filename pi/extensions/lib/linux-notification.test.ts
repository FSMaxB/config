import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ClickTarget,
  notifySendArguments,
  notifySendOutcome,
  type ProgramInvocation,
} from "./linux-notification.ts";

const GHOSTTY_SURFACE = 9955662908426019227n;
const GHOSTTY_SURFACE_ID = "0x8a299eaaf843e19b";
const ZELLIJ_ENVIRONMENT = { ZELLIJ_SESSION_NAME: "nautical-stegosaurus", ZELLIJ_PANE_ID: "4" };

describe("ClickTarget.fromEnvironment", () => {
  it("returns undefined without Ghostty and zellij variables", () => {
    // arrange
    const environment = {};

    // act
    const target = ClickTarget.fromEnvironment(environment);

    // assert
    assert.equal(target, undefined);
  });

  it("parses a hex surface id above the int64 range", () => {
    // arrange
    const environment = { GHOSTTY_SURFACE_ID };
    const expected = GHOSTTY_SURFACE;

    // act
    const target = ClickTarget.fromEnvironment(environment);

    // assert
    assert.equal(target?.ghosttySurface, expected);
  });

  it("ignores a malformed surface id and one above uint64", () => {
    // arrange
    const malformed = { GHOSTTY_SURFACE_ID: "not-a-number" };
    const tooLarge = { GHOSTTY_SURFACE_ID: "0x1ffffffffffffffff" };

    // act
    const malformedTarget = ClickTarget.fromEnvironment(malformed);
    const tooLargeTarget = ClickTarget.fromEnvironment(tooLarge);

    // assert
    assert.equal(malformedTarget, undefined);
    assert.equal(tooLargeTarget, undefined);
  });

  it("builds a target without surface from the zellij variables alone", () => {
    // arrange
    const expected = { session: "nautical-stegosaurus", pane: "4" };

    // act
    const target = ClickTarget.fromEnvironment(ZELLIJ_ENVIRONMENT);

    // assert
    assert.equal(target?.ghosttySurface, undefined);
    assert.deepEqual(target?.zellijPane, expected);
  });
});

describe("ClickTarget.focusInvocations", () => {
  it("presents the Ghostty surface with the activation token, then focuses the zellij pane", () => {
    // arrange
    const target = ClickTarget.fromEnvironment({ GHOSTTY_SURFACE_ID, ...ZELLIJ_ENVIRONMENT });
    const expected = [
      presentSurface("{'activation-token': <'gnome-shell//1-2-host_TIME3'>}"),
      focusZellijPane(),
    ];

    // act
    const invocations = target?.focusInvocations("gnome-shell//1-2-host_TIME3");

    // assert
    assert.deepEqual(invocations, expected);
  });

  it("passes empty platform data without an activation token", () => {
    // arrange
    const target = ClickTarget.fromEnvironment({ GHOSTTY_SURFACE_ID });
    const expected = [presentSurface("{}")];

    // act
    const invocations = target?.focusInvocations(undefined);

    // assert
    assert.deepEqual(invocations, expected);
  });

  it("escapes quotes and backslashes in the activation token", () => {
    // arrange
    const target = ClickTarget.fromEnvironment({ GHOSTTY_SURFACE_ID });
    const expected = [presentSurface("{'activation-token': <'it\\'s\\\\here'>}")];

    // act
    const invocations = target?.focusInvocations("it's\\here");

    // assert
    assert.deepEqual(invocations, expected);
  });

  it("only focuses the zellij pane for a target without surface", () => {
    // arrange
    const target = ClickTarget.fromEnvironment(ZELLIJ_ENVIRONMENT);
    const expected = [focusZellijPane()];

    // act
    const invocations = target?.focusInvocations("token");

    // assert
    assert.deepEqual(invocations, expected);
  });
});

describe("notifySendOutcome", () => {
  it("reports a click with its activation token", () => {
    // arrange
    const expected = { kind: "clicked", activationToken: "tok" };

    // act
    const outcome = notifySendOutcome(0, "default\n", "tok\n");

    // assert
    assert.deepEqual(outcome, expected);
  });

  it("reports a click without a token when the token is empty", () => {
    // arrange
    const expected = { kind: "clicked", activationToken: undefined };

    // act
    const outcome = notifySendOutcome(0, "default\n", "");

    // assert
    assert.deepEqual(outcome, expected);
  });

  it("reports a notification closed without a click", () => {
    // arrange
    const expected = { kind: "closed" };

    // act
    const outcome = notifySendOutcome(0, "", "");

    // assert
    assert.deepEqual(outcome, expected);
  });

  it("reports a notification killed by the lifetime timeout as closed", () => {
    // arrange
    const expected = { kind: "closed" };

    // act
    const outcome = notifySendOutcome(null, "", "");

    // assert
    assert.deepEqual(outcome, expected);
  });

  it("reports a non-zero exit as failed", () => {
    // arrange
    const expected = { kind: "failed" };

    // act
    const outcome = notifySendOutcome(1, "", "");

    // assert
    assert.deepEqual(outcome, expected);
  });
});

describe("notifySendArguments", () => {
  it("asks for a transient notification with a click action and token, and ends with the text", () => {
    // arrange
    const expectedFlags = ["--transient", "--action=default=Open", "--activation-token-fd=3"];
    const expectedEnd = ["--", "-title", "body"];

    // act
    const commandArguments = notifySendArguments("-title", "body", "clickable");

    // assert
    for (const flag of expectedFlags) assert.ok(commandArguments.includes(flag), flag);
    assert.deepEqual(commandArguments.slice(-3), expectedEnd);
  });

  it("leaves the action and transient flags out of a plain notification", () => {
    // arrange
    const expected = ["--app-name=Pi", "--", "title", "body"];

    // act
    const commandArguments = notifySendArguments("title", "body", "plain");

    // assert
    assert.deepEqual(commandArguments, expected);
  });
});

function presentSurface(platformData: string): ProgramInvocation {
  return {
    program: "gdbus",
    arguments: [
      "call",
      "--session",
      "--dest",
      "com.mitchellh.ghostty",
      "--object-path",
      "/com/mitchellh/ghostty",
      "--method",
      "org.freedesktop.Application.ActivateAction",
      "present-surface",
      `[<uint64 ${GHOSTTY_SURFACE}>]`,
      platformData,
    ],
  };
}

function focusZellijPane(): ProgramInvocation {
  return {
    program: "zellij",
    arguments: ["--session", "nautical-stegosaurus", "action", "focus-pane-id", "terminal_4"],
  };
}


