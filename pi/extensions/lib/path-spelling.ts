import { lstat } from "node:fs/promises";
import { errorCode } from "./errors.ts";
import { anchorPath } from "./path-resolution.ts";

/**
 * The first spelling of `target` that names an entry in `cwd`, or `target` as written when none does. Models type
 * names with plain spaces, straight apostrophes and composed accents where the name on disk has other characters.
 */
export async function existingSpelling(target: string, cwd: string): Promise<string> {
  for (const spelling of spellings(target)) {
    if ((await entryPresence(anchorPath(spelling, cwd))) === "present") return spelling;
  }
  return target;
}

/** Rejects when `path` names nothing. */
export async function assertEntryExists(path: string): Promise<void> {
  if ((await entryPresence(path)) === "absent") throw new Error(`Path not found: ${path}`);
}

// The spellings pi's file tools try, in their order (readCandidates in pi's path-utils.js, which it does not export):
// the path as written and its variants, then the path with its Unicode spaces as plain ones and that path's variants.
function spellings(target: string): ReadonlySet<string> {
  return new Set([...variants(target), ...variants(target.replace(UNICODE_SPACES, " "))]);
}

const UNICODE_SPACES = /[\u00A0\u2000-\u200A\u202F\u205F\u3000]/g;

// macOS writes a narrow no-break space before AM/PM and a curly apostrophe in screenshot names, and some tools store
// accents decomposed (NFD).
function variants(target: string): readonly string[] {
  const decomposed = target.normalize("NFD");
  return [
    target,
    target.replace(/ (AM|PM)\./gi, `${NARROW_NO_BREAK_SPACE}$1.`),
    decomposed,
    target.replace(/'/g, CURLY_APOSTROPHE),
    decomposed.replace(/'/g, CURLY_APOSTROPHE),
  ];
}

const NARROW_NO_BREAK_SPACE = "\u202F";
const CURLY_APOSTROPHE = "\u2019";

// lstat, so a dangling link counts as an entry. Only ENOENT means absent: any other failure, such as a file where a
// folder was expected, belongs to the spelling it happened on.
async function entryPresence(path: string): Promise<EntryPresence> {
  try {
    await lstat(path);
    return "present";
  } catch (error) {
    return errorCode(error) === "ENOENT" ? "absent" : "present";
  }
}

type EntryPresence = "present" | "absent";
