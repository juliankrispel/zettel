//
// A SHELF RECORD READ AS WHAT IT IS: a document. Heading blocks open groups, `[[links]]` beneath
// them are members, and depth is the heading's own depth. Nothing here is invented for the shelf
// — the medium already carries a tree, and this is the walk that reads it.
//
// PURE, AND RESOLUTION IS NOT HERE. This answers *what does this document say*, which needs no
// shelf. Turning a member's NAME into a record needs the whole shelf and lives at the call site
// (see the butler's arrangement handler). Keeping the two apart is what stops a second resolver
// growing in this file — `links.ts` says the same thing about itself and means it.
import type { Doc } from "@zettel/model";
import { bodyReadings } from "./reading.ts";
import { linksInBlock } from "./links.ts";

/** One heading in a shelf record, with the members listed under it. */
export interface ShelfGroup {
  readonly title: string;
  /** 1, 2 or 3 — `heading`, `heading-2`, `heading-3`. Deeper is not representable. */
  readonly level: 1 | 2 | 3;
  /** Prose under the heading, saying why these belong together. `""` when there is none. */
  readonly note: string;
  /** Member names AS TYPED, in document order, deduplicated within this group. */
  readonly members: readonly string[];
}

const LEVELS: Readonly<Record<string, 1 | 2 | 3>> = {
  heading: 1,
  "heading-2": 2,
  "heading-3": 3,
};

export const groupsIn = (doc: Doc): readonly ShelfGroup[] => {
  const groups: { title: string; level: 1 | 2 | 3; note: string; members: string[] }[] = [];
  for (const block of bodyReadings(doc)) {
    const level = LEVELS[block.blockType];
    if (level !== undefined) {
      groups.push({ title: block.text.trim(), level, note: "", members: [] });
      continue;
    }
    const open = groups.at(-1);
    // A LINK ABOVE THE FIRST HEADING BELONGS TO NO GROUP, and is therefore not a member. It is
    // not dropped from the record — it is simply not an arrangement.
    if (open === undefined) continue;
    const names = linksInBlock(block).map((link) => link.name);
    if (names.length === 0) {
      // The first link-free paragraph after a heading is that group's note. Later ones are prose
      // the shelf does not show; a group says why once.
      if (open.note === "" && block.blockType === "paragraph") open.note = block.text.trim();
      continue;
    }
    for (const name of names) if (!open.members.includes(name)) open.members.push(name);
  }
  return groups.map((g) => ({ title: g.title, level: g.level, note: g.note, members: g.members }));
};
