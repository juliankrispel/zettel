import type { Doc } from "@zettel/model";
import { bodyReadings } from "./reading.ts";

export interface ArchiveClaim {
  readonly archived: boolean;
  /** The writer's claimed time, never used for ordering. */
  readonly at: string;
  readonly author: string;
  readonly handle: string;
}

export interface RecordArchive {
  /** A path relative to the root holding shelf.zettel, including .zettel. */
  readonly record: string;
  readonly archived: boolean;
  readonly at: string;
  readonly history: readonly ArchiveClaim[];
}

// Ordinary code blocks keep attention claims out of the heading/link arrangement. A body
// [[link]] would silently file its target under the last group. No new marker or sidecar.
// Last in document order wins, including concurrent claims; clocks are testimony only.
export const archivesIn = (doc: Doc): readonly RecordArchive[] => {
  const records = new Map<string, RecordArchive & { history: ArchiveClaim[] }>();
  for (const block of bodyReadings(doc)) {
    if (block.blockType !== "code" || !block.text.startsWith("shelf-archive ")) continue;
    let claim;
    try {
      claim = JSON.parse(block.text.slice("shelf-archive ".length));
      if (claim === null || typeof claim !== "object"
        || typeof claim.record !== "string" || !claim.record.endsWith(".zettel")
        || claim.record.includes("\\") || claim.record.split("/").some((part: string) => ["", ".", ".."].includes(part))
        || typeof claim.archived !== "boolean" || typeof claim.at !== "string"
        || !Number.isFinite(Date.parse(claim.at)) || new Date(claim.at).toISOString() !== claim.at) {
        throw new Error("expected a relative record path, archived boolean and ISO time");
      }
    } catch (error) {
      throw new Error(`invalid shelf-archive claim at block=${block.handle}: ${(error as Error).message}`);
    }
    const { record, archived, at } = claim;
    const history = records.get(record)?.history ?? [];
    history.push({ archived, at, author: block.author, handle: block.handle });
    records.set(record, { record, archived, at, history });
  }
  return [...records.values()];
};
