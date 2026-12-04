export function continuationInstruction(sessionFile: string | undefined): string {
  const paragraphs = [CONTINUATION_REQUEST, COVERAGE];
  if (sessionFile !== undefined) paragraphs.push(transcriptNote(sessionFile));
  return paragraphs.join("\n\n");
}

const CONTINUATION_REQUEST =
  "The user has been away, and the prompt cache for this conversation is about to expire. " +
  "Write a continuation prompt from which a fresh session of you, with none of this conversation, can carry on exactly where this one stands. " +
  "Do not call any tools. " +
  "Reply with the prompt text only, written to the new session in the second person, in Markdown, as short as completeness allows.";

const COVERAGE = [
  "Cover:",
  "- the user's overall goal and the current task;",
  "- decisions made and the user's stated preferences and constraints, quoted verbatim where wording matters;",
  "- the current state: what is done, what was verified and how, what is in progress;",
  "- the files, commands, commit or change ids and paths that matter;",
  "- the skills and plan files that were loaded and must be read again;",
  "- open questions and the next concrete step.",
].join("\n");

function transcriptNote(sessionFile: string): string {
  return `The full transcript of this session is at \`${sessionFile}\`; say so in the prompt, so the new session can look details up there instead of guessing.`;
}
