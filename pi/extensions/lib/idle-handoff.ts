import { latestCustomData } from "./session-entries.ts";

// A fresh session started from a continuation prompt is seeded with this entry before session_start fires.
export const IDLE_HANDOFF_ENTRY_TYPE = "idle-handoff";

export function isIdleHandoffSession(sessionManager: { getEntries(): readonly unknown[] }): boolean {
  return latestIdleHandoff(sessionManager) !== undefined;
}

export function latestIdleHandoff(sessionManager: { getEntries(): readonly unknown[] }): IdleHandoffEntry | undefined {
  const { provider, modelId, thinkingLevel, prompt } = latestCustomData(sessionManager, IDLE_HANDOFF_ENTRY_TYPE) ?? {};
  if (typeof provider !== "string" || typeof modelId !== "string" || typeof thinkingLevel !== "string" || typeof prompt !== "string") {
    return undefined;
  }
  return { provider, modelId, thinkingLevel, prompt };
}

export interface IdleHandoffEntry {
  provider: string;
  modelId: string;
  thinkingLevel: string;
  prompt: string;
}
