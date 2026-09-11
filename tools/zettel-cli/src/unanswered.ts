import type { OwedThread } from "@zettel/marginalia";
export { unansweredFor, type OwedThread } from "@zettel/marginalia";

const oneLine = (text: string, width = 100): string => {
  const flat = text.replace(/\s+/gu, " ").trim();
  return flat.length <= width ? flat : `${flat.slice(0, width - 1)}…`;
};

export const renderUnanswered = (owed: readonly OwedThread[], seat: string): string => {
  // A DEFINITE ZERO. "nothing" as a bare empty output is indistinguishable from a command that
  // failed to run, which is the one thing this reading must never be mistaken for.
  if (owed.length === 0) return `nothing unanswered for ${seat}`;
  const lines = [`${owed.length} unanswered for ${seat} — someone else spoke last`];
  for (const row of owed) {
    lines.push("");
    lines.push(`thread=${row.thread}  ${row.lastAuthor}${row.mentioned ? "  @you" : ""}`);
    if (row.scope === "anchored" && row.anchorText.length > 0) lines.push(`  on: ${JSON.stringify(oneLine(row.anchorText, 60))}`);
    lines.push(`  ${oneLine(row.lastText)}`);
    lines.push(`  reply=${row.lastReply}`);
  }
  return lines.join("\n");
};
