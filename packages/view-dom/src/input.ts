import { apply, spliceAt, text, marker, tx, positionCount, addMark, removeMark, attributesAt, turnInto, indent, defaultSchema, type Doc, type Allocator, type Transaction, type PositionId, type Run, type Op, type Schema } from "@zettel/model";
import { parse as parseMarkdown, parseInline, type Block as MarkdownBlock, type Inline as MarkdownInline, type ListItem as MarkdownListItem } from "@zettel/markdown";
import type { Span } from "./hidden-span.js";
import { claimed, htmlContent, htmlPasteOf, type HtmlPaste, type ListLanding } from "./clipboard-html.js";
import type { Island } from "./islands/island-view.js";

// Range-based intent: every intent now carries the model-offset span
// [lo, hi) that the DOM reported as affected (via getTargetRanges(), mapped
// through targetRangeToModel -- see range.ts), instead of a single caret plus
// a direction. A plain keystroke with a collapsed selection is just the
// degenerate case lo === hi; a real selection, a double-click word delete, or
// a triple-click line delete all show up as hi > lo with no inference needed
// on the view's part.
// The split intent is context-aware (Task 2 of the m3.1c-list-input slice):
// `intentOf` itself has no `doc` to consult, so it always produces the bare
// `{kind:"split", lo, hi}` shape (see below) -- the caller (mount.ts's
// onInput, which HAS the doc via blockInfo) augments it with `sibling`/
// `emptyExit` BEFORE handing it to planEdit, reading the CURRENT block's
// context at split time. Both fields are optional and mutually exclusive:
//  - `sibling` set: the current block is a NON-empty list-item -- planEdit
//    inserts a new marker of `sibling.type` parented under `sibling.parent`
//    (a same-type sibling; today always {type:"list-item", parent:<the
//    list's marker id>}, but left general rather than a boolean so a future
//    nested-list-type could reuse this without changing the shape again).
//    `adopt`, when present, reparents the current item's direct children onto
//    that new sibling, so splitting before a sub-list keeps document order.
//  - `emptyExit` set: the current block is an EMPTY list-item -- planEdit
//    does NOT insert a marker at all; instead it turns `emptyExit.markerId`
//    itself into a root paragraph (turnInto + indent), exiting the list.
//  - neither set: the existing, unchanged behavior -- a plain
//    `marker(newId, "paragraph")` split (paragraph, heading, or any other
//    non-list block; also intentOf's own bare-split output before mount.ts
//    ever inspects it, and every pre-existing input.test.ts split fixture).
// The `paste` intent is `replace` plus block structure. Clipboard HTML carries the
// browser's exact structure; recognized Markdown is the rich fallback when HTML is absent.
// Ordinary text keeps the existing rule where a newline
// means what pressing Enter there means -- a new BLOCK, never a literal "\n"
// inside a text run (the model has no such character; a text run is intra-block by
// construction). Plain paste therefore carries the same `sibling` context
// `split` does, folded in by the same call site (mount.ts's
// onInput) for the same reason: intentOf has no `doc` to read the current block
// from. Set -> each new block is a same-type sibling (pasting two lines into a
// list item yields two list items); unset -> plain paragraphs.
// `checked`, when present, gives the new sibling a task checkbox in that state: Enter in a
// todo item makes another (unchecked) todo item rather than a plain bullet.
export interface SplitSibling { readonly type: string; readonly parent?: PositionId; readonly checked?: boolean }
export interface SplitContainer {
  readonly markerId: PositionId;
  readonly contentStart: number;
  readonly childType: string;
}

interface MarkdownPaste {
  readonly block: boolean;
  readonly headings: boolean;
  readonly images: boolean;
  readonly nested: boolean;
  readonly replaceEmptyAt?: number;
}

const TABLE_DELIMITER = /^\s*\|?\s*:?-{3,}:?\s*(?:\|\s*:?-{3,}:?\s*)*\|\s*$/;

export const TOGGLE_MARKS = ["bold", "italic", "underline", "strikethrough", "code"] as const;
export type ToggleMark = (typeof TOGGLE_MARKS)[number];

export type Intent =
  | { kind: "replace"; lo: number; hi: number; text: string }
  | { kind: "paste"; lo: number; hi: number; text: string; sibling?: SplitSibling; container?: SplitContainer; tail?: SplitSibling; markdown?: MarkdownPaste; html?: HtmlPaste; into?: PositionId }
  | { kind: "delete"; lo: number; hi: number }
  | { kind: "split"; lo: number; hi: number; sibling?: SplitSibling; adopt?: readonly PositionId[]; emptyExit?: { markerId: PositionId }; container?: SplitContainer }
  | { kind: "mark"; markType: ToggleMark | "link"; action: "add" | "remove"; lo: number; hi: number; value?: string };

const markdownPaste = (source: string): MarkdownPaste | undefined => {
  // Unsupported constructs stay on the old literal path; partial conversion would lose data.
  if (source.split("\n").some((line) => TABLE_DELIMITER.test(line))) return undefined;
  const blocks = parseMarkdown(source);
  if (blocks.some((b) => b.kind === "heading" && b.level > 3)) return undefined;
  if (!source.includes("\n") && blocks.length === 1 && blocks[0]?.kind === "paragraph") {
    const inline = parseInline(source);
    return inline.spans.length > 0
      ? { block: false, headings: false, images: false, nested: false }
      : undefined;
  }
  const rich = blocks.some((b) => b.kind !== "paragraph" || b.inline.spans.length > 0);
  if (!rich) return undefined;
  return {
    block: blocks.length !== 1 || blocks[0]?.kind !== "paragraph",
    headings: blocks.some((b) => b.kind === "heading"),
    images: blocks.some((b) => b.kind === "image"),
    nested: blocks.some((b) => b.kind === "list" && b.items.some((item) => item.children.length > 0)),
  };
};

interface PasteMark {
  readonly from: number;
  readonly to: number;
  readonly type: string;
  readonly value?: unknown;
}

const markdownContent = (
  paste: MarkdownPaste,
  source: string,
  alloc: Allocator,
  at: number,
  parent: PositionId | undefined,
  list: ListLanding | undefined,
  schema: Schema,
  islands: readonly Island[],
): { content: Run[]; marks: PasteMark[]; inserted: number } => {
  const content: Run[] = [];
  const marks: PasteMark[] = [];
  let inserted = 0;
  const blocks = paste.block
    ? parseMarkdown(source)
    : [{ kind: "paragraph" as const, inline: parseInline(source) }];

  const emitInline = (inline: MarkdownInline): void => {
    for (const span of inline.spans) {
      marks.push({ from: at + inserted + span.from, to: at + inserted + span.to, type: span.type, value: span.value });
    }
    if (inline.text.length > 0) {
      content.push(text(alloc.alloc(inline.text.length)[0]!, inline.text));
      inserted += inline.text.length;
    }
  };

  const emit = (type: string, inline: MarkdownInline, parent?: PositionId, attrs: { checked?: boolean; lang?: string } = {}): PositionId => {
    const id = alloc.alloc(1)[0]!;
    content.push(marker(id, type, {}, parent));
    const markerOffset = at + inserted;
    inserted += 1;
    if (attrs.checked !== undefined) marks.push({ from: markerOffset, to: markerOffset + 1, type: "checked", value: attrs.checked });
    if (attrs.lang !== undefined) marks.push({ from: markerOffset, to: markerOffset + 1, type: "lang", value: attrs.lang });
    emitInline(inline);
    return id;
  };

  const emitListItem = (item: MarkdownListItem, parent: PositionId): void => {
    const id = emit("list-item", item.inline, parent, item.checked === undefined ? {} : { checked: item.checked });
    for (const child of item.children) emitBlock(child, id);
  };

  const emitBlock = (block: MarkdownBlock, parent?: PositionId): void => {
    switch (block.kind) {
      case "heading":
        emit(block.level === 1 ? "heading" : block.level === 2 ? "heading-2" : "heading-3", block.inline, parent);
        return;
      case "paragraph": emit("paragraph", block.inline, parent); return;
      case "blockquote": emit("blockquote", block.inline, parent); return;
      case "code": emit("code", { text: block.text, spans: [] }, parent, block.lang === undefined ? {} : { lang: block.lang }); return;
      case "list": {
        const id = emit(block.ordered ? "ordered-list" : "list", { text: "", spans: [] }, parent);
        for (const item of block.items) emitListItem(item, id);
        return;
      }
      case "image": {
        // Asked as the `<img>` it would be in HTML; unclaimed, it is its alt text.
        const img = document.implementation.createHTMLDocument("").createElement("img");
        img.setAttribute("src", block.src);
        img.setAttribute("alt", block.alt);
        const found = claimed(img, islands, alloc, schema);
        if (found === null) emit("paragraph", { text: block.alt, spans: [] }, parent);
        else { content.push(marker(found.host, "paragraph", {}, parent), found.run); inserted += 2; }
        return;
      }
    }
  };

  // Into a list item: the same rule clipboard-html.ts's `listBlocks` states -- every pasted block
  // becomes an item of the caret's list, and the first joins the caret's own item.
  const intoList = (landing: ListLanding): void => {
    let joined = landing.join === undefined;
    const item = (inline: MarkdownInline, checked?: boolean): PositionId => {
      if (!joined) { joined = true; emitInline(inline); return landing.join!; }
      const box = checked ?? landing.checked;
      return emit("list-item", inline, landing.list, box === undefined ? {} : { checked: box });
    };
    for (const block of blocks) {
      switch (block.kind) {
        case "list":
          for (const entry of block.items) {
            const id = item(entry.inline, entry.checked);
            for (const child of entry.children) emitBlock(child, id);
          }
          break;
        case "code": item({ text: block.text, spans: [] }); break;
        case "image": emitBlock(block, landing.list); break;
        default: item(block.inline);
      }
    }
  };

  if (!paste.block) emitInline((blocks[0] as Extract<MarkdownBlock, { kind: "paragraph" }>).inline);
  else if (list !== undefined) intoList(list);
  else for (const block of blocks) emitBlock(block, parent);
  return { content, marks, inserted };
};

/** A todo box on a marker minted in the same transaction, addressed by id anchors. */
const checkedMark = (alloc: Allocator, markerId: PositionId, checked: boolean): Op => ({
  op: "mark",
  markOp: {
    id: alloc.alloc(1)[0]!,
    type: "checked",
    action: "add",
    start: { ref: markerId, bias: "before" },
    end: { ref: markerId, bias: "after" },
    value: checked,
  },
});

// Pure intent -> transaction planner. The view is itself a CRDT peer: every
// insert mints fresh PositionIds from `alloc`, and every delete mints a fresh
// livenessId (spliceAt throws on a delete without one -- see ops.ts). Returns
// null for anything that can't produce a valid splice (empty no-op replace,
// an empty delete range, an out-of-range span) so a stray/racing event can't
// throw; callers treat null as a no-op.
//
// `group`, when given, tags the transaction's undoGroup (coalescing burst
// policy is a later task); omitted it's a single-event undo step, same as
// before.
//
// `clock` is the clock the engine will stamp this transaction with when it is
// committed (the txn loop's `nextClock()`). The planner itself never stamps the
// transaction it returns -- the engine does that -- but a TRIAL apply it makes
// to learn post-edit offsets is stamped with it, so the trial resolves every
// register exactly as the commit will. Where no loop is in reach, `Math.min(highClock(doc) + 1,
// MAX_CLOCK)` is the equivalent (uncapped, one past the ceiling reads as 0); a trial at clock 0 would lose to every stamp the engine has already written.
export const planEdit = (
  doc: Doc,
  alloc: Allocator,
  intent: Intent,
  group: string | undefined,
  spans: readonly Span[] | undefined,
  clock: number,
  schema: Schema = defaultSchema,
  islands: readonly Island[] = [],
): { txn: Transaction; caretAfter: number; selAfter?: { lo: number; hi: number } } | null => {
  const meta = group ? { origin: "user", peer: alloc.peer, undoGroup: group } : { origin: "user", peer: alloc.peer };
  const count = positionCount(doc);
  const { lo, hi } = intent as { lo: number; hi: number };
  if (lo < 0 || hi < lo || hi > count) return null;
  const del = hi - lo;
  // livenessId required iff deleting -- the mark branch never splices, so it
  // must not consume an allocation for an id it will never use.
  const lid = del > 0 && intent.kind !== "mark" ? alloc.alloc(1)[0]! : undefined;

  // THE CARVE (hidden-span.ts). `spans` arrives ONLY from a view that hides whole top-level
  // blocks (mount's `showBlock`) AND has found one lying inside this edit's range. Every other
  // caller passes nothing and takes the identical path it always took, down to allocation order
  // -- which is why each case below keeps its original single-splice line untouched rather than
  // routing everything through the carved builder.
  const carved = spans !== undefined;
  // One splice per surviving range, all resolved against the SAME unshifted `doc`: spliceAt
  // reads every deleteId and insert anchor off the doc ARGUMENT, so neither construction order
  // nor application order lets one range shift another's offsets. That is the same property
  // invert.ts relies on for its multi-hunk output, and it is what makes a carved edit a single
  // transaction -- and therefore a single undo unit -- rather than a burst of them.
  //
  // `content` lands at `lo`: where the reader's selection began, which is always a position
  // this view paints. When the leading piece was carved away entirely (the selection started at
  // the hidden region's own boundary) no surviving range begins at `lo`, so the content gets its
  // own zero-delete splice there instead of being folded into one.
  const carvedOps = (content?: Run[]): Op[] => {
    const ops: Op[] = [];
    let pending = lid; // the pre-allocated id goes to the first deleting splice; the rest mint their own
    let placed = content === undefined;
    for (const r of spans!) {
      const takesContent = !placed && r.lo === lo;
      ops.push(spliceAt(doc, r.lo, r.hi - r.lo, takesContent ? content : undefined, undefined, undefined, pending ?? alloc.alloc(1)[0]!));
      if (takesContent) placed = true;
      pending = undefined;
    }
    if (!placed) ops.unshift(spliceAt(doc, lo, 0, content));
    return ops;
  };

  switch (intent.kind) {
    case "replace": {
      if (intent.text.length === 0 && del === 0) return null;
      const content = intent.text.length ? [text(alloc.alloc(intent.text.length)[0]!, intent.text)] : undefined;
      if (carved) {
        const ops = carvedOps(content);
        return ops.length === 0 ? null : { txn: tx(meta, ...ops), caretAfter: lo + intent.text.length };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, content, undefined, undefined, lid)), caretAfter: lo + intent.text.length };
    }
    case "paste": {
      const structured = intent.html ?? intent.markdown;
      if (structured) {
        const at = structured.replaceEmptyAt ?? lo;
        const replacement = structured.replaceEmptyAt !== undefined;
        const replacementLid = replacement ? alloc.alloc(1)[0]! : lid;
        const prefix = intent.container && lo > intent.container.contentStart
          ? spliceAt(doc, intent.container.contentStart, 0, [marker(alloc.alloc(1)[0]!, intent.container.childType, {}, intent.container.markerId)])
          : undefined;
        const insertedAt = at + (prefix ? 1 : 0);
        // Into a list item, every pasted block becomes an item of that list (see `listBlocks`):
        // joining the caret's own item, unless that item is empty and being replaced.
        const landing: ListLanding | undefined = intent.sibling?.type === "list-item" && intent.sibling.parent !== undefined && structured.block
          ? { list: intent.sibling.parent, ...(replacement || intent.into === undefined ? {} : { join: intent.into }), ...(intent.sibling.checked === undefined ? {} : { checked: intent.sibling.checked }) }
          : undefined;
        const built = intent.html
          ? htmlContent(intent.html, alloc, insertedAt, intent.sibling?.parent, landing, schema, islands)
          : markdownContent(intent.markdown!, intent.text, alloc, insertedAt, intent.sibling?.parent, landing, schema, islands);
        // Clipboard HTML that builds no content at all (markup with nothing this editor can place)
        // is not a paste of nothing: the plain text beside it still holds the words. Fall through
        // to the plain path below rather than commit an empty transaction, which the client
        // refuses ("transaction allocated no ids") -- measured in WebKit on a Google Docs list.
        if (built === null || built.content.length === 0) return planEdit(doc, alloc, { kind: "paste", lo: intent.lo, hi: intent.hi, text: intent.text, ...(intent.sibling ? { sibling: intent.sibling } : {}) }, group, spans, clock, schema);
        // Keep the destination's remaining text in its own block, with its original type.
        if (intent.tail) built.content.push(marker(alloc.alloc(1)[0]!, intent.tail.type, {}, intent.tail.parent));
        const ops = replacement
          ? [spliceAt(doc, at, 1, built.content, undefined, undefined, replacementLid)]
          : carved
            ? carvedOps(built.content)
            : [spliceAt(doc, lo, del, built.content, undefined, undefined, lid)];
        if (prefix) ops.unshift(prefix);
        const postPaste = apply(doc, tx({ ...meta, clock }, ...ops));
        const markOps = built.marks.map((mark) => addMark(postPaste, mark.from, mark.to, mark.type, alloc.alloc(1)[0]!, mark.value, undefined, schema));
        return { txn: tx(meta, ...ops, ...markOps), caretAfter: insertedAt + built.inserted };
      }
      // ONE splice for the whole paste, however many blocks it spans: the content
      // array is just the run sequence those blocks ARE (text, marker, text, ...),
      // so the entire paste is a single op, a single transaction, and therefore a
      // single undo unit -- undoing a pasted essay must not take one Cmd+Z per line.
      //
      // \r\n and a lone \r are normalized to \n first (Windows and old-Mac
      // clipboards both reach us verbatim), so line splitting is decided in one
      // place rather than three.
      // Into a list, a pasted line's leading indentation is the SOURCE's list formatting (a tab
      // or four spaces before a sub-item), never text the author wants kept in the item.
      const inList = intent.sibling?.type === "list-item";
      const lines = intent.text.replace(/\r\n?/g, "\n").split("\n").map((line, i) => inList && i > 0 ? line.trimStart() : line);
      const content: Run[] = [];
      const minted: PositionId[] = [];
      let inserted = 0; // positions added, = where the caret ends up relative to lo
      for (const [i, line] of lines.entries()) {
        if (i > 0) {
          // The block boundary itself. Same shape as split's new marker, and for
          // the same reason -- markerType/parent are FIELDS on the run, not marks.
          const id = alloc.alloc(1)[0]!;
          minted.push(id);
          content.push(intent.sibling
            ? marker(id, intent.sibling.type, {}, intent.sibling.parent)
            : marker(id, schema.textBlock));
          inserted += 1;
        }
        // A blank line contributes its boundary marker and no text run -- an empty
        // block, exactly what two consecutive Enters produce.
        if (line.length > 0) {
          content.push(text(alloc.alloc(line.length)[0]!, line));
          inserted += line.length;
        }
      }
      // Reachable only via a caller that built a paste intent from empty text
      // (intentOf declines to); with nothing to insert and nothing selected there
      // is no edit to make, and spliceAt with neither content nor deletes would be
      // an empty op.
      if (content.length === 0 && del === 0) return null;
      // A todo's pasted lines are todos, as Enter there makes one: each new item gets the
      // sibling's box state. Id-anchored for the same reason split's is (the markers are minted
      // by this transaction and have no pre-transaction offset).
      const boxes: Op[] = intent.sibling?.checked === undefined ? [] : minted.map((id) => checkedMark(alloc, id, intent.sibling!.checked!));
      if (carved) {
        const ops = carvedOps(content.length ? content : undefined);
        return ops.length === 0 ? null : { txn: tx(meta, ...ops, ...boxes), caretAfter: lo + inserted };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, content.length ? content : undefined, undefined, undefined, lid), ...boxes), caretAfter: lo + inserted };
    }
    case "delete": {
      if (del === 0) return null; // nothing selected and no implied range -> no-op
      if (carved) {
        // Every position the reader could SEE inside their selection is gone; the hidden region
        // between them is untouched. An empty carve means the whole span was hidden, which is
        // not an edit at all -- returning null there refuses the gesture rather than committing
        // an empty transaction (mount's `!plan` arm still preventDefault()s, so the browser
        // cannot write behind the model's back either).
        const ops = carvedOps();
        return ops.length === 0 ? null : { txn: tx(meta, ...ops), caretAfter: lo };
      }
      return { txn: tx(meta, spliceAt(doc, lo, del, undefined, undefined, undefined, lid)), caretAfter: lo };
    }
    case "split": {
      if (intent.emptyExit) {
        // Empty list-item -> EXIT the list: the item's OWN marker becomes a
        // root paragraph (no new marker inserted, nothing spliced) -- caret
        // stays put at `lo` (the marker's content boundary hasn't moved).
        // Two mark ops, one tx: still a single undo unit.
        const { markerId } = intent.emptyExit;
        return {
          txn: tx(
            meta,
            turnInto(doc, markerId, "paragraph", alloc.alloc(1)[0]!),
            indent(doc, markerId, "root", alloc.alloc(1)[0]!),
          ),
          caretAfter: lo,
        };
      }
      if (intent.container) {
        const { markerId, contentStart, childType } = intent.container;
        if (lo < contentStart) return null;
        const [firstId, secondId] = alloc.alloc(2);
        const first = marker(firstId!, childType, {}, markerId);
        const second = marker(secondId!, childType, {}, markerId);
        const ops: Op[] = lo === contentStart
          ? [spliceAt(doc, lo, del, [first, second], undefined, undefined, lid)]
          : [
              spliceAt(doc, contentStart, 0, [first]),
              spliceAt(doc, lo, del, [second], undefined, undefined, lid),
            ];
        return { txn: tx(meta, ...ops), caretAfter: lo + 2 };
      }
      // Non-empty list-item -> a new SAME-TYPE sibling marker (fields, not
      // marks -- segment.ts reads markerType/parent straight off the run);
      // any other block (no `sibling`, incl. intentOf's bare split output)
      // -> the plain split, whose new block is the schema's text block. Direct child blocks
      // follow the new sibling when `adopt` is present.
      const newMarkerId = alloc.alloc(1)[0]!;
      const newMarker = intent.sibling
        ? marker(newMarkerId, intent.sibling.type, {}, intent.sibling.parent)
        : marker(newMarkerId, schema.textBlock);
      const ops = carved
        ? carvedOps([newMarker])
        : [spliceAt(doc, lo, del, [newMarker], undefined, undefined, lid)];
      if (intent.sibling?.checked !== undefined) {
        // The marker is minted by this same transaction, so it has no pre-transaction offset
        // for addMark(doc, ...) to address. Id anchors cover exactly the new marker.
        ops.push(checkedMark(alloc, newMarkerId, intent.sibling.checked));
      }
      for (const child of intent.adopt ?? []) ops.push(indent(doc, child, newMarkerId, alloc.alloc(1)[0]!));
      return { txn: tx(meta, ...ops), caretAfter: lo + 1 };
    }
    case "mark": {
      if (del === 0) return null; // collapsed selection -> no-op, caller bails
      const id = alloc.alloc(1)[0]!;
      const change = intent.action === "add"
        ? addMark(doc, lo, hi, intent.markType, id, intent.value, undefined, schema)
        : removeMark(doc, lo, hi, intent.markType, id, undefined, schema);
      // A mark op restores the RANGE it was applied to, not a collapsed
      // caret -- caretAfter is unused by the mark call site but kept
      // populated (as hi, the range's end) so the field stays meaningful if
      // any future caller reads it without checking selAfter first.
      return { txn: tx(meta, change), caretAfter: hi, selAfter: { lo, hi } };
    }
  }
};

// Maps a beforeinput event's inputType (+ data + the [lo,hi) model span read
// from getTargetRanges(), or a collapsed lo===hi span from the caret) to a
// planEdit Intent. Unhandled inputTypes (drag/drop, line break, the browser's
// own list/indent commands, anything a future browser invents) return null --
// and the call site CANCELS those, rather than letting the browser's default
// run: an edit we cannot model must not reach the DOM, or the DOM stops being a
// projection of the model. The refusal is reported as a `unsupported-input`
// Skip. This IS the supported-inputType set; anything not listed here is a
// deliberate refusal, not an oversight.
//
// `data` means "the text payload this event carries", which is NOT always the
// event's own `.data` field: for a paste the payload rides on `dataTransfer` and
// `.data` is null (per Input Events Level 2). The call site reads it from
// whichever field the inputType puts it on and passes it here, so this function
// stays what it is -- a pure inputType -> Intent table with no event in it.
// `blockType` is the caret's EFFECTIVE block type, and it is REQUIRED rather than
// defaulted: one inputType already means two different edits depending on where the
// caret is (Enter splits a paragraph, but adds a line to a fence — shape A, M2.5 § 3),
// and a default would let a call site forget to say where it is and get the paragraph
// answer in a code block, silently. That is the failure class of continuing silently, so the
// type system asks the question instead.
export const intentOf = (inputType: string, data: string | null, lo: number, hi: number, blockType: string, html?: string): Intent | null => {
  switch (inputType) {
    case "insertText":
    case "insertReplacementText":
      return data !== null ? { kind: "replace", lo, hi, text: data } : null;
    // Paste. `insertFromPasteAsQuotation` is the same edit for our purposes: we
    // prefer supported text/html and fall back to text/plain either way; the blockquote wrapper it asks for is a
    // block type this vocabulary does not yet have -- pasting the text plainly is
    // the honest degradation, and it is still a CONTROLLED edit rather than a bail
    // that lets the browser write into the DOM behind the model's back.
    // An empty clipboard yields null (a genuine no-op, not an empty transaction).
    case "insertFromPaste":
    case "insertFromPasteAsQuotation":
      const richHtml = htmlPasteOf(html ?? "", data ?? "");
      if (!data && !richHtml) return null;
      const markdown = markdownPaste(data ?? "");
      return { kind: "paste", lo, hi, text: data ?? "", ...(richHtml ? { html: richHtml } : markdown ? { markdown } : {}) };
    // Cut is a delete as far as the model is concerned -- the clipboard write is
    // the `cut` event's own default action, which completes before this
    // beforeinput is dispatched, so preventDefault()ing HERE suppresses only the
    // browser's uncontrolled DOM removal, not the copy. (Proven in real Chromium:
    // ../e2e/paste.e2e.ts reads the clipboard back after a Cmd+X.)
    case "deleteByCut":
    case "deleteContentBackward":
    case "deleteContentForward":
    case "deleteWordBackward":
    case "deleteWordForward":
    case "deleteHardLineBackward":
    case "deleteHardLineForward":
    case "deleteSoftLineBackward":
    case "deleteSoftLineForward":
      return { kind: "delete", lo, hi };
    // Enter. In a fence it is a LINE, not a block boundary: the block holds its own
    // newlines, so splitting here would cut one code block into two. Kept inside the
    // matrix rather than special-cased at the call site, so this table stays the whole
    // truth about what an inputType means.
    case "insertParagraph":
      return blockType === "code" ? { kind: "replace", lo, hi, text: "\n" } : { kind: "split", lo, hi };
    // Shift+Enter. Unsupported everywhere else (it falls through to the refusal below,
    // as it always has); inside a fence it is the same edit as Enter, and refusing it
    // there would be a refusal with nothing behind it.
    case "insertLineBreak":
      return blockType === "code" ? { kind: "replace", lo, hi, text: "\n" } : null;
    default:
      return null; // unknown/unsupported -> caller bails (counted). Matrix IS the supported set.
  }
};

// True iff EVERY offset in [lo,hi) currently carries `markType` (via
// attributesAt -- the same per-offset winner-op resolution the render/
// reconcile paths already trust). A collapsed span (hi<=lo) is vacuously NOT
// "fully marked" -- there's nothing to toggle, and the mark route bails on
// collapsed selections before ever reaching this helper anyway.
export const rangeFullyMarked = (doc: Doc, lo: number, hi: number, markType: string): boolean => {
  if (hi <= lo) return false;
  for (let o = lo; o < hi; o++) {
    if (attributesAt(doc, o)[markType] !== true) return false;
  }
  return true;
};

// Maps a boolean-mark gesture (beforeinput inputType OR a synthesized keydown from mount) to a
// mark Intent. Unlike intentOf, this needs `doc` to decide add vs remove:
// action is "remove" iff the WHOLE [lo,hi) range is already that mark,
// otherwise "add" (make the whole range that mark). A collapsed selection
// has nothing to toggle -> null, same bail contract as intentOf.
export const markIntentOf = (
  doc: Doc,
  markType: ToggleMark,
  lo: number,
  hi: number,
): Extract<Intent, { kind: "mark" }> | null => {
  if (lo === hi) return null;
  const action = rangeFullyMarked(doc, lo, hi, markType) ? "remove" : "add";
  return { kind: "mark", markType, action, lo, hi };
};

// The single link value covering [lo,hi), or undefined if the range is unlinked or
// spans differing link values (so the prompt only prefills when it's unambiguous).
export const uniformLinkValue = (doc: Doc, lo: number, hi: number): string | undefined => {
  if (hi <= lo) return undefined;
  const first = attributesAt(doc, lo)["link"];
  if (typeof first !== "string") return undefined;
  for (let o = lo + 1; o < hi; o++) if (attributesAt(doc, o)["link"] !== first) return undefined;
  return first;
};

// Composition (IME) events must not be intercepted mid-composition -- their
// preventDefault would break IME input entirely. Reconciling after
// compositionend is M3.3; for now these are recorded as escapes.
export const isComposition = (inputType: string): boolean =>
  inputType.startsWith("insertComposition") || inputType === "deleteCompositionText";
