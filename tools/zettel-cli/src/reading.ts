import {
  attributesAt, authorship, serializePositionId,
  type Doc, type PositionId,
} from "@zettel/model";
import { project, type BlockNode, type ChildNode } from "@zettel/projection";
import {
  isBodyBlock,
  type Thread,
} from "@zettel/marginalia";
import { renderReplyBlocks } from "./reply-blocks.ts";
import type { ReactionSummary } from "@zettel/island-comment";

// The CLI's ONE reading kernel. Full reads, find, scoped reads and named writes all consume
// these logical rows. Presentation offsets stay private to this module and are never serialized.

const PREFIX: Record<string, (text: string) => string> = {
  heading: (text) => `# ${text}`,
  "heading-2": (text) => `## ${text}`,
  "heading-3": (text) => `### ${text}`,
  paragraph: (text) => text,
  "list-item": (text) => `  - ${text}`,
  blockquote: (text) => `> ${text}`,
  code: (text) => text.split("\n").map((line) => `    ${line}`).join("\n"),
};

const inlineText = (block: BlockNode): string =>
  block.inline
    .map((node) => node.kind === "text" ? node.text : node.kind === "island" ? "🗨" : "￼")
    .join("");

interface BlockSpan {
  readonly id: PositionId;
  readonly markerOffset: number;
  readonly markerType: string;
  readonly parent: PositionId | undefined;
  readonly from: number;
  readonly to: number;
}

export interface BlockReading {
  readonly handle: string;
  readonly blockType: string;
  /** Plain inline materialization, without heading/list reading prefixes. */
  readonly text: string;
  /** Task state for a list-item that carries a `checked` mark. Absent on a plain bullet. */
  readonly checked?: boolean;
  /** The existing human reading of this logical block. May contain newlines. */
  readonly rendered: string;
  readonly author: string;
  /** True when every displayed code unit maps directly to a record text position. */
  readonly textOnly: boolean;
  /** Internal live coordinates used by named write verbs. Never serialize these fields. */
  readonly markerOffset: number;
  readonly from: number;
  readonly to: number;
  readonly parent: PositionId | undefined;
}

const blockSpans = (doc: Doc): readonly BlockSpan[] => {
  const runs = [...doc.store.runs()].filter((run) => !run.deleted);
  const out: BlockSpan[] = [];
  let offset = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i]!;
    if (run.kind === "marker") {
      const markerOffset = offset;
      const from = markerOffset + 1;
      let to = from;
      for (let j = i + 1; j < runs.length; j++) {
        const next = runs[j]!;
        if (next.kind === "marker") break;
        to += next.kind === "text" ? next.text.length : 1;
      }
      const parentClaim = attributesAt(doc, markerOffset)["parent"];
      const parent = parentClaim === "root"
        ? undefined
        : (parentClaim as PositionId | undefined) ?? run.parent;
      out.push({ id: run.id, markerOffset, markerType: run.markerType, parent, from, to });
    }
    offset += run.kind === "text" ? run.text.length : 1;
  }
  return out;
};

export const bodyReadings = (doc: Doc): readonly BlockReading[] => {
  const spans = new Map(blockSpans(doc).map((span) => [serializePositionId(span.id), span]));
  const out: BlockReading[] = [];

  const walk = (blocks: readonly ChildNode[], parentType?: string): void => {
    let ordinal = 0;
    for (const block of blocks) {
      // A shadow is a reading-only container synthesized around structurally stranded
      // blocks. It has no record identity (and therefore no handle), but its type still
      // determines how its real children read — notably ordered-list numbering.
      if (block.kind === "shadow") {
        walk(block.children, block.blockType);
        continue;
      }
      if (block.blockType === "list-item") ordinal += 1;
      if (isBodyBlock(block.blockType)) {
        const handle = serializePositionId(block.id);
        const span = spans.get(handle);
        // Projection repairs an entirely markerless snapshot with an ephemeral `$implicit`
        // paragraph so the editor can mount it. That repair is not a record position and has no
        // handle a CLI verb could accept, so named readings omit it. The first real birth txn
        // supplies the addressable empty paragraph in every initialized record.
        if (span !== undefined) {
          const value = inlineText(block);
          // A task item is a list-item CARRYING A `checked` MARK -- there is no distinct block
          // type to match on, which is why a reading that switched on blockType alone saw a
          // ticked box as a bullet. Read it exactly as view-dom does (render.ts: `blockType ===
          // "list-item" ? b.checked : undefined`), so the two surfaces cannot drift apart.
          //
          // The box joins the READING PREFIX, never `text`: `text` is what named writes match
          // against, and a `revise --old` that had to include "[x] " would make task state part
          // of the prose it is supposed to annotate.
          const checked = block.blockType === "list-item" ? block.checked : undefined;
          const box = checked === undefined ? "" : checked ? "[x] " : "[ ] ";
          const rendered = block.blockType === "list-item" && parentType === "ordered-list"
            ? `  ${ordinal}. ${box}${value}`
            : (PREFIX[block.blockType] ?? ((text: string) => text))(`${box}${value}`);
          out.push({
            handle,
            blockType: block.blockType,
            text: value,
            ...(checked === undefined ? {} : { checked }),
            rendered,
            author: authorship(doc, span.from - 1, span.from)[0]?.agent ?? block.id.agent,
            textOnly: block.inline.every((node) => node.kind === "text"),
            markerOffset: span.markerOffset,
            from: span.from,
            to: span.to,
            parent: span.parent,
          });
        }
      }
      walk(block.children, block.blockType);
    }
  };

  walk(project(doc).children);
  return out;
};

export const unlabeledHandle = (handle: string): string =>
  handle.startsWith("thread=") || handle.startsWith("reply=") || handle.startsWith("block=")
    ? handle.slice(handle.indexOf("=") + 1)
    : handle;

export const blockReading = (doc: Doc, handle: string): BlockReading | null => {
  const target = unlabeledHandle(handle);
  return bodyReadings(doc).find((row) => row.handle === target) ?? null;
};

const annotatedRow = (
  row: BlockReading,
  opts: { readonly handles?: boolean; readonly authors?: boolean },
  handleWidth: number,
): string => {
  const cells: string[] = [];
  if (opts.handles) cells.push(row.handle.padEnd(handleWidth));
  if (opts.authors) cells.push(`[${row.author}]`);
  if (cells.length === 0) return row.rendered;

  const prefix = `${cells.join(" ")} `;
  const lines = row.rendered.split("\n");
  const first = `${prefix}${lines[0] ?? ""}`.replace(/\s+$/, "");
  const indent = " ".repeat(prefix.length);
  return [first, ...lines.slice(1).map((line) => `${indent}${line}`.replace(/\s+$/, ""))].join("\n");
};

export const renderBody = (
  rows: readonly BlockReading[],
  opts: { readonly handles?: boolean; readonly authors?: boolean } = {},
): string => {
  const handleWidth = opts.handles
    ? rows.reduce((width, row) => Math.max(width, row.handle.length), 0)
    : 0;
  return rows.map((row) => annotatedRow(row, opts, handleWidth)).join("\n");
};

export const renderBodyJson = (rows: readonly BlockReading[], reading?: string): string => rows
  .map((row) => JSON.stringify({
    handle: row.handle,
    kind: "block",
    blockType: row.blockType,
    text: row.text,
    ...(row.checked === undefined ? {} : { checked: row.checked }),
    author: row.author,
    ...(reading === undefined ? {} : { reading }),
  }))
  .join("\n");

const reactionChip = (reactions: readonly ReactionSummary[]): string =>
  reactions.length > 0 ? `  ${reactions.map((reaction) => `${reaction.emoji}${reaction.count}`).join(" ")}` : "";

const deletionTag = (deleted: boolean, by?: string): string =>
  deleted ? `[retracted by ${by ?? "?"}] ` : "";

export const renderThread = (thread: Thread): string => {
  const state = thread.deleted
    ? deletionTag(true, thread.deletedBy)
    : thread.resolved ? "[resolved] " : "";
  const head = `● ${state}“${thread.anchorText || "(deleted)"}”  thread=${thread.handle}${reactionChip(thread.reactions)}`;
  const replies = thread.replies
    .map((reply) => {
      // The reply's block kinds, not its flattened whole-reply string — otherwise a list reply
      // prints as bare lines with no bullets. Continuation lines get the reply's own indent, or
      // the second line of a list would not line up under the first.
      const body = renderReplyBlocks(reply.blocks)
        .split("\n")
        .map((line, i) => (i === 0 ? line : `    ${line}`))
        .join("\n");
      return `    ${deletionTag(reply.deleted, reply.deletedBy)}${reply.author}: ${body}` +
        `${reactionChip(reply.reactions)}   reply=${reply.handle}`;
    })
    .join("\n");
  return replies ? `${head}\n${replies}` : head;
};

export const renderThreads = (threads: readonly Thread[]): string =>
  threads.length === 0 ? "(no comments)" : threads.map(renderThread).join("\n\n");
