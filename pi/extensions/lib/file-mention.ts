import { basename } from "node:path";
import type { AutocompleteItem } from "@earendil-works/pi-tui";

/** The autocomplete item for `path`, a file or, with a trailing `/`, a folder, found through an `@` file search. */
export function mentionItem(path: string): AutocompleteItem {
  const isDirectory = path.endsWith("/");
  const name = basename(path);
  // The editor removes the trigger, and a prompt that then starts with `!` would run as a shell command.
  const text = path.startsWith("!") ? `./${path}` : path;
  return {
    value: /\s/.test(text) ? `${MENTION_TRIGGER}"${text}"` : `${MENTION_TRIGGER}${text}`,
    label: isDirectory ? `${name}/` : name,
    description: isDirectory ? path.slice(0, -1) : path,
    trigger: MENTION_TRIGGER,
  };
}

// Only opens the search. The editor keeps it out of the prompt, because models copy it into tool paths, where it
// counts as part of the name.
const MENTION_TRIGGER = "@";
