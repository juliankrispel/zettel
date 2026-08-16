// THE LINK SCANNER. One scanner, by construction — the CLI sweep and newsprint's decoration
// provider are two reads of the same thing, and two scanners would drift exactly as two
// resolvers would.
//
// NO node:* IMPORTS, EVER. This module is bundled into the browser surface; links-bundles.test.ts
// fails the build if that stops being true. Filesystem work belongs in links-verb.ts.
//
// THE SPACE. Matching happens in DISPLAY coordinates (block.text). Everything emitted is in
// RECORD coordinates, via recordRangeIn. An inline object displays as one-or-two code units and
// occupies ONE record position, so the two diverge in any block containing one, and a range
// built from the match index lands on the wrong characters. See the design spec, § THE SPACE.
import type { Doc, PositionId } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings, recordRangeIn, type BlockReading } from "./reading.ts";
import { snippetAround } from "./find.ts";
import { resolve, type Shelf, type Shelved } from "./shelf-names.ts";

/**
 * Where an occurrence sits.
 *
 * A reply site carries NO record range, deliberately: replies are rendered by the pane, not by
 * the body's decoration provider, so a range there would be a number nobody can use and
 * everybody would assume. Absence refuses; it never substitutes.
 */
export type LinkSite =
  | { readonly kind: "block"; readonly handle: string; readonly block: PositionId; readonly from: number; readonly to: number }
  | { readonly kind: "reply"; readonly handle: string; readonly thread: string };

export interface LinkOccurrence {
  /** The name as typed, whitespace-trimmed. */
  readonly name: string;
  readonly site: LinkSite;
  /** The sentence around the link, for a human reading. */
  readonly snippet: string;
}

// `[^\[\]]*` rather than a lazy `.*?`: a name cannot contain a bracket (no shelf name can — they
// are path segments), which makes the scan unambiguous with no lookahead and makes `[[a[[b]]`
// yield exactly one link.
const LINK = /\[\[([^\[\]]*)\]\]/gu;

/** Display-space matches. `from`/`to` are indices into `text`, brackets included. */
export const linkMatches = (text: string): readonly { name: string; from: number; to: number }[] => {
  const out: { name: string; from: number; to: number }[] = [];
  for (const match of text.matchAll(LINK)) {
    const name = match[1]!.trim();
    if (name === "") continue; // `[[]]` is not a link; it is the text it looks like.
    out.push({ name, from: match.index, to: match.index + match[0].length });
  }
  return out;
};

export const linksInBlock = (block: BlockReading): readonly LinkOccurrence[] => {
  const out: LinkOccurrence[] = [];
  for (const match of linkMatches(block.text)) {
    const range = recordRangeIn(block, match.from, match.to);
    // recordRangeIn refuses a range touching an inline object. A genuine link never does — an
    // object breaks the character run, so a matched [[name]] is pure text. If it refuses anyway,
    // the scan disagrees with the syntax rule: emit nothing. NEVER fall back to display offsets.
    if (range === null) continue;
    out.push({
      name: match.name,
      site: { kind: "block", handle: block.handle, block: block.markerId, from: range.from, to: range.to },
      snippet: snippetAround(block.text, block.text.slice(match.from, match.to)),
    });
  }
  return out;
};

export const linksIn = (doc: Doc): readonly LinkOccurrence[] => {
  const out: LinkOccurrence[] = [];
  for (const block of bodyReadings(doc)) out.push(...linksInBlock(block));
  // Replies and comments are link sources — a citation in the margin is a citation.
  for (const thread of readThreads(doc)) {
    for (const reply of thread.replies) {
      for (const match of linkMatches(reply.text)) {
        out.push({
          name: match.name,
          site: { kind: "reply", handle: `reply=${reply.handle}`, thread: thread.handle },
          snippet: snippetAround(reply.text, reply.text.slice(match.from, match.to)),
        });
      }
    }
  }
  return out;
};

/**
 * What a name means, on this shelf.
 *
 * ONE RESOLVER. This is a pure re-shaping of `resolve()`'s answer and contains no resolution
 * logic of its own — that is the whole point, and gate 1 in links-resolve.test.ts is what keeps
 * it true. If you find yourself adding a condition here that inspects a name, stop: it belongs
 * in `resolve()` or nowhere.
 */
export type LinkOutcome =
  | { readonly kind: "resolved"; readonly doc: Shelved }
  | { readonly kind: "dangling" }
  | { readonly kind: "ambiguous"; readonly candidates: readonly Shelved[] };

export const outcomeFor = (shelf: Shelf, name: string): LinkOutcome => {
  const resolution = resolve(shelf, name);
  if (resolution.kind === "one") return { kind: "resolved", doc: resolution.doc };
  if (resolution.kind === "ambiguous") return { kind: "ambiguous", candidates: resolution.candidates };
  return { kind: "dangling" };
};

/** The class a decoration carries. The className is the ONLY channel a Decoration has. */
export const CLASS_FOR: Record<LinkOutcome["kind"], string> = {
  resolved: "record-link",
  dangling: "record-link-dangling",
  ambiguous: "record-link-ambiguous",
};
