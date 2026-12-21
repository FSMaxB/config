import type { BashSpawnContext } from "@earendil-works/pi-coding-agent";

// en_US.UTF-8 exists on macOS and on common Linux hosts, and keeps UTF-8 handling that the plain C locale lacks.
const ENGLISH_LOCALE = "en_US.UTF-8";

// gettext reads LANGUAGE before the locale unless the locale is exactly "C", so it has to be overridden too.
const ENGLISH_LANGUAGE = "en";

// Command output is read by the model, which gets confused by translated messages and localized dates.
export function withEnglishLocale(context: BashSpawnContext): BashSpawnContext {
  return { ...context, env: { ...context.env, LC_ALL: ENGLISH_LOCALE, LANGUAGE: ENGLISH_LANGUAGE } };
}
