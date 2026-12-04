// The widget shows the start of the prompt only; the fresh session's editor gets all of it.
export const PREVIEW_LINES = 12;

export function promptPreview(prompt: string, maxLines: number = PREVIEW_LINES): string {
  const lines = prompt.split("\n");
  if (lines.length <= maxLines) return prompt;
  return [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more lines`].join("\n");
}
