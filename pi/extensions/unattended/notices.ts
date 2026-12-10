import type { Attendance } from "../lib/unattended-state.ts";
import { isRecord } from "../lib/untyped.ts";

// The notice that brings the model's context in line with the attendance, if any. Only the newest
// notice counts. Compaction can drop the introduction while keeping a later notice, so the rules
// count as active only while an introduction is still visible.
export function requiredNotice(attendance: Attendance, context: readonly unknown[]): UnattendedNotice | undefined {
  const notices = context.map(noticeOf).filter((notice) => notice !== undefined);
  const introduced = notices.includes("introduction");
  const latest = notices.at(-1);
  switch (attendance) {
    case "attended":
      return latest === "introduction" || latest === "resumed" ? "ended" : undefined;
    case "unattended":
      if (introduced && latest !== "ended") return undefined;
      return introduced ? "resumed" : "introduction";
  }
}

export function noticeMessage(notice: UnattendedNotice): NoticeMessage {
  return { customType: NOTICE_TYPES[notice], content: NOTICE_CONTENT[notice], display: false };
}

export interface NoticeMessage {
  customType: string;
  content: string;
  display: false;
}

function noticeOf(message: unknown): UnattendedNotice | undefined {
  if (!isRecord(message) || message.role !== "custom") return undefined;
  return NOTICES.find((notice) => NOTICE_TYPES[notice] === message.customType);
}

const NOTICES = ["introduction", "resumed", "ended"] as const;

const NOTICE_TYPES: Record<UnattendedNotice, string> = {
  introduction: "unattended-mode-introduction",
  resumed: "unattended-mode-resumed",
  ended: "unattended-mode-ended",
};

const INTRODUCTION = [
  "UNATTENDED MODE ON. The user is away and cannot answer. These rules apply until a later message says unattended mode is off:",
  "- Do not stop to ask questions. The question tool is blocked: make the most reasonable choice yourself, continue, and note the question and your choice for the final summary.",
  "- Nobody sees permission prompts. Every request that would prompt the user is denied automatically, and the denial says that unattended mode is on. Tools that wait for the user are blocked too: question, submit_plan, crit_review, tuicr_open, tuicr_wait, and web_search with workflow summary-review.",
  "- When a permission is denied or a tool is blocked, find another way, or stop trying if there is no easy fix. Another way means a different approach that needs no new permission, not reaching the denied target through a different tool. Make at most 5 attempts to get around any one restriction; after that, stop trying and leave it for the user.",
  "- Only stop working for a real blocker: something that cannot be done without the user. A decision you can make yourself is not a blocker.",
  "- When you finish or stop, end with a summary of what needs the user's attention: open questions and the choices you made for them, denied permissions (what you needed and why), skipped reviews and approvals, and anything left unfinished.",
].join("\n");

const NOTICE_CONTENT: Record<UnattendedNotice, string> = {
  introduction: INTRODUCTION,
  resumed: "UNATTENDED MODE ON again. The user is away. The rules from the earlier UNATTENDED MODE ON message apply again.",
  ended: "UNATTENDED MODE OFF. The user is back. The unattended-mode rules no longer apply: ask questions when needed. Permission prompts, reviews and plan approvals reach the user again.",
};

export type UnattendedNotice = (typeof NOTICES)[number];
