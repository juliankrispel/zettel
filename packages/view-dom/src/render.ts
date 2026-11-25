import { attributesAt, canonicalJson, markAuthorOf, offsetOf, pidEquals, resolveAmongSiblings, serializePositionId, EMPTY_ATTRS, type Doc, type PositionId, type Attrs } from "@zettel/model";
import type { ProjTree, BlockNode, ChildNode, ShadowNode } from "@zettel/projection";
import { getIslandView } from "./islands/island-registry.js";
import type { IslandRenderCtx } from "./islands/island-registry.js";

// Named so reconcile.ts's NodeMap (BlockNode -> { el, entry }) can reference the exact same
// per-block entry shape without duplicating it structurally.
export interface OffsetMapEntry { markerId: PositionId; inlines: { node: Node; len: number }[] }
export interface OffsetMap { blocks: Map<HTMLElement, OffsetMapEntry> }
export const DETAILS_TOGGLE_ATTR = "data-z-details-toggle";

const TAGS: Record<string, string> = { paragraph: "p", heading: "h1", "heading-2": "h2", "heading-3": "h3", "list-item": "li", blockquote: "blockquote", list: "ul", "ordered-list": "ol", code: "pre", details: "details" };
export const blockTag = (blockType: string): string => TAGS[blockType] ?? "p";

export const inlineHostForBlock = (el: HTMLElement, b: BlockNode): HTMLElement => {
  if (b.blockType !== "details") return el;
  const existing = Array.from(el.children).find((child) => child.tagName === "SUMMARY") as HTMLElement | undefined;
  const summary = existing ?? document.createElement("summary");
  if (existing === undefined) el.prepend(summary);
  if (summary.querySelector(`:scope > [${DETAILS_TOGGLE_ATTR}]`) === null) {
    const toggle = document.createElement("button");
    toggle.type = "button";
    toggle.className = "z-details-toggle";
    toggle.setAttribute(DETAILS_TOGGLE_ATTR, "true");
    toggle.setAttribute(CARD_PART_ATTR, "true");
    toggle.setAttribute("contenteditable", "false");
    const sync = (): void => {
      const open = (el as HTMLDetailsElement).open;
      toggle.setAttribute("aria-label", open ? "Collapse details" : "Expand details");
      toggle.setAttribute("aria-expanded", String(open));
    };
    toggle.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      (el as HTMLDetailsElement).open = !(el as HTMLDetailsElement).open;
      sync();
    });
    sync();
    summary.prepend(toggle);
  }
  return summary;
};

// The single source of truth for the `data-z` key format, shared by render.ts (which writes
// it) and reconcile.ts (which both writes and reads it to match blocks across reconciles).
export const zid = (id: PositionId): string => `${id.agent}:${id.counter}`;

// Blocks carry two names for two boundaries: data-z remains the view's compact internal
// reconciliation key, while id is the canonical handle accepted and emitted by the CLI.
// Keeping both writes together prevents fresh render and replacement paths from drifting.
export const setBlockIdentity = (el: HTMLElement, id: PositionId): void => {
  el.setAttribute("data-z", zid(id));
  el.id = serializePositionId(id);
};

// Ordered-list numbering is container state, stored on the container marker. Read it from
// the record rather than inferring it from the first item: the item text no longer contains
// the trigger after the input rule consumes `2.`.
export const syncOrderedListStart = (el: HTMLElement, b: BlockNode, doc?: Doc): void => {
  if (b.blockType !== "ordered-list") return;
  const off = doc === undefined ? null : offsetOf(doc, b.id);
  const start = off === null || doc === undefined ? undefined : attributesAt(doc, off)["start"];
  if (typeof start === "number" && Number.isSafeInteger(start)) {
    el.setAttribute("start", String(start));
  } else {
    el.removeAttribute("start");
  }
};

// Canonical inline-mark nesting: OUTER first. strong wraps em wraps u wraps s wraps code. `code` is LAST,
// and that position is load-bearing: markdown's code span is literal — nothing formats
// inside it — so the <code> wrapper must be the innermost one (spec § 5.3).
const MARK_TAGS: readonly (readonly [attr: string, tag: string])[] = [
  ["bold", "strong"],
  ["italic", "em"],
  ["underline", "u"],
  // <s> means text that is no longer accurate/relevant. <del> is intentionally not used:
  // deletion is record liveness in Zettel, while this mark is presentation on live text.
  ["strikethrough", "s"],
  ["code", "code"],
];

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

// Wraps `core` (the bare text node) in fresh mark elements per `attrs`, canonically nested
// (strong outside em outside u outside s). Returns the outermost wrapper, or `core` itself when no marks apply.
// Marks are the INNERMOST layer: both valued wrappers -- the `link` mark's <a> and the
// decoration's <span class> -- are handled separately by captureInline, which coalesces
// consecutive runs sharing the same value under one shared element (see below) rather than
// wrapping each run in its own.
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

// A PROPOSAL'S PAINT (docs/superpowers/specs/2026-09-02-suggested-edits-design.md §5). Valued
// marks (the value is the thread handle), so `wrapMarks`'s boolean table cannot carry them.
// <ins>/<del> are the semantic pair for "proposed to add / proposed to remove"; the class keeps
// them distinct from the showDeleted reading's tombstone <del> (which carries `del-author-*`).
const wrapSuggest = (core: Node, attrs: Attrs): Node => {
  let node = core;
  for (const [attr, tag] of [["suggest-insert", "ins"], ["suggest-delete", "del"]] as const) {
    if (typeof attrs[attr] === "string") {
      const w = document.createElement(tag);
      w.className = "zsuggest";
      w.setAttribute("data-z-suggestion", attrs[attr]);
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

// The box's state is written as ATTRIBUTES as well as the `checked` property, on the box and on
// the item. A copy is serialized from attributes, never properties -- with the property alone
// every copied todo pasted unchecked -- and a selection that starts in an item's text leaves the
// box itself out of the copy while its <li> stays in, so the item carries the state too.
// Builds the checkbox and marks the host, but does NOT attach it: captureInline places every
// direct child of `el` through its minimal-move cursor, and a plain append here would land the
// box after whatever the stale-inline sweep left standing (an island shell), putting it last
// instead of first.
const taskCheckbox = (el: HTMLElement, checked: boolean): HTMLInputElement => {
  el.classList.add("z-task-list-item");
  el.setAttribute("data-z-checked", String(checked));
  const box = document.createElement("input");
  box.type = "checkbox";
  box.checked = checked;
  box.toggleAttribute("checked", checked);
  box.className = "z-task-checkbox";
  box.setAttribute("data-z-task-checkbox", "true");
  box.setAttribute("contenteditable", "false");
  box.setAttribute("aria-label", checked ? "Mark task incomplete" : "Mark task complete");
  return box;
};

// Question cards (Task 5, docs/question-cards spec, ruled 2026-08-17; fix round 1 addressed
// three review findings -- reconcile survival, perf, and a removal path, all noted at their
// exact spot below). A QUESTION is a list-item carrying the mark `kind=question`; its options
// live in a NESTED list under it, one list-item each -- two hops.

// The card's tap control on each OPTION, built exactly like appendTaskCheckbox above: a real
// <button>, not a checkbox, because choosing an option is an ACT (a later task wires the
// click), not a persistent toggle.
const QUESTION_TAP_ATTR = "data-z-option-tap";
const QUESTION_ASKED_ATTR = "data-z-question-asked";
const QUESTION_RULED_ATTR = "data-z-question-ruled";
const QUESTION_OTHER_ATTR = "data-z-question-other";
const QUESTION_OTHER_SLOT_ATTR = "data-z-question-other-slot";
// Fix round 1's amendment (Finding 1, concurrent half): set on the QUESTION when more than one
// sibling option carries a live `chosen` claim at once -- two hands ruled concurrently, a union
// merge neither writer could have prevented (see `resolveAmongSiblings`, @zettel/model). A
// stable hook so a reader (CSS, or a test) can ask "was this decided by one hand or two"
// without parsing the ruled span's own text.
const QUESTION_CONTESTED_ATTR = "data-z-question-contested";
const OPTION_RECOMMENDED_LABEL_ATTR = "data-z-option-recommended-label";
// A shared marker every question-card-OWNED node carries, in ADDITION to its own specific
// attribute above -- so reconcile.ts's partitionChildren (which owns the generic inline-content
// sweep between reconcile passes) can give this feature's nodes ONE escape branch instead of
// one per node kind, and a future card node added here doesn't also require a partitionChildren
// edit. Exported so reconcile.ts can check it without duplicating the literal string (unlike
// "data-z-task-checkbox", which IS duplicated across both files -- that precedent was fine when
// there was exactly one such string; four made a shared export worth it).
export const CARD_PART_ATTR = "data-z-card-part";
const appendOptionTap = (
  el: HTMLElement,
  state: { readonly label: string; readonly pressed: boolean; readonly disabled?: boolean },
): void => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "z-option-tap";
  btn.setAttribute(QUESTION_TAP_ATTR, "true");
  btn.setAttribute(CARD_PART_ATTR, "true");
  btn.setAttribute("contenteditable", "false"); // the words stay editable; the control does not
  btn.setAttribute("aria-label", state.label);
  btn.setAttribute("aria-pressed", String(state.pressed));
  btn.textContent = state.label;
  btn.disabled = state.disabled === true;
  el.appendChild(btn);
};

const appendOtherAnswer = (el: HTMLElement): void => {
  const btn = document.createElement("button");
  btn.type = "button";
  btn.className = "z-question-other";
  btn.setAttribute(QUESTION_OTHER_ATTR, "true");
  btn.setAttribute(CARD_PART_ATTR, "true");
  btn.setAttribute("contenteditable", "false");
  btn.textContent = "Other…";
  btn.setAttribute("aria-label", "Give another answer");
  let slot = directChildWithAttr(el, QUESTION_OTHER_SLOT_ATTR);
  if (slot === undefined) {
    slot = document.createElement("div");
    slot.className = "z-question-other-slot";
    slot.setAttribute(QUESTION_OTHER_SLOT_ATTR, "true");
    slot.setAttribute(CARD_PART_ATTR, "true");
    slot.setAttribute("contenteditable", "false");
    el.appendChild(slot);
  }
  el.insertBefore(btn, slot);
};

// Finds the already-rendered descendant carrying marker `id`'s `data-z` key, by comparing
// `getAttribute` values rather than building a CSS-selector string from the key -- the same
// choice reconcile.ts's own `data-z` matching makes (its NodeMap is keyed off the attribute
// value, never a selector built from it): an agent id is arbitrary text, and nothing here
// should have to assume what characters a CSS attribute-selector string can safely carry.
const findByZid = (root: HTMLElement, id: PositionId): HTMLElement | null => {
  const want = zid(id);
  for (const cand of root.querySelectorAll<HTMLElement>("[data-z]")) {
    if (cand.getAttribute("data-z") === want) return cand;
  }
  return null;
};

// The one DIRECT child of `el` carrying `attr` -- never deeper, and never a CSS-selector
// string (same reasoning as findByZid above). Every card-owned node this file creates
// (asked/ruled/recommended-label spans, the tap button) is always a direct child of the
// element it decorates, so this is enough to find-and-clear them without a selector.
const directChildWithAttr = (el: HTMLElement, attr: string): HTMLElement | undefined => {
  for (const child of Array.from(el.children)) if (child.hasAttribute(attr)) return child as HTMLElement;
  return undefined;
};

// Strips every card node/attribute THIS function or its caller may have left on `el` (the
// question) and its options from a PRIOR pass. FINDING 3 (fix round 1): an element that stops
// being a question keeps its blockType (list-item), so reconcile.ts REUSES it rather than
// replacing it -- syncOrderedListStart's `else { el.removeAttribute("start") }` branch is the
// precedent (render.ts, above): stale state must be actively cleared, not merely left unset,
// because nothing else will ever remove it once the mark that justified it is retired.
const clearQuestionDecoration = (el: HTMLElement, b: BlockNode, preserveOtherSlot = false): void => {
  el.classList.remove("z-question-card");
  el.removeAttribute("data-z-question");
  el.removeAttribute(QUESTION_CONTESTED_ATTR);
  directChildWithAttr(el, QUESTION_ASKED_ATTR)?.remove();
  directChildWithAttr(el, QUESTION_RULED_ATTR)?.remove();
  directChildWithAttr(el, QUESTION_OTHER_ATTR)?.remove();
  if (!preserveOtherSlot) directChildWithAttr(el, QUESTION_OTHER_SLOT_ATTR)?.remove();
  for (const optionsList of b.children) {
    for (const opt of optionsList.children) {
      if (opt.blockType !== "list-item") continue; // Finding 2 bonus -- see decorateQuestion.
      const optEl = findByZid(el, opt.id);
      if (optEl === null) continue;
      optEl.removeAttribute("data-z-option");
      optEl.removeAttribute("data-z-chosen");
      optEl.removeAttribute("data-z-recommended");
      directChildWithAttr(optEl, OPTION_RECOMMENDED_LABEL_ATTR)?.remove();
      directChildWithAttr(optEl, QUESTION_TAP_ATTR)?.remove();
    }
  }
};

// A mark reaching the rendered element, read HERE at render time -- the `start` precedent
// above (syncOrderedListStart), not the `checked` one: `checked` is threaded through the
// PROJECTOR as a BlockNode field, at ~15 call sites. `kind`/`status`/`chosen`/`recommended`
// are read straight off the Doc instead, so nothing downstream of the projection needs to
// know a question is a question, and a later gate reads the SAME attributesAt fold this
// function does, rather than a second derivation that has to agree with it by hand. Per
// spec: absent `status`, or any value other than `decided`, is OPEN -- no third state.
//
// `doc` is OPTIONAL on `renderBlock`/`reconcileBlockInto`: an island facet's first shell render
// has only projected children. Editable slot hosts are subsequently reconciled by their nested
// binding with the slot Doc, so table-cell questions gain the same decoration and callbacks as
// root questions. An inert island interior with no binding keeps the lossless list shape.
//
// Finds its options by walking the BlockNode TREE (b.children, then THEIR children) -- not
// by threading extra state through renderBlock's own recursion, and not by re-deriving
// "effective parent" from raw marker/mark fields (which would miss every field-parented
// list-item, i.e. almost every real one -- `parentAt` reads only a `parent` MARK override,
// never a marker run's own `.parent` field). The projected tree has ALREADY resolved the
// two-hop containment (CONTAINMENT corrections, packages/projection/src/segment.ts) into this
// nesting by the time render.ts sees it, so reading b.children here is reading THAT
// resolution, not a second one.
//
// CALLED FROM BOTH render.ts's renderBlock AND reconcile.ts's reconcileBlockInto (fix round 1,
// Finding 1: it was construction-only before -- wired only into renderBlock, so the FIRST
// reconcile pass after a fresh render destroyed the card and nothing ever rebuilt it, because
// nothing called this on that path, and partitionChildren had no escape branch for its nodes
// so they were swept as ordinary stale inline content in the meantime. Both gaps are fixed
// here and in reconcile.ts's partitionChildren.).
/**
 * Could ANY block in this document be a question? Memoized per Doc.
 *
 * A Doc is immutable -- every edit produces a new one -- so this is keyed on identity and a
 * WeakMap lets the answer die with the document it describes. One markOps scan per Doc replaces
 * one attributesAt pass per parent list-item per repaint; see decorateQuestion for why that
 * matters and why the test is existence rather than LWW victory.
 */
const questionPossible = new WeakMap<Doc, boolean>();
const mayHoldAQuestion = (doc: Doc): boolean => {
  const known = questionPossible.get(doc);
  if (known !== undefined) return known;
  let possible = false;
  for (const op of doc.markOps) {
    // `?? true` is attributesAt's own reading of a valueless add, so an add with no value is a
    // `kind` of `true`, never "question" -- matching it here would resurrect the slow path for
    // every document carrying any other kind mark.
    if (op.type === "kind" && op.action === "add" && op.value === "question") { possible = true; break; }
  }
  questionPossible.set(doc, possible);
  return possible;
};

export const decorateQuestion = (el: HTMLElement, b: BlockNode, doc: Doc): void => {
  // FINDING 2 (perf, fix round 1): a question is a list-item, full stop -- short-circuit on
  // blockType BEFORE ever touching the doc, mirroring syncOrderedListStart's own blockType
  // guard above exactly. Without this, decorateQuestion cost one attributesAt/offsetOf pass
  // -- O(markOps), each op doing a resolveAnchor->offsetOf linear scan -- for EVERY block in
  // the document, not just list-items. Measured (jsdom, 300 paragraphs / 200 marks): 7ms ->
  // 432ms per render() with only this guard removed; see task-5-report.md for the re-measure.
  //
  // FINDING 2 BONUS: this pre-filter also made it a clean one-line addition (in
  // clearQuestionDecoration and the option loop below) to skip a non-list-item grandchild --
  // an explanatory nested blockquote under a question no longer gets treated as an option.
  if (b.blockType !== "list-item") return;

  // `wasQuestion` -- a DOM-only check, zero doc cost -- also gates a SECOND, cheap exit found
  // during fix round 1's own regression hunt: `incremental-gate.test.ts`'s "checked task
  // reconcile consumes projected checked state, not record-wide marker attrs" gate reconciles
  // 40 CHECKED (not question) list-items and asserts `attributesAt` is called ZERO times.
  // Every one of those is a LEAF (b.children.length === 0 -- refreshTaskCheckbox's own
  // fast-path condition requires exactly this), and under the ruled shape a question can
  // NEVER be a leaf: its options always live in a nested list that is itself a CHILD, so
  // `b.children.length === 0` proves "not a question" with zero doc cost, same as the
  // blockType check above. Skipped only when `!wasQuestion`: a list-item that WAS a question
  // could in principle have lost every child in one edit (its whole options list removed)
  // while its `kind` mark is still live -- rare, but `wasQuestion` catches it so
  // clearQuestionDecoration still runs and the stale `data-z-question` doesn't survive.
  const wasQuestion = el.hasAttribute("data-z-question");
  if (!wasQuestion && b.children.length === 0) return;

  // THE LEAF EXIT ABOVE CANNOT SEE A NESTED LIST, which is where real documents live. Its
  // condition is `b.children.length === 0`, so every list-item that OWNS a sub-list falls
  // through to the record-wide pass below -- question or not, on every repaint. In a deeply
  // nested board that is one offsetOf + attributesAt per parent item per KEYSTROKE: measured
  // 400 parents -> 400 attributesAt calls, ~16ms a keystroke, every call for a block that is
  // not a question. Reported as "typing has got slow, especially in deeply nested list items"
  // (2026-09-24); Gate 1b could not catch it because its corpus is all leaves, and Gate 1c is
  // the nested twin that does.
  //
  // `attributesAt` reads ONLY markOps (through resolvedClaims -- it never consults a marker
  // run's own attrs), so a document in which no op ever sets kind=question cannot resolve one
  // at any offset, and the whole pass is waste. Asking that question is a scan of markOps with
  // NO anchor resolution, memoized per Doc, so it costs once per document rather than once per
  // block. Deliberately conservative: it asks whether such an op EXISTS, not whether it still
  // wins its LWW key, so a superseded question keeps the old path rather than risking a second,
  // divergent reading of mark semantics here.
  if (!wasQuestion && !mayHoldAQuestion(doc)) return;

  const off = offsetOf(doc, b.id);
  const attrs = off === null ? EMPTY_ATTRS : attributesAt(doc, off);
  const isQuestion = attrs["kind"] === "question";

  // `wasQuestion` also gates clearQuestionDecoration's descendant walk so an ordinary
  // list-item that never was and isn't now a question -- e.g. one with an ordinary nested
  // sub-list, like the negative-arm fixture in question-card.test.ts -- never runs it.
  if (wasQuestion) clearQuestionDecoration(el, b, isQuestion);
  if (!isQuestion) return;

  const status: "open" | "decided" = attrs["status"] === "decided" ? "decided" : "open";
  el.setAttribute("data-z-question", status);
  el.classList.add("z-question-card");

  // THE ASKER. The question MARKER's own id -- the seat that minted it -- never a mark op:
  // there is no "asker" mark. `zettel rule`'s askerSeatOf reads exactly this field
  // (tools/zettel-cli/src/index.ts:150: `question.markerId.agent`).
  const asked = document.createElement("span");
  asked.setAttribute(QUESTION_ASKED_ATTR, "true");
  asked.setAttribute(CARD_PART_ATTR, "true");
  asked.setAttribute("contenteditable", "false"); // decoration, not tracked content -- see the tap button's own precedent
  asked.textContent = `Asked by ${b.id.agent}`;
  el.insertBefore(asked, el.firstChild);

  // THE OPTIONS -- two hops: b.children are the nested list(s); THEIR children are the
  // option list-items. `opt.blockType !== "list-item"` (Finding 2 bonus) skips anything else
  // nested there -- e.g. an explanatory blockquote under the question -- so it never gets
  // treated as a choosable option.
  //
  // `data-z-chosen` is NOT set inside this loop (fix round 1, Finding 1's amendment). The
  // record may lawfully hold more than one live `chosen` among the sibling options -- two
  // seats on two replicas each retiring every incumbent THEY could see (none) and adding their
  // own claim, unioned by a merge neither writer's transaction disagrees about being correct.
  // Setting the attribute on every option with a locally-true `chosen` (the OLD shape) let
  // arrival order decide which one a reader saw as "the" winner -- DOM order wearing a truth
  // costume. This loop only COLLECTS candidates; the winner is resolved once, after it, by
  // `resolveAmongSiblings` (the SAME stampCompare-max fold `zettel read --marks` uses).
  const optionCandidates: { el: HTMLElement; markerId: PositionId; markerOffset: number }[] = [];
  for (const optionsList of b.children) {
    for (const opt of optionsList.children) {
      if (opt.blockType !== "list-item") continue;
      const optEl = findByZid(el, opt.id);
      if (optEl === null) continue;
      const optOff = offsetOf(doc, opt.id);
      if (optOff === null) continue;
      const optAttrs = attributesAt(doc, optOff);
      optEl.setAttribute("data-z-option", "true");
      optionCandidates.push({ el: optEl, markerId: opt.id, markerOffset: optOff });
      if (optAttrs["recommended"] === true) {
        optEl.setAttribute("data-z-recommended", "true");
        const label = document.createElement("span");
        label.setAttribute(OPTION_RECOMMENDED_LABEL_ATTR, "true");
        label.setAttribute(CARD_PART_ATTR, "true");
        label.setAttribute("contenteditable", "false"); // decoration, not tracked content
        label.className = "z-option-recommended-label";
        label.textContent = "Recommended";
        optEl.insertBefore(label, optEl.firstChild);
      }
    }
  }

  // THE RESOLVED RULING -- singular is a property of the READING, not the record (fix round
  // 1, Finding 1's amendment). `resolveAmongSiblings` (@zettel/model) is the stampCompare-max
  // fold across every LIVE `chosen` claim among THIS question's own options -- the identical
  // fold `zettel read --marks` (tools/zettel-cli/src/block-marks.ts) uses, so the two surfaces
  // cannot disagree about which option won (gate 6). `data-z-chosen` is set on exactly ONE
  // option: the resolved winner, never every option that happens to carry a live claim.
  const resolved = resolveAmongSiblings(doc, "chosen", optionCandidates.map((c) => ({ markerId: c.markerId, markerOffset: c.markerOffset })));
  let chosenAgent: string | undefined;
  let chosenEl: HTMLElement | undefined;
  let contested = false;
  if (resolved !== undefined) {
    contested = resolved.contested;
    const winnerEntry = optionCandidates.find((c) => pidEquals(c.markerId, resolved.winner));
    if (winnerEntry !== undefined) {
      winnerEntry.el.setAttribute("data-z-chosen", "true");
      chosenEl = winnerEntry.el;
      // The CHOOSING hand is the winning `chosen` claim's OWN author -- markAuthorOf folds
      // doc.markOps with the identical LWW rule attributesAt itself uses
      // (packages/model/src/attribution.ts:42-54), so this is the SAME derivation
      // `zettel read --marks` would show, not a second one built by hand here.
      chosenAgent = markAuthorOf(doc, winnerEntry.markerOffset, "chosen");
    }
  }
  if (contested) el.setAttribute(QUESTION_CONTESTED_ATTR, "true");

  // Choice is an explicit control, never the editable prose itself. Keep the author's option
  // order intact: recommendation is metadata, not permission for the view to rewrite sequence.
  for (const candidate of optionCandidates) {
    const isChosen = candidate.el === chosenEl;
    appendOptionTap(candidate.el, status === "open"
      ? { label: "Choose", pressed: false }
      : isChosen
        ? { label: "Chosen", pressed: true, disabled: true }
        : { label: "Choose instead", pressed: false });
  }

  appendOtherAnswer(el);

  // ONCE DECIDED, THE CHOOSING HAND. An open question has no ruling to show and must not
  // invent one, so this only fires when status is "decided" AND a live `chosen` claim was
  // actually found above. When CONTESTED (two hands ruled concurrently -- a union merge, not
  // a mistake), the card names the resolved winner AND says so plainly rather than showing
  // both options as equally chosen or hiding the concurrency (spec: "renders the situation
  // honestly").
  if (status === "decided" && chosenAgent !== undefined) {
    const ruled = document.createElement("span");
    ruled.setAttribute(QUESTION_RULED_ATTR, "true");
    ruled.setAttribute(CARD_PART_ATTR, "true");
    ruled.setAttribute("contenteditable", "false"); // decoration, not tracked content
    ruled.textContent = contested
      ? `Decided by ${chosenAgent} — ruled concurrently by more than one hand`
      : `Decided by ${chosenAgent}`;
    el.insertBefore(ruled, asked.nextSibling);
  }
};

// A changed TextNode's seat → a CSS-class slug for `del-author-<slug>` / `ins-author-<slug>`
// (the showDeleted reading colours struck text by its deleter). Non-string / empty
// ⇒ undefined ⇒ a bare <del> with no colour class.
const slugOf = (deletedBy: unknown): string | undefined => {
  if (typeof deletedBy !== "string" || deletedBy.length === 0) return undefined;
  const s = deletedBy.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
  return s.length > 0 ? s : undefined;
};

// The render ctx handed to an island VIEW facet (islands/island-registry.ts): the block→DOM
// renderer + the `data-z` key format + a throwaway per-cell OffsetMap factory, so a facet
// (islands/table.ts) builds its own DOM shell (a `<table>`) WITHOUT importing a render.ts
// internal. `renderBlock` is referenced lazily (an arrow) since it is a `const` declared
// below this point -- the ctx object itself never calls it at construction time.
const islandRenderCtx: IslandRenderCtx = {
  zid,
  // Index 0: a slot's children are rendered independently, so a shadow's view key is
  // scoped to its own throwaway map and never competes with the root's.
  renderBlock: (b, map) => renderChild(b, map, 0),
  newOffsetMap: () => ({ blocks: new Map() }),
};

// The CANONICAL JSON of the `.props` an island shell element was last built/verified
// against (mount transaction seam, Task 1 -- see captureInline's island branch below).
// VALUE equality, not reference equality: two independently-constructed docs (e.g. two
// separate `doc(...)` calls building "the same" table from scratch, as
// reconcile.test.ts's cross-edit reference-stability gate does) produce a fresh `.props`
// object each time even when nothing about the island actually differs, so comparing
// object identity would rebuild the shell on every reconcile call regardless of whether
// anything changed -- wrong for that pinned contract. Canonical-JSON string comparison
// gets both cases right: a nested cell/slot edit (a path-prefixed op) rewrites ONLY
// `IslandRun.slots` (`{ ...isl, slots: {...} }`), leaving `.props`' VALUE (and usually its
// reference) untouched -- reuse; a structural op (mergeCells, addRow, ...) rewrites
// `.props` itself with genuinely different content -- rebuild. Every registered island
// VIEW facet's `project` passes `props` through from the underlying IslandRun verbatim
// (table/figure/comment's index.ts all do `props: island.props`), and island props are
// already required to be canonicalJson-safe (the same contract serialize.ts leans on), so
// this is always a valid comparison. A WeakMap (not a DOM attribute) so a shell element
// with no observed change costs one canonicalJson call, and entries are automatically
// GC'd when a shell element is discarded.
const islandPropsSeen = new WeakMap<HTMLElement, string>();

// Builds the inline (text/placeholder) DOM nodes for `b.inline` into `el`, along with the
// caret-filler <br> when the block has no editable line of its own. Returns the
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
  _doc?: Doc,
  existing?: { readonly texts: readonly Text[]; readonly br: HTMLBRElement | undefined; readonly islands?: ReadonlyMap<string, HTMLElement> },
): { node: Node; len: number }[] => {
  // MINIMAL MOVE, same discipline as reconcileChildren's cursor. Every direct child of `el` is
  // placed through `place` rather than appended, because appending an ALREADY-ATTACHED node is a
  // remove-then-insert per the DOM insert algorithm -- not the "no-op move" the island branch
  // below used to claim. The node that pays for this is the island shell: partitionChildren
  // deliberately leaves it attached (it is reference-stable, reused via `existing.islands`) while
  // sweeping the text around it, so an append-based pass put the new text AFTER it and then had
  // to move the island back into order. That move detached the shell -- and with it a live
  // `<img loading="lazy">`, which re-arms its deferred load on re-insertion. Inserting before the
  // cursor instead means the island never has to move at all, so it is never detached.
  // `Node`, NOT `ChildNode`: this file imports `ChildNode` from `@zettel/projection`, so the bare
  // name here means a PROJECTION node, not a DOM one. Typed wrong it still ran (esbuild strips
  // types) and `tsc` rejected it -- shipped in 0.169.3 and caught later by a typecheck nobody had
  // run. `Node` carries `parentNode`, `nextSibling` and `nodeType`, which is all this cursor uses.
  let cursor: Node | null = el.firstChild;
  const place = (node: Node): void => {
    // The cursor can be orphaned mid-pass -- a stale island shell is removed at the end of this
    // function, a leftover text node is dropped. insertBefore against a reference that is no
    // longer our child throws NotFoundError, so fall back to appending.
    if (cursor !== null && cursor.parentNode !== el) cursor = null;
    // A CARD PART (decorateQuestion's asked/ruled/recommended spans, the details toggle that
    // inlineHostForBlock prepends into <summary>) is owned by its builder, not by this function.
    // partitionChildren skips these for the same reason. Step OVER them: inserting in front of
    // one would put this block's text before its own disclosure toggle.
    while (cursor !== null && cursor.nodeType === Node.ELEMENT_NODE
      && (cursor as Element).hasAttribute(CARD_PART_ATTR)) cursor = cursor.nextSibling;
    if (cursor === node) { cursor = node.nextSibling; return; } // already exactly where it belongs
    el.insertBefore(node, cursor);
  };

  const checked = b.blockType === "list-item" ? b.checked : undefined;
  if (checked !== undefined) place(taskCheckbox(el, checked));

  const existingTexts = existing?.texts ?? [];
  const existingIslands = existing?.islands;
  const usedIslandKeys = new Set<string>();
  let ti = 0; // index into existingTexts -- advances only for non-table-island inline items (a
  // table island consumes NO existingTexts slot; see the table branch below), so it can drift
  // from the loop index `i` once a table island has been seen.
  const inlines: { node: Node; len: number }[] = [];
  let anyText = false;
  // The block's last text content, for the trailing-newline filler decision below.
  let lastText = "";
  // The two COALESCING wrappers, outermost first: the <a> for the valued `link` mark, and the
  // <span class> for the decoration overlay. Each stays open across consecutive runs sharing
  // its exact value, so link[1,10)+bold[4,7)'s three projected runs (link / link+bold / link)
  // become ONE anchor with a nested <strong> rather than three adjacent <a> elements -- and a
  // gloss decoration with bold over its middle stays ONE span rather than becoming three
  // adjacent .gloss elements (three dotted underlines, three hover targets). The projection
  // splits a covered range at every mark-attr boundary (mergeInline coalesces only EQUAL
  // attrs), so without this the wrapper count tracks the mark boundaries instead of the
  // painted range. Any run with a different (or absent) value closes the wrapper; closing the
  // anchor also closes the span nested inside it.
  let openAnchor: HTMLAnchorElement | undefined;
  let openLink: string | undefined;
  let openSpan: HTMLElement | undefined;
  let openClass: string | undefined;
  for (let i = 0; i < b.inline.length; i++) {
    const inl = b.inline[i]!;
    // A registered island VIEW facet (islands/island-registry.ts) owns this island's DOM
    // shell (a table's `ce=false` <table> with `ce=true` cell hosts, built by the facet's
    // render), reused verbatim (interior untouched) when a previous generation's shell with
    // the same islandId is available AND that island's OWN `.props` hasn't changed VALUE
    // since (see islandPropsSeen above) -- a nested cell/slot edit leaves `.props`
    // unchanged, so the common case (typing inside a cell) still reuses the shell
    // verbatim, exactly as before. A DIFFERENT `.props` value (a structural op --
    // mergeCells/unmergeCells/addRow/... via `dispatch`, ADR 017) means the island's own
    // structure changed, so the stale shell is discarded and a fresh one built -- this is
    // what makes a live structural dispatch actually RENDER instead of silently updating
    // only the model (mount transaction seam, Task 1: retires the spans demo's
    // destroy()+remount(apply(...)) hack, which existed ONLY because this exact gap made a
    // live commit invisible for a table structural change). This is BEFORE the generic
    // placeholder branch below, which still handles every island/inline-object with NO
    // registered view facet.
    if (inl.kind === "island") {
      const facet = getIslandView(inl.islandType);
      if (facet) {
        openAnchor = undefined; // an island can't sit inside a coalesced link/decoration run
        openLink = undefined;
        openSpan = undefined;
        openClass = undefined;
        const key = zid(inl.id);
        usedIslandKeys.add(key);
        const cached = existingIslands?.get(key);
        const propsJson = canonicalJson(inl.props);
        const reusable = cached !== undefined && islandPropsSeen.get(cached) === propsJson;
        let islandEl: HTMLElement;
        if (reusable) {
          islandEl = cached; // verbatim reuse: this just relocates it back into position (a
          // no-op move when it's already there); its interior is NEVER touched here.
        } else {
          cached?.remove(); // stale shell (this island's own props changed) -- don't leave two
          islandEl = facet.render(inl, islandRenderCtx);
          islandPropsSeen.set(islandEl, propsJson);
        }
        place(islandEl);
        inlines.push({ node: islandEl, len: 1 }); // ONE opaque inline position, same as a live island offset
        anyText = true;
        lastText = ""; // an island is not text: it paints its own box, so it ends no line
        continue;
      }
    }
    if (inl.kind === "inline-object" && inl.objectType === "mention" && typeof inl.props["seat"] === "string") {
      openAnchor = undefined; openLink = undefined; openSpan = undefined; openClass = undefined;
      const chip = document.createElement("span");
      chip.className = "mention";
      chip.contentEditable = "false";
      chip.dataset["seat"] = inl.props["seat"];
      chip.title = inl.props["seat"];
      // THE WHOLE SEAT, NOT ITS NAMESPACE. Printing the first segment made `cc/perf` read as `@cc`
      // -- "the /perf seems to get stripped" (2026-09-14) -- though the object held the full seat.
      // Under this repo's agent-first grammar the first segment is the least informative part.
      chip.textContent = `@${inl.props["seat"]}`;
      place(chip);
      inlines.push({ node: chip, len: 1 });
      anyText = true; lastText = "";
      continue;
    }
    // Other inline objects without a view retain their one-position placeholder.
    const target = inl.kind === "text" ? inl.text : "￼";
    const node = existingTexts[ti] ?? document.createTextNode(target);
    if (node.data !== target) node.data = target;
    // Wrap by boolean marks (bold->strong, italic->em, canonically nested); the bare text
    // node when unmarked. Marks are the INNERMOST layer, inside both coalescing wrappers
    // (<a> and <span class>) applied below. Re-wrapped fresh every time — the wrapper is
    // cheap; the TEXT node identity (recorded below) is what selection needs preserved
    // across reconcile. `node` itself is never wrapped in place: the OffsetMap always
    // records the TEXT node, never any wrapper.
    let inner = inl.kind === "text" ? wrapSuggest(wrapMarks(node, inl.attrs), inl.attrs) : node;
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
    // THE OTHER HALF OF A DIFF READING (2026-09-23): text a NAMED WRITE added, in a reading
    // scoped to a set of writes. <ins> is <del>'s semantic pair and takes the same author-slug
    // rule, so a read-only surface can show both halves of what changed without a second
    // renderer inventing its own paint. Absent from the live editor's DOM for the same reason
    // <del> is: nothing sets `inserted` unless a change set was asked for, and a change set
    // never reaches a `mount()` -- a tombstone occupies no live offset, so the DOM and the model
    // would disagree over it (block-text.ts's binding note).
    if (inl.kind === "text" && inl.attrs["inserted"] === true) {
      const ins = document.createElement("ins");
      const slug = slugOf(inl.attrs["insertedBy"]);
      if (slug !== undefined) ins.className = `ins-author-${slug}`;
      ins.appendChild(inner);
      inner = ins;
    }
    // The two coalescing wrappers, closed then opened OUTERMOST-FIRST. A run that leaves the
    // anchor (different or absent link) also leaves any span nested inside it, so closing the
    // anchor closes the span too; a class change alone closes only the span, which then
    // reopens inside the SAME still-open anchor.
    const link = inl.kind === "text" ? linkOf(inl.attrs) : undefined;
    const cls = inl.kind === "text" ? classOf(inl.attrs) : undefined;
    // `openLink`/`openClass` are set exactly when their wrapper is open, so a plain value
    // comparison covers every transition (absent->present, present->different, present->absent)
    // — and leaves both wrappers alone on the common undefined->undefined run.
    if (link !== openLink) { openAnchor = undefined; openLink = undefined; openSpan = undefined; openClass = undefined; }
    if (cls !== openClass) { openSpan = undefined; openClass = undefined; }
    if (link !== undefined && !openAnchor) {
      // Blocked scheme => <a> with no href (inert) so the text/selection is unaffected.
      openAnchor = document.createElement("a");
      const href = safeHref(link);
      if (href !== undefined) openAnchor.setAttribute("href", href);
      place(openAnchor);
      openLink = link;
    }
    if (cls !== undefined && !openSpan) {
      openSpan = document.createElement("span");
      openSpan.className = cls;
      if (openAnchor) openAnchor.appendChild(openSpan); else place(openSpan);
      openClass = cls;
    }
    if (openSpan) openSpan.appendChild(inner);
    else if (openAnchor) openAnchor.appendChild(inner);
    else place(inner);
    inlines.push({ node, len: target.length });
    anyText = anyText || target.length > 0;
    if (target.length > 0) lastText = target;
    ti++;
  }
  for (let i = ti; i < existingTexts.length; i++) existingTexts[i]!.remove();
  // Any previous-generation table island not re-matched above (its islandId is no longer
  // among `b.inline`, e.g. removed) is genuinely gone — remove its shell from the DOM.
  if (existingIslands) for (const [key, tableEl] of existingIslands) if (!usedIslandKeys.has(key)) tableEl.remove();

  // Caret filler for a block whose own line the caret could not otherwise occupy.
  // Two cases, one reason — a line with no box is a line no caret can occupy:
  //   - no text at all (the empty block), and
  //   - text ENDING in a newline. A trailing "\n" in a `white-space: pre-wrap` block
  //     paints no line box after itself, so Blink snaps a caret aimed past it back in
  //     FRONT of it, and the next characters typed land before the newline instead of on
  //     the new line. Measured in real Chromium (M2.5 Task 10): typing "one", Enter, "two"
  //     inside a fence produced "onetwo\n". jsdom cannot see this — it has no layout —
  //     which is exactly why that gate runs in a browser.
  // A container (has children) usually gets no filler: a real child block element exists
  // for the caret to land on. A list-item is the exception because it can own both inline
  // text and a sub-list; without a line of its own, a caret at its content start falls into
  // the first child item and typing edits that child instead.
  const endsWithNewline = lastText.endsWith("\n");
  const needsBr = (!anyText || endsWithNewline) && (b.children.length === 0 || b.blockType === "list-item" || b.blockType === "details");
  if (needsBr) place(existing?.br ?? document.createElement("br"));
  else if (existing?.br) existing.br.remove();

  return inlines;
};

// Fully renders a fresh element for `b` (and its children) with no reuse. Exported so
// reconcile.ts can build brand-new subtrees (inserted blocks) the same way render.ts does,
// keeping the two code paths identical.
/**
 * Build a block and its whole subtree.
 *
 * `nodeMap`, when given, is filled in as the subtree is built -- one entry per block, descendants
 * included. Without it, a freshly rendered subtree contributed exactly ONE entry (its root), so
 * every block inside a container was invisible to reconcile's reference-skip on the next pass and
 * the first keystroke after mount rebuilt the lot: 201 of 201 in a list, against 1 of 200
 * root-level paragraphs. The old comment at reconcile's call site reasoned that descendants
 * "become reference-skip candidates once the projector's cache has had a chance to hand back
 * stable BlockNode objects on some later call" -- but the projector is ready immediately (198 of
 * 200 children are reference-identical at generation 2, measured), so the only thing missing was
 * the record. Recording here costs one Map.set per block on a path that is already building that
 * block. Gate 1d.
 */
export const renderBlock = (
  b: BlockNode,
  map: OffsetMap,
  doc?: Doc,
  nodeMap?: Map<BlockNode, { el: HTMLElement; entry: OffsetMapEntry }>,
): HTMLElement => {
  const el = document.createElement(blockTag(b.blockType));
  setBlockIdentity(el, b.id);
  // A PASSAGE A NAMED WRITE REMOVED, named on the element so a surface can show it as gone rather
  // than inferring it from "every word in here is struck" -- which is also true of a paragraph
  // somebody rewrote from scratch. Absent from the live editor's DOM: only a diff reading marks
  // a block this way.
  if (b.removed === true) el.setAttribute("data-z-removed", "true");
  syncOrderedListStart(el, b, doc);
  const inlines = captureInline(inlineHostForBlock(el, b), b, doc);
  for (const child of b.children) el.appendChild(renderBlock(child, map, doc, nodeMap));
  if (doc !== undefined) decorateQuestion(el, b, doc);
  const entry = { markerId: b.id, inlines };
  map.blocks.set(el, entry);
  // AFTER the recursion, so the map fills in post-order exactly as reconcileChildren records it.
  nodeMap?.set(b, { el, entry });
  return el;
};

// A shadow container's DOM key. Deliberately NOT `data-z`: it is a view-local handle for
// reconcile's element matching, never a record identity, and nothing may resolve it against
// the Doc. Derived from the group's first member so it survives text edits (which cannot
// change group membership — that would be a structural change, which rebuilds the forest).
export const shadowKey = (s: ShadowNode, index: number): string =>
  `$shadow:${s.children[0] === undefined ? String(index) : zid(s.children[0].id)}`;

// Renders a shadow container: a real element (so the reading is correctly nested and the
// ul/ol CSS applies) that contributes NOTHING to the OffsetMap and carries no `data-z`.
// Selection, caret mapping, and every write path resolve through `map.blocks`, so a shadow
// is structurally invisible to all of them — it cannot capture a caret or receive a write.
export const renderShadow = (s: ShadowNode, map: OffsetMap, index: number, doc?: Doc): HTMLElement => {
  const el = document.createElement(blockTag(s.blockType));
  el.setAttribute("data-z-shadow", shadowKey(s, index));
  for (const child of s.children) el.appendChild(renderBlock(child, map, doc));
  return el;
};

export const renderChild = (c: ChildNode, map: OffsetMap, index: number, doc?: Doc): HTMLElement =>
  c.kind === "shadow" ? renderShadow(c, map, index, doc) : renderBlock(c, map, doc);

// `doc` -- not `_doc`: the underscore meant "accepted but unused" (render() never touched it
// directly, only threaded it through to renderBlock/captureInline), but decorateQuestion made
// it load-bearing for every block, not merely passed along -- see the stub-Doc fix in
// render.test.ts's two `render(doc(), tree())` calls, which exists because a garbage `_doc`
// value used to work here and no longer does.
export const render = (doc: Doc, tree: ProjTree): { root: HTMLElement; map: OffsetMap } => {
  const root = document.createElement("div");
  root.setAttribute("contenteditable", "true");
  const map: OffsetMap = { blocks: new Map() };
  tree.children.forEach((b, i) => root.appendChild(renderChild(b, map, i, doc)));
  return { root, map };
};

// The INERT sibling of `render()` -- same block composition, no editable promise. Exists so a
// read-only surface (the time-machine scrubber, tools/newsprint/web/scrub-render.ts) can render
// a past Doc through the SAME block renderers the live editor uses -- identical typography,
// which is what makes a cross-fade between a scrub position and the live document honest --
// without ever constructing the one thing that makes a DOM subtree editable. `render()` above
// sets `contenteditable="true"` on its root; that line IS the promise `tools/newsprint/web/
// index.html`'s doctrine comment names ("an editable surface is a PROMISE THE JAVASCRIPT MAKES,
// and it can only make it once it can keep it"). `renderInert` is everything `render()` does
// MINUS that one line -- deliberately kept as a sibling in this same file, immediately below
// `render()`, rather than left for a caller to hand-compose from `renderChild`/`renderBlock`:
// keeping them adjacent is what stops the two from drifting apart (e.g. `render()` growing a
// second attribute that also implies editability, with no corresponding update here). No
// `OffsetMap` is returned: an inert surface has no selection to resolve and no reconcile pass to
// key against, so the map that `render()`'s live callers need has no reader here -- returning
// one anyway would be public surface with no purpose, and callers that construct their own
// throwaway map internally (as this function does) already get the caret-filler/list-shadow
// behaviour `renderChild` provides without exposing that map outward.
export const renderInert = (doc: Doc, tree: ProjTree): HTMLElement => {
  const root = document.createElement("div");
  const map: OffsetMap = { blocks: new Map() };
  tree.children.forEach((b, i) => root.appendChild(renderChild(b, map, i, doc)));
  return root;
};
