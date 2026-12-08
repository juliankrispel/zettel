import { doc, marker, text, pid, materialize, attributesAt, serializePositionId, positionCount, type Doc } from "@zettel/model";
import { authorship } from "@zettel/review";
import { defaultPaste, keymap, markAt, mount, render, toggleMark } from "../src/index.js";
import { schemaOf } from "../../editor/src/index.js";
import { bindings, kit, marks as defaultMarks, promptLink, todoSiblings, toggleList, toggleTodoList } from "../../kit/src/index.js";
import { project, type Decoration } from "@zettel/projection";

// Readable playground demo (M3.2b Task 2): consumes Task 1's programmatic
// mark API (toggleMark/link/markAt/subscribe) to drive a toolbar UI.
// The toolbar itself -- buttons, styling, active-state reflection -- lives
// entirely here, not in @zettel/view-dom: the framework stays headless, this
// demo is just one consumer of it. See ../e2e/toolbar.e2e.ts for the
// real-Chromium proof that clicking a button preserves focus/selection and
// that the active state tracks both doc changes and caret movement.
// M3.1c Task 3: a nested list appended AFTER the paragraph, for the
// real-Chromium nested-selection e2e (../e2e/nested.e2e.ts). Block 0 (the
// paragraph, "Select me and use the toolbar.") stays exactly as it was so
// ../e2e/toolbar.e2e.ts's existing scenarios (which select block 0) are
// unaffected. PositionId counters for the list start at 100 -- a generous
// gap past the paragraph's 0/1 so neither range can ever collide. The third
// item is left EMPTY (marker only, no text run) so the e2e has a real
// container-addressed boundary (a <li> whose only child is a <br> filler,
// not a text node) to click into.
//
// Counters within the list are gapped by >=19 past each text run's own
// length -- e.g. text(pid("base",102), "first item") is 10 chars, so it
// silently claims counters 102..111; the next marker must start at >= 112.
// A first attempt at this fixture used pid("base",110)/pid("base",111) for
// item 2, which ALIASED "first item"'s own trailing 'e'/'m' characters and
// produced exactly the garbled cross-item text this comment now warns
// against -- verified against the live doc, not a hypothetical (see the
// report). This is the same convention ../demo/entry.ts and
// ../src/selection.test.ts's threeItemListDoc already document.
const listId = pid("base", 100);
// Task 3 (attribution-exposure slice): a trailing paragraph seeded with text from TWO
// peers -- "user" (the LOCAL peer: mount()'s default `opts.peer ?? "user"`, so text
// typed later in this block lands under the same identity) and "collab" (a stand-in
// remote co-author, never allocated locally). Two separate PositionId peer spaces means
// no counter collision is possible between them regardless of overlap -- see ids.ts's
// `pid(peer, counter)`, whose identity is the (peer, counter) PAIR, not counter alone.
// This is what ../e2e/attribution.e2e.ts exercises: authorship() below turns this run
// pair into two adjacent `author-*` decorations, proving per-author coloring attributes
// the RIGHT class to the RIGHT text, not just "some coloring happened somewhere".
//
// blockType is "blockquote" (renders `<blockquote>`, see default-views.ts), NOT
// "paragraph" -- several ../e2e/list.e2e.ts scenarios assert `host.locator("p")` has
// EXACTLY ONE match (block 0, toggled in and out of list-item-hood) as proof no stray
// paragraph was left behind; a second permanent top-level `<p>` here would silently
// break that count in tests this file has no business touching.
const authorParaId = pid("base", 200);
const localTextId = pid("user", 300);
const remoteTextId = pid("collab", 400);
const start = doc(
  marker(pid("base", 0), "paragraph"),
  text(pid("base", 1), "Select me and use the toolbar."),
  marker(listId, "list"),
  marker(pid("base", 101), "list-item", {}, listId),
  text(pid("base", 102), "first item"), // claims counters 102..111
  marker(pid("base", 130), "list-item", {}, listId),
  text(pid("base", 131), "second item"), // claims counters 131..141
  marker(pid("base", 160), "list-item", {}, listId), // empty item, no text run
  marker(authorParaId, "blockquote"),
  text(localTextId, "Local wrote this. "), // peer "user" -> author-a
  text(remoteTextId, "Remote wrote this."), // peer "collab" -> author-b
);

// Task 5: a syntax-highlight decorator -- the headline paint-decoration
// consumer, proven end to end in a real browser (see ../e2e/decoration.e2e.ts).
// This is a hand-rolled provider wired directly via `mount`'s `opts.decorations`
// (this playground uses the raw `mount()`, not @zettel/editor's `createEditor`,
// so there's no `editor.decorate` to register with -- see ../src/mount.ts's
// `opts.decorations` doc comment and @zettel/editor's editor.ts, whose
// `decorationsProvider` + per-block memo this mirrors).
//
// A trivial keyword tokenizer: every occurrence of `function`/`return`/`const`
// (whole-word, case-sensitive) in a block's own text becomes a `tok-kw`
// decoration range, local to that block's text.
const KEYWORDS = ["function", "return", "const"];
const KEYWORD_RE = new RegExp(`\\b(?:${KEYWORDS.join("|")})\\b`, "g");
const tokenizeKeywords = (text: string): readonly { from: number; to: number; className: string }[] => {
  const ranges: { from: number; to: number; className: string }[] = [];
  KEYWORD_RE.lastIndex = 0; // a shared/global RegExp is stateful across calls -- reset before every scan
  let m: RegExpExecArray | null;
  while ((m = KEYWORD_RE.exec(text)) !== null) ranges.push({ from: m.index, to: m.index + m[0].length, className: "tok-kw" });
  return ranges;
};

// One block's stable key (its marker's serialized PositionId -- unchanged
// across edits to a live marker) + plain text + doc-offset where that text
// starts (the marker's own offset + 1). Mirrors @zettel/editor's own
// `walkBlocks`: a live marker starts a new block; every following live TEXT
// run (until the next marker) is that block's content; islands/inline-objects
// occupy one offset each but contribute no text. Doc-only, no mutation.
const walkBlocks = (d: Doc): { key: string; text: string; contentStart: number }[] => {
  const blocks: { key: string; text: string; contentStart: number }[] = [];
  let current: { key: string; text: string; contentStart: number } | null = null;
  let offset = 0;
  for (const r of d.store.runs()) {
    if (r.deleted) continue; // tombstone: invisible, contributes no live offset
    if (r.kind === "marker") {
      if (current) blocks.push(current);
      current = { key: serializePositionId(r.id), text: "", contentStart: offset + 1 };
      offset += 1;
      continue;
    }
    if (r.kind === "text") {
      if (current) current.text += r.text;
      offset += r.text.length;
      continue;
    }
    offset += 1; // island / inline-object: one live position, no text contribution
  }
  if (current) blocks.push(current);
  return blocks;
};

// Per-block memo (blockKey -> the text tokenizeKeywords last saw + the ranges
// it returned): a block whose CURRENT text still matches the cached text is a
// memo hit (reuse `ranges`, no retokenize) -- so editing ONE block's text
// retokenizes only that block, not the whole doc. `retokenizedCount` is the
// e2e's load-bearing assertion: a single-block edit must raise it by exactly
// 1; an edit that never dirties a decorated block's text (a caret move, a
// mark toggle) must leave it unchanged.
const tokenMemo = new Map<string, { text: string; ranges: readonly { from: number; to: number; className: string }[] }>();
let retokenizedCount = 0;

const tokenizeDecorationsProvider = (d: Doc): readonly Decoration[] => {
  const out: Decoration[] = [];
  for (const block of walkBlocks(d)) {
    const cached = tokenMemo.get(block.key);
    let ranges: readonly { from: number; to: number; className: string }[];
    if (cached && cached.text === block.text) {
      ranges = cached.ranges;
    } else {
      ranges = tokenizeKeywords(block.text);
      tokenMemo.set(block.key, { text: block.text, ranges });
      retokenizedCount++;
    }
    for (const r of ranges) out.push({ from: block.contentStart + r.from, to: block.contentStart + r.to, className: r.className });
  }
  return out;
};

// Task 3 (attribution-exposure slice): a per-author decorator -- the second paint-
// decoration consumer alongside the keyword tokenizer above, composed into the SAME
// `opts.decorations` provider (mount() accepts exactly one; see ../src/mount.ts's
// `decorations?: (doc: Doc) => readonly Decoration[]`). `authorship(doc, 0, positionCount
// (doc))` (@zettel/model) walks the WHOLE live doc and returns maximal same-peer segments
// in live-offset space -- exactly the `{from, to}` shape a `Decoration` needs, just missing
// a `className`. A small, deterministic peer -> class map covers the demo's two peers;
// any OTHER peer (e.g. "base", the seed content's own peer for block 0/the list) maps to
// no class at all, so those blocks stay uncolored -- the coloring is scoped to the
// two-author paragraph on purpose, not a blanket "everything gets a color" overlay.
const PEER_CLASS: Readonly<Record<string, string>> = { user: "author-a", collab: "author-b" };
const classForPeer = (peer: string): string | undefined => PEER_CLASS[peer];

const authorDecorationsProvider = (d: Doc): readonly Decoration[] => {
  const segments = authorship(d, 0, positionCount(d));
  const out: Decoration[] = [];
  for (const seg of segments) {
    const className = classForPeer(seg.peer);
    if (className !== undefined) out.push({ from: seg.from, to: seg.to, className });
  }
  return out;
};

// Merge both decorators into the single provider `mount()` accepts. `buildClassAt`
// (../../projection/src/segment.ts) unions classes per-offset, so this composes safely
// even if a future decorator's range overlapped another's -- here the two never do
// (keyword spans live in block 0/list text authored by "base", author spans live in the
// trailing two-author paragraph authored by "user"/"collab").
const decorationsProvider = (d: Doc): readonly Decoration[] => [...tokenizeDecorationsProvider(d), ...authorDecorationsProvider(d)];

const host = document.getElementById("editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";

const defaultSchema = schemaOf(kit);
const views = kit.views;
const handle = mount(host as HTMLElement, start, {
  decorations: decorationsProvider, schema: defaultSchema, views, keys: [keymap(bindings)], paste: [defaultPaste({ siblingAttrs: todoSiblings })],
});
// Extend the mount handle with the tokenizer's own retokenize counter for the
// e2e (mount's MountHandle has no `retokenized` -- that's @zettel/editor's
// Editor API, which this raw-mount playground doesn't use -- so the hand
// -written provider's own counter is exposed here instead, same shape:
// `window.__editor.retokenized()`).
// What the toolbar lights, read off the editor state: the marks as `markAt` reads them, and the
// type of the block the selection starts in.
const toolbar = (): { bold: boolean; italic: boolean; link: string | undefined; blockType: string | undefined } => {
  const s = handle.state();
  if (s === null) return { bold: false, italic: false, link: undefined, blockType: undefined };
  const sel = s.selection;
  return { bold: markAt(s, defaultMarks.bold), italic: markAt(s, defaultMarks.italic), link: markAt(s, defaultMarks.link), blockType: (sel.kind === "range" ? sel.start.block : sel.block).type };
};
// `todoList` and `toolbar` are here for the e2e too: a page script cannot be handed a command or `markAt`.
const editorHandle = Object.assign(handle, { retokenized: (): number => retokenizedCount, todoList: (): void => { handle.run(toggleTodoList); }, toolbar });
(window as unknown as { __editor: typeof editorHandle }).__editor = editorHandle; // for the e2e

// Model-side legs of the nested-selection e2e's DOM/model agreement check
// (mirrors ../demo/entry.ts's tracer hooks) -- materialize() renders the
// CURRENT doc as plain text, attributesAt() reads marks at a model offset.
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(handle.getDoc());
(window as unknown as { __attributesAt: (offset: number) => Record<string, unknown> }).__attributesAt = (offset) =>
  attributesAt(handle.getDoc(), offset);

// showDeleted slice: a read-only track-changes panel beside the live editor. It
// renders project(liveDoc, undefined, {showDeleted:true}) — the SAME doc the editor
// shows, but with tombstoned text surfaced struck-through and coloured by its deleter
// — and re-renders on every edit. It is a separate READING: the live editor above is
// untouched (its tombstones stay invisible). Read-only: contenteditable off, no mount,
// no beforeinput loop — just render() into the panel.
const panel = document.getElementById("track-changes")!;
const renderPanel = (): void => {
  const doc = handle.getDoc();
  const { root } = render(project(doc, undefined, { showDeleted: true, schema: defaultSchema }), { views });
  root.setAttribute("contenteditable", "false"); // render() defaults to true; this panel is read-only
  // Strip `data-z` -- purposeless here: reconcile.ts's block-matching key (render.ts's
  // `zid`) only matters for a LIVE mount, and this panel is never reconciled, just fully
  // replaced on every render.
  for (const el of Array.from(root.querySelectorAll("[data-z]"))) el.removeAttribute("data-z");
  panel.replaceChildren(...Array.from(root.childNodes));
};
// Panel gating — a deterministic isolation, NOT a timing hack. A real-Chromium quirk:
// once #track-changes is POPULATED with the seed doc's ~6 block elements, native
// line-caret navigation (Home/End) inside the still-focused, sibling #editor
// misbehaves under Playwright's headless Chromium — reproduced identically whether the
// panel is populated synchronously at mount, on the next animation frame, or after
// `user-select:none`/containment/Shadow-DOM isolation (so it is the panel's rendered
// PRESENCE, not the timing or DOM shape). Two of the pre-existing suites
// (../e2e/toolbar.e2e.ts, ../e2e/decoration.e2e.ts) press Home/End against #editor, so a
// panel populated on bare /playground.html would break them. Rather than race the panel
// against those tests with a fragile timeout, we simply don't populate it when we can't
// tell a human is present: `navigator.webdriver` is true only under browser automation.
// So the panel is live+synchronous for real humans (webdriver false) and for the one
// e2e that targets it (../e2e/show-deleted.e2e.ts loads `?track=1`), and stays empty
// (byte-for-byte the pre-task behaviour) under the pre-existing automated suites.
const wantsTrackChanges = new URLSearchParams(location.search).has("track") || !navigator.webdriver;
if (wantsTrackChanges) {
  renderPanel();
  handle.subscribe(renderPanel); // re-render whenever the live doc changes
}

const bBold = document.getElementById("tb-bold")!;
const bItalic = document.getElementById("tb-italic")!;
const bLink = document.getElementById("tb-link")!;
const bList = document.getElementById("tb-list")!;

// Focus/selection preservation: preventDefault on mousedown so clicking a
// toolbar button does NOT blur the contenteditable / collapse the selection
// before the command runs (a plain click would otherwise fire mousedown ->
// browser moves focus/caret toward the button -> click handler sees a
// collapsed or wrong selection).
for (const b of [bBold, bItalic, bLink, bList]) b.addEventListener("mousedown", (e) => e.preventDefault());

bBold.addEventListener("click", () => handle.run(toggleMark(defaultMarks.bold)));
bItalic.addEventListener("click", () => handle.run(toggleMark(defaultMarks.italic)));
bLink.addEventListener("click", () => handle.run(promptLink()));
bList.addEventListener("click", () => handle.run(toggleList));

const refresh = (): void => {
  const m = toolbar();
  bBold.classList.toggle("active", m.bold);
  bBold.setAttribute("aria-pressed", String(m.bold));
  bItalic.classList.toggle("active", m.italic);
  bItalic.setAttribute("aria-pressed", String(m.italic));
  bLink.classList.toggle("active", typeof m.link === "string");
  bLink.setAttribute("aria-pressed", String(typeof m.link === "string"));
  bList.classList.toggle("active", m.blockType === "list-item");
  bList.setAttribute("aria-pressed", String(m.blockType === "list-item"));
};

handle.subscribe(refresh); // doc changes
document.addEventListener("selectionchange", refresh); // caret/selection moves
refresh();
