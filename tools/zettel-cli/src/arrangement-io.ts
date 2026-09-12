// THE ARRANGEMENT, READ FROM DISK AND RESOLVED AGAINST A SHELF.
//
// This is the computation that used to live inline in `tools/butler/src/serve.ts`'s
// `arrangementJson`. It moved here because it needs the record reader (`read-record.ts`), which
// transitively needs `@zettel/projection`/`@zettel/marginalia` through `groupsIn`/`outcomeFor` --
// and `tools/butler` is a declared zero-dependency relay that must import none of that (see
// serve.ts's own repeated comments on `custody`/`mcp`/`grantAtDoor`/`signedOf`/`syncOf`/`relay`,
// every one of which is injected through `ServeOptions` for exactly this reason). `arrangementOf`
// joins that list: `serve-verb.ts` injects it as `ServeOptions.arrangement`, and `serve.ts` holds
// only a TYPE reference to `Arrangement` below.
import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Shelf } from "./shelf-names.ts";
import { groupsIn, type ShelfGroup } from "./arrangement.ts";
import { outcomeFor } from "./links.ts";
import { readRecord } from "./read-record.ts";
import { archivesIn, type RecordArchive } from "./archive.ts";

/** The name every root's own shelf record answers to. */
const SHELF_RECORD = "shelf.zettel";

/** What one member of a group resolves to, on the shelf that was asked. */
export interface ArrangedMember {
  readonly name: string;
  readonly outcome: "resolved" | "ambiguous" | "dangling";
  /** The record's shelf name. Present only when `outcome === "resolved"`. */
  readonly record?: string;
  /** Every record answering to this name. Present only when `outcome === "ambiguous"`. */
  readonly candidates?: readonly string[];
}

/** One heading's worth of members, from one root's shelf record. */
export interface ArrangedGroup {
  readonly title: string;
  readonly level: 1 | 2 | 3;
  readonly note: string;
  readonly root: string;
  readonly members: readonly ArrangedMember[];
}

/**
 * A root whose shelf record EXISTS but could not be turned into groups -- a malformed
 * `base.json`, a quarantined founding txn, anything `readRecord` throws on -- including a
 * SEALED shelf record this host holds no key for (spec §8.2's refusal, verbatim). Named
 * separately from an ordinary empty root: "nobody has arranged anything here" and "I could not
 * ask" are different answers (the design spec's own words, one layer up, about the client), and
 * collapsing them into the same silent skip would tell a reader the wrong one.
 */
export interface UnreadableShelf {
  readonly root: string;
  /** The thrown error's own message -- whatever `readRecord` said, verbatim. */
  readonly detail: string;
}

/** Every group this call could read, and every root whose shelf record it could not. */
export interface Arrangement {
  readonly groups: readonly ArrangedGroup[];
  readonly unreadable: readonly UnreadableShelf[];
  /** Absent when there are no attention claims. Unreadable roots remain named above. */
  readonly archives?: readonly (RecordArchive & {
    readonly root: string;
    /** Current shelf name, or null if the root-relative target is no longer on this shelf. */
    readonly name: string | null;
  })[];
}

/**
 * Read each root's own shelf record and resolve its members against `shelf`.
 *
 * A ROOT WITH NO SHELF RECORD CONTRIBUTES TO NEITHER LIST, and that is not an error: it means
 * nobody has arranged anything there yet. Checked by `existsSync` on `base.json` specifically --
 * not by catching whatever `readRecord` throws -- so that genuine absence and a shelf record that
 * exists but will not load are two different codepaths, never inferred from an error string.
 *
 * ONE RESOLVER. Every member name goes through `outcomeFor` -- see that function's own doc
 * comment. No name-inspecting condition of any kind belongs here.
 *
 * `keysRoot` (spec §8.1, §8.2): a shelf record can itself be sealed, and this is the only thing
 * that lets it be read. Optional, and absent it is not a silent clear-text fallback -- a sealed
 * shelf record simply lands in `unreadable` with the refusal as its detail, which is the honest
 * answer for a caller with no keystore in reach.
 */
export const arrangementOf = (roots: readonly string[], shelf: Shelf, keysRoot?: string): Arrangement => {
  const groups: ArrangedGroup[] = [];
  const unreadable: UnreadableShelf[] = [];
  const archives: NonNullable<Arrangement["archives"]>[number][] = [];
  for (const root of roots) {
    const dir = join(root, SHELF_RECORD);
    if (!existsSync(join(dir, "base.json"))) continue; // genuine absence, not a failure
    let parsed: readonly ShelfGroup[];
    try {
      const { doc } = readRecord(dir, { keysRoot });
      parsed = groupsIn(doc);
      for (const archive of archivesIn(doc)) {
        const outcome = outcomeFor(shelf, join(root, archive.record));
        archives.push({ ...archive, root, name: outcome.kind === "resolved" ? outcome.doc.name : null });
      }
    } catch (err) {
      unreadable.push({ root, detail: (err as Error).message });
      continue;
    }
    for (const group of parsed) {
      groups.push({
        title: group.title,
        level: group.level,
        note: group.note,
        root,
        members: group.members.map((name): ArrangedMember => {
          const outcome = outcomeFor(shelf, name);
          if (outcome.kind === "resolved") return { name, outcome: "resolved", record: outcome.doc.name };
          if (outcome.kind === "ambiguous") {
            return { name, outcome: "ambiguous", candidates: outcome.candidates.map((c) => c.name) };
          }
          return { name, outcome: "dangling" };
        }),
      });
    }
  }
  return { groups, unreadable, ...(archives.length === 0 ? {} : { archives }) };
};
