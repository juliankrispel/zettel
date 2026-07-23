import { cellKey, pidEquals, type Doc, type PositionId, type Attrs } from "@zettel/model";
import type { ProjTree, BlockNode } from "@zettel/projection";

// Named so reconcile.ts's NodeMap (BlockNode -> { el, entry }) can reference the exact same
// per-block entry shape without duplicating it structurally.
export interface OffsetMapEntry { markerId: PositionId; inlines: { node: Node; len: number }[] }
export interface OffsetMap { blocks: Map<HTMLElement, OffsetMapEntry> }

const TAGS: Record<string, string> = { paragraph: "p", heading: "h1", "list-item": "li", blockquote: "blockquote", list: "ul" };
export const blockTag = (blockType: string): string => TAGS[blockType] ?? "p";

// The single source of truth for the `data-z` key format, shared by render.ts (which writes
// it) and reconcile.ts (which both writes and reads it to match blocks across reconciles).
export const zid = (id: PositionId): string => `${id.agent}:${id.counter}`;

// Canonical inline-mark nesting: OUTER first. strong wraps em.
const MARK_TAGS: readonly (readonly [attr: string, tag: string])[] = [["bold", "strong"], ["italic", "em"]];

// Allow only safe href schemes; the projection keeps the raw value, the VIEW sanitizes here.
// Blocks javascript:/data:/vbscript: (incl. case + control-char/whitespace obfuscation).
export const safeHref = (url: unknown): string | undefined => {
  if (typeof url !== "string" || url.length === 0) return undefined;
  // strip ASCII control chars (\u0000-\u001F) and spaces before scheme-sniffing (the classic
  // javascript: obfuscation trick: "java\tscript:", "  javascript:", etc.)
  const stripped = url.replace(/[\u0000-\u0020]/g, ""); // remove ASCII control chars + spaces
  const m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(stripped);
  if (m) {
    const scheme = m[1]!.toLowerCase();
    if (scheme !== "http" && scheme !== "https" && scheme !== "mailto") return undefined;
  }
  // no scheme => relative (or fragment/query) => allowed
  return url;
};

// Wraps `core` in fresh mark elements per `attrs`, canonically nested (strong outside
// em). Returns the outermost wrapper, or `core` itself when no marks apply. `core` is
// normally the bare text node, but may already be a `<span class>` decoration wrapper
// (see captureInline) -- marks always wrap OUTSIDE the decoration span.
// Boolean marks ONLY -- the valued `link` mark is handled separately by captureInline, which
// coalesces consecutive runs sharing the same link value under one shared <a> (see below)
// rather than wrapping each run's marks in its own anchor.
const wrapMarks = (core: Node, attrs: Attrs): Node => {
  let node: Node = core;
  for (let i = MARK_TAGS.length - 1; i >= 0; i--) { // innermost first, so the last (i=0) wrap is outermost
    const [attr, tag] = MARK_TAGS[i]!;
    if (attrs[attr] === true) {
      const w = document.createElement(tag);
      w.appendChild(node);
      node = w;
    }
  }
  return node;
};

// Reads a run's `link` attr value, or undefined when absent/empty/non-string (island runs,
// whose attrs are always `{}`, likewise yield undefined).
const linkOf = (attrs: Attrs): string | undefined => {
  const link = attrs["link"];
  return typeof link === "string" && link.length > 0 ? link : undefined;
};

// Reads a run's `class` attr value (decoration overlay, Task 1-2), or undefined when
// absent/empty/non-string. Mirrors linkOf.
const classOf = (attrs: Attrs): string | undefined => {
  const c = attrs["class"];
  return typeof c === "string" && c.length > 0 ? c : undefined;
};

// A deleted TextNode's deleter agent → a CSS-class slug for `del-author-<slug>`
// (the showDeleted reading colours struck text by its deleter). Non-string / empty
// ⇒ undefined ⇒ a bare <del> with no colour class.
const slugOf = (deletedBy: unknown): string | undefined => {
  if (typeof deletedBy !== "string" || deletedBy.length === 0) return undefined;
  const s = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.length > 0 ? s : undefined;
};

// The live (non-tombstoned) ids from a table island's full id list + its dead-set (TableProps'
// rowIds/deletedRows or colIds/deletedCols, forwarded verbatim onto IslandNode.props by
// projection -- see segment.ts's island branch). Recomputed here rather than read off the
// IslandNode (option (a) from the task brief: no projection change) -- `grid`'s row/col order
// already matches this exact same live filter, so `liveIds(rowIds,deletedRows)[i]` is grid
// row i's rowId.
const liveIds = (all: readonly PositionId[], dead: readonly PositionId[] | undefined): PositionId[] =>
  all.filter((p) => !(dead ?? []).some((d) => pidEquals(d, p)));

// Builds a fresh `<table>` shell for a "table" IslandNode: one `<tr>` per grid row, one
// `ce=true` `<td>` per cell keyed `data-z-cell="<islandId>|<slotId>"`, its interior rendered
// via `renderBlock` same as top-level content. Each cell gets its OWN throwaway OffsetMap
// that this function's caller (captureInline) never merges into the root's OffsetMap -- the
// root records the whole table as ONE opaque inline position (an island is one live offset;
// see the table branch in captureInline below), so the root's caret/offset space never sees
// a cell-interior node. Task 6 gives each cell its own live OffsetMap when it mounts a
// binding; this render is otherwise static.
const buildTableElement = (
  id: PositionId,
  props: Readonly<Record<string, unknown>>,
  grid: readonly (readonly ProjTree[])[],
): HTMLTableElement => {
  const table = document.createElement("table");
  table.setAttribute("data-z-island", zid(id));
  table.setAttribute("contenteditable", "false");
  const rowIds = liveIds((props["rowIds"] as PositionId[] | undefined) ?? [], props["deletedRows"] as PositionId[] | undefined);
  const colIds = liveIds((props["colIds"] as PositionId[] | undefined) ?? [], props["deletedCols"] as PositionId[] | undefined);
  for (let r = 0; r < grid.length; r++) {
    const tr = document.createElement("tr");
    const row = grid[r]!;
    for (let c = 0; c < row.length; c++) {
      const rowId = rowIds[r], colId = colIds[c];
      const slotId = rowId && colId ? cellKey(rowId, colId) : `${r}:${c}`; // defensive: grid/id-list length mismatch shouldn't happen
      const td = document.createElement("td");
      td.setAttribute("contenteditable", "true");
      td.setAttribute("data-z-cell", `${zid(id)}|${slotId}`);
      const cellMap: OffsetMap = { blocks: new Map() }; // throwaway -- root map never merges this
      for (const child of row[c]!.children) td.appendChild(renderBlock(child, cellMap));
      tr.appendChild(td);
    }
    table.appendChild(tr);
  }
  return table;
};

// Builds the inline (text/placeholder) DOM nodes for `b.inline` into `el`, along with the
// caret-filler <br> when the block is a childless leaf with no own text. Returns the
// (node,len) capture read into the block's OffsetMap entry. Shared by render.ts's create path
// and reconcile.ts's patch path so the OffsetMap shape is identical regardless of which one
// built it.
//
// `existing`, when given, lets a patch reuse the block's PREVIOUS text nodes and <br>
// positionally (updating `.data` only where it differs) instead of always creating fresh
// ones — this is what lets reconcile preserve inline-node identity across a text-only edit.
// Omit it (render's create path, and reconcile's tag-change path building a brand-new
// element) to always create fresh nodes. `existing.islands`, when given, similarly lets a
// patch reuse a previous table-island's `<table>` element (and its ENTIRE interior)
// verbatim, keyed by its `data-z-island` value -- see the table branch below.
//
// Deliberately does NOT touch `map` itself: callers must call `map.blocks.set(el, ...)` only
// AFTER recursing into `b.children` (see findBlock in selection.ts, which relies on map.blocks
// iterating in post-order — every child block's entry before its parent's — to resolve a DOM
// node to its deepest containing block without extra depth-tracking).
export const captureInline = (
  el: HTMLElement,
  b: BlockNode,
  existing?: { readonly texts: readonly Text[]; readonly br: HTMLBRElement | undefined; readonly islands?: ReadonlyMap<string, HTMLElement> },
): { node: Node; len: number }[] => {
  const existingTexts = existing?.texts ?? [];
  const existingIslands = existing?.islands;
  const usedIslandKeys = new Set<string>();
  let ti = 0; // index into existingTexts -- advances only for non-table-island inline items (a
  // table island consumes NO existingTexts slot; see the table branch below), so it can drift
  // from the loop index `i` once a table island has been seen.
  const inlines: { node: Node; len: number }[] = [];
  let anyText = false;
  // The anchor currently open for coalescing, and the link value it was opened for. A run
  // whose link matches `openLink` gets appended INTO `openAnchor` instead of getting its own
  // <a> -- this is what turns link[1,10)+bold[4,7)'s three projected runs (link / link+bold /
  // link) back into ONE continuous anchor with a nested <strong>, instead of three adjacent
  // <a> elements. Any run with a different (or absent) link value closes it.
  let openAnchor: HTMLAnchorElement | undefined;
  let openLink: string | undefined;
  for (let i = 0; i < b.inline.length; i++) {
    const inl = b.inline[i]!;
    // "table" island: a `ce=false` <table> shell with `ce=true` cell hosts (see
    // buildTableElement above), reused verbatim (interior untouched) when a previous
    // generation's table with the same islandId is available. This is BEFORE the generic
    // placeholder branch below, which still handles every OTHER (non-table) island/inline-object.
    if (inl.kind === "island" && inl.islandType === "table" && inl.grid) {
      openAnchor = undefined; // an island can't sit inside a coalesced link run
      openLink = undefined;
      const key = zid(inl.id);
      usedIslandKeys.add(key);
      const table = existingIslands?.get(key) ?? buildTableElement(inl.id, inl.props, inl.grid);
      el.appendChild(table); // reused table: this just relocates it back into position (a no-op
      // move when it's already there); its interior is NEVER touched here.
      inlines.push({ node: table, len: 1 }); // ONE opaque inline position, same as a live island offset
      anyText = true;
      continue;
    }
    // inline-object / island: tracer prose-only — render a placeholder text node (islands are M4)
    const target = inl.kind === "text" ? inl.text : "￼";
    const node = existingTexts[ti] ?? document.createTextNode(target);
    if (node.data !== target) node.data = target;
    // Decoration (`class` attr) wraps the text node in an INNERMOST <span class> --
    // before marks, so marks wrap the span (e.g. <strong><span class="kw">…</span></strong>).
    // Re-wrapped fresh every time (no reuse across a class change), same as marks below.
    // `node` itself -- what gets recorded into `inlines` below -- is untouched: the
    // OffsetMap always records the TEXT node, never the span.
    let core: Node = node;
    const cls = inl.kind === "text" ? classOf(inl.attrs) : undefined;
    if (cls !== undefined) {
      const s = document.createElement("span");
      s.className = cls;
      s.appendChild(node);
      core = s;
    }
    // Wrap by boolean marks (bold->strong, italic->em, canonically nested); bare
    // text/span node when unmarked. Re-wrapped fresh every time — the wrapper is cheap; the
    // TEXT node identity (recorded below) is what selection needs preserved across reconcile.
    let inner = inl.kind === "text" ? wrapMarks(core, inl.attrs) : node;
    // showDeleted reading: a tombstoned text node is struck through. <del> is the
    // semantic strike; `del-author-<slug>` colours it by its deleter. Deleted nodes
    // carry no marks/link/class (Task 1 emits only {deleted, deletedBy}), so `inner`
    // here is the bare text node — the <del> is its sole wrapper. Live nodes never
    // enter this branch, so the live editor's DOM has no <del>.
    if (inl.kind === "text" && inl.attrs["deleted"] === true) {
      const del = document.createElement("del");
      const slug = slugOf(inl.attrs["deletedBy"]);
      if (slug !== undefined) del.className = `del-author-${slug}`;
      del.appendChild(inner);
      inner = del;
    }
    const link = inl.kind === "text" ? linkOf(inl.attrs) : undefined;
    if (link !== undefined) {
      if (!openAnchor || openLink !== link) {
        // Blocked scheme => <a> with no href (inert, no href) so the text/selection is
        // unaffected. New anchor is appended to `el` now, OUTERMOST relative to `inner`'s marks.
        openAnchor = document.createElement("a");
        const href = safeHref(link);
        if (href !== undefined) openAnchor.setAttribute("href", href);
        el.appendChild(openAnchor);
        openLink = link;
      }
      openAnchor.appendChild(inner);
    } else {
      openAnchor = undefined;
      openLink = undefined;
      el.appendChild(inner);
    }
    inlines.push({ node, len: target.length });
    anyText = anyText || target.length > 0;
    ti++;
  }
  for (let i = ti; i < existingTexts.length; i++) existingTexts[i]!.remove();
  // Any previous-generation table island not re-matched above (its islandId is no longer
  // among `b.inline`, e.g. removed) is genuinely gone — remove its shell from the DOM.
  if (existingIslands) for (const [key, tableEl] of existingIslands) if (!usedIslandKeys.has(key)) tableEl.remove();

  // Caret filler only for a leaf block with no own text: a container (has children)
  // gets no <br>, since a real child block element exists for the caret to land on.
  const needsBr = !anyText && b.children.length === 0;
  if (needsBr) el.appendChild(existing?.br ?? document.createElement("br"));
  else if (existing?.br) existing.br.remove();

  return inlines;
};

// Fully renders a fresh element for `b` (and its children) with no reuse. Exported so
// reconcile.ts can build brand-new subtrees (inserted blocks) the same way render.ts does,
// keeping the two code paths identical.
export const renderBlock = (b: BlockNode, map: OffsetMap): HTMLElement => {
  const el = document.createElement(blockTag(b.blockType));
  el.setAttribute("data-z", zid(b.id));
  const inlines = captureInline(el, b);
  for (const child of b.children) el.appendChild(renderBlock(child, map));
  map.blocks.set(el, { markerId: b.id, inlines });
  return el;
};

export const render = (_doc: Doc, tree: ProjTree): { root: HTMLElement; map: OffsetMap } => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  const map: OffsetMap = { blocks: new Map() };
  for (const b of tree.children) root.appendChild(renderBlock(b, map));
  return { root, map };
};
