import { execFile, spawn } from "node:child_process";
import { Readable } from "node:stream";
import { text as readText } from "node:stream/consumers";
import { MILLISECONDS_PER_MINUTE } from "./units.ts";

const APP_NAME = "Pi";
const GHOSTTY_BUS_NAME = "com.mitchellh.ghostty";
const GHOSTTY_OBJECT_PATH = "/com/mitchellh/ghostty";
const CLICK_ACTION_NAME = "default";
// notify-send writes the activation token to this inherited file descriptor, so it must match the index in the `spawn` stdio array.
const ACTIVATION_TOKEN_FILE_DESCRIPTOR = 3;
// D-Bus `t`: Ghostty's surface ids are unsigned 64-bit.
const MAX_SURFACE_ID = 0xffff_ffff_ffff_ffffn;
// A transient notification closes on its own within a minute; this only bounds a notification daemon that never closes it.
const NOTIFY_SEND_LIFETIME_MS = 2 * MILLISECONDS_PER_MINUTE;

export function postLinuxNotification(
  title: string,
  body: string,
  environment: NodeJS.ProcessEnv,
): void {
  const target = ClickTarget.fromEnvironment(environment);
  if (target === undefined) {
    postPlain(title, body);
    return;
  }
  void postClickable(title, body, target);
}

async function postClickable(title: string, body: string, target: ClickTarget): Promise<void> {
  const outcome = await runNotifySend(notifySendArguments(title, body, "clickable"));
  switch (outcome.kind) {
    case "clicked":
      for (const invocation of target.focusInvocations(outcome.activationToken)) {
        // zellij exits non-zero when the pane is already focused, so a failure here is not worth reporting.
        execFile(invocation.program, [...invocation.arguments], () => {});
      }
      return;
    case "closed":
      return;
    case "failed":
      postPlain(title, body);
      return;
  }
}

function postPlain(title: string, body: string): void {
  execFile("notify-send", [...notifySendArguments(title, body, "plain")], () => {});
}

// Never rejects: a process that cannot start counts as a failed notification.
async function runNotifySend(commandArguments: readonly string[]): Promise<NotifySendOutcome> {
  const child = spawn("notify-send", [...commandArguments], {
    // stdio[ACTIVATION_TOKEN_FILE_DESCRIPTOR] is notify-send's end of the token pipe.
    stdio: ["ignore", "pipe", "ignore", "pipe"],
    timeout: NOTIFY_SEND_LIFETIME_MS,
  });
  const tokenStream = child.stdio[ACTIVATION_TOKEN_FILE_DESCRIPTOR];
  if (!child.stdout || !(tokenStream instanceof Readable)) return { kind: "failed" };
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  try {
    const [standardOutput, activationToken, exitCode] = await Promise.all([
      readText(child.stdout),
      readText(tokenStream),
      exit,
    ]);
    return notifySendOutcome(exitCode, standardOutput, activationToken);
  } catch {
    return { kind: "failed" };
  }
}

export function notifySendArguments(
  title: string,
  body: string,
  mode: NotificationMode,
): readonly string[] {
  // `--` keeps a title or body that starts with a dash from being read as an option.
  const positional = ["--", title, body];
  switch (mode) {
    case "plain":
      return [`--app-name=${APP_NAME}`, ...positional];
    case "clickable":
      return [
        `--app-name=${APP_NAME}`,
        "--transient",
        `--action=${CLICK_ACTION_NAME}=Open`,
        `--activation-token-fd=${ACTIVATION_TOKEN_FILE_DESCRIPTOR}`,
        ...positional,
      ];
  }
}

export function notifySendOutcome(
  exitCode: number | null,
  standardOutput: string,
  activationToken: string,
): NotifySendOutcome {
  // A null exit code means the lifetime timeout killed the process; the notification is gone either way.
  if (exitCode === null) return { kind: "closed" };
  if (exitCode !== 0) return { kind: "failed" };
  if (standardOutput.trim() !== CLICK_ACTION_NAME) return { kind: "closed" };
  return { kind: "clicked", activationToken: activationToken.trim() || undefined };
}

/** Where a click on a notification should take the user: a Ghostty surface, a zellij pane, or both. */
export class ClickTarget {
  readonly ghosttySurface: bigint | undefined;
  readonly zellijPane: ZellijPane | undefined;

  constructor(ghosttySurface: bigint | undefined, zellijPane: ZellijPane | undefined) {
    this.ghosttySurface = ghosttySurface;
    this.zellijPane = zellijPane;
  }

  /** Returns `undefined` when the environment names neither a Ghostty surface nor a zellij pane. */
  static fromEnvironment(environment: NodeJS.ProcessEnv): ClickTarget | undefined {
    const {
      GHOSTTY_SURFACE_ID: surfaceId,
      ZELLIJ_SESSION_NAME: session,
      ZELLIJ_PANE_ID: pane,
    } = environment;
    const ghosttySurface = parseSurfaceId(surfaceId);
    const zellijPane = session && pane ? { session, pane } : undefined;
    if (ghosttySurface === undefined && zellijPane === undefined) return undefined;
    return new ClickTarget(ghosttySurface, zellijPane);
  }

  /** The commands to run after a click, in order. The token lets GNOME Shell allow Ghostty to take focus. */
  focusInvocations(activationToken: string | undefined): readonly ProgramInvocation[] {
    const invocations: ProgramInvocation[] = [];
    if (this.ghosttySurface !== undefined) {
      invocations.push(presentSurfaceInvocation(this.ghosttySurface, activationToken));
    }
    if (this.zellijPane !== undefined) {
      invocations.push({
        program: "zellij",
        arguments: [
          "--session",
          this.zellijPane.session,
          "action",
          "focus-pane-id",
          `terminal_${this.zellijPane.pane}`,
        ],
      });
    }
    return invocations;
  }
}

function presentSurfaceInvocation(
  surface: bigint,
  activationToken: string | undefined,
): ProgramInvocation {
  const platformData =
    activationToken === undefined ? "{}" : `{'activation-token': <${gvariantString(activationToken)}>}`;
  return {
    program: "gdbus",
    arguments: [
      "call",
      "--session",
      "--dest",
      GHOSTTY_BUS_NAME,
      "--object-path",
      GHOSTTY_OBJECT_PATH,
      "--method",
      "org.freedesktop.Application.ActivateAction",
      "present-surface",
      `[<uint64 ${surface}>]`,
      platformData,
    ],
  };
}

// Accepts the hex form Ghostty exports and plain decimal; anything else, or a value that does not fit a D-Bus uint64, is no surface.
function parseSurfaceId(value: string | undefined): bigint | undefined {
  if (value === undefined || !/^(?:0x[0-9a-f]+|\d+)$/i.test(value)) return undefined;
  const surface = BigInt(value);
  return surface <= MAX_SURFACE_ID ? surface : undefined;
}

// GVariant text format: a single-quoted string with backslash escapes.
function gvariantString(value: string): string {
  const escaped = value.replace(/\\/g, "\\\\").replace(/'/g, "\\'").replace(/\n/g, "\\n");
  return `'${escaped}'`;
}

export interface ProgramInvocation {
  readonly program: string;
  readonly arguments: readonly string[];
}

export interface ZellijPane {
  readonly session: string;
  readonly pane: string;
}

export type NotifySendOutcome =
  | { readonly kind: "clicked"; readonly activationToken: string | undefined }
  | { readonly kind: "closed" }
  | { readonly kind: "failed" };

export type NotificationMode = "clickable" | "plain";
