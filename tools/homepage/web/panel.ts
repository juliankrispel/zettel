import { parsePositionId } from "@zettel/model";
import type { ReactionSummary } from "@zettel/island-comment";
import { blocksToHtml, type Annotation } from "@zettel/marginalia";
import { agentColor } from "./attribution.ts";
import { attachMentionMenu, type MentionableSeat } from "./mention-menu.ts";

// Pulled out of main.ts (mirrors rail.ts's own extraction) so the panel drawer's BODY is a
// pure, DOM-only function main.ts can wire up to its own client/post/renderPage state via
// callbacks -- and a test file can exercise it headless with a hand-built Annotation, no
// `client`/`post`/`renderPage` import here. Ports seam-demo.ts's `renderPanel` body (Tasks
// 4-6 of the 3a panel plan) — reactionRow/PICKER moved verbatim; the resolve+retract row and
// the gloss branch are new (seam-demo predates the gloss annotation type).

export interface PanelHandlers {
  readonly onReply: (text: string) => void;
  readonly onResolve: () => void;
  readonly onRetract: () => void;
  readonly onReact: (target: string, emoji: string, value: boolean) => void;
  // Task 2.4 (SPIKE, Path B): commit a gloss body edit. `handle` is the annotation's own
  // handle (a gloss island id); main.ts wires this to `buildEditGlossBody` -> `commitLocal`.
  // Never called for a comment panel (see buildPanelBody's gloss branch, gated on
  // `a.affordances.editBody`) -- panel.ts stays client-free, main.ts supplies the callback.
  readonly onEditBody: (handle: string, newText: string) => void;
}

export interface PanelOpts {
  readonly agent: string;
  readonly replyTimes: ReadonlyMap<string, number>;
  // Requirement C (create-and-edit in ONE gesture): when true and this panel is for a gloss,
  // the body editor renders ALREADY in edit mode (a focused textarea, not the default
  // read-only view + "edit" button) -- the door for a freshly-created gloss. main.ts sets this
  // for exactly the gloss handle it just created (a one-shot flag, cleared after one render);
  // panel.ts stays client-free, so it never decides WHEN this applies, only WHAT it renders.
  readonly startEditingBody?: boolean;
  // The mentionable seats (the butler's roster ∪ the record's authors, minus self, present
  // first — see mention-menu.ts's `mentionableFrom`), supplied lazily by
  // main.ts. Absent → no `@` menu, which is the right behaviour for any surface that has no
  // roster to offer.
  readonly seats?: () => readonly MentionableSeat[];
}

// A reply's claimed time is keyed "<agent>:<counter>" in `replyTimes` (see
// `@zettel/marginalia`'s `timesFromEnvelopes`) — the reply block marker's minting id,
// serialized-then-reparsed back to its parts (mirrors seam-demo.ts's own `replyKey`).
const replyKey = (handle: string): string => {
  const id = parsePositionId(handle);
  return `${id.agent}:${id.counter}`;
};

// ---- reactions (ported verbatim from seam-demo.ts:282-306, rewired to a callback) ---------

const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"];

const reactionRow = (
  agent: string, target: string, summaries: readonly ReactionSummary[], onReact: PanelHandlers["onReact"],
): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";
  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.className = "chip" + (s.agents.includes(agent) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    chip.onclick = (e) => { e.stopPropagation(); onReact(target, s.emoji, !s.agents.includes(agent)); };
    row.appendChild(chip);
  }
  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button"); plus.className = "chip ghost"; plus.textContent = "＋";
  const tray = document.createElement("span"); tray.className = "rx-tray"; tray.hidden = true;
  for (const emoji of PICKER) {
    const b = document.createElement("button"); b.className = "chip"; b.textContent = emoji;
    b.onclick = (e) => {
      e.stopPropagation();
      const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(agent) ?? false;
      onReact(target, emoji, !present);
    };
    tray.appendChild(b);
  }
  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.appendChild(plus); add.appendChild(tray); row.appendChild(add);
  return row;
};

// ---- panel body -----------------------------------------------------------------------

// Build the panel's full body content from an Annotation, gated on `a.type`/`a.affordances`
// (the affordance matrix, @zettel/marginalia) — NOT field-sniffing. This is the FULL
// actionable surface for the annotation (the rail slip is now just a compact opener):
//
// Two REGISTERS, and the order below is what separates them (brief Finding 3). LIFECYCLE —
// resolve/retract, acts upon the whole annotation — sits FIRST, in the panel's header region as
// quiet small-caps text-actions, siblings in tone of the runhead's own SHOW DELETED. COMPOSING —
// the reply field — sits LAST and stands alone. They used to be adjacent, with `resolve` styled as
// the only button on the page and parked directly under the reply input, wearing "send"'s exact
// position and clothes.
//
// COMMENT: lifecycle actions · excerpt (orphan-styled when anchorText === "") · thread reaction
// row (target = thread handle) · replies (author in small caps + claimed time quiet beside it ·
// blocksToHtml(blocks) per reply, plus a per-reply reaction row, target = reply handle; deleted
// replies show "retracted by <agent>" struck-through) · the reply composer (a textarea — Enter
// sends, Shift+Enter makes the blank line that a second paragraph needs).
// GLOSS: lifecycle (retract only) · excerpt · the gloss body (div.panel-body, read-only by
// default) · an "edit" button (Task 2.4, gated on affordances("gloss").editBody) that swaps the
// body to a textarea + save/cancel, committing via `handlers.onEditBody`. NO reply composer, NO
// reaction row — affordances("gloss").reply === false && .react === false.
export const buildPanelBody = (a: Annotation, opts: PanelOpts, handlers: PanelHandlers, seen?: Set<string>): HTMLElement => {
  const body = document.createElement("div");

  if (a.affordances.resolve || a.affordances.retract) body.appendChild(lifecycleRow(a, handlers));

  const excerpt = document.createElement("div");
  excerpt.className = "panel-excerpt" + (a.anchorText ? "" : " orphan");
  excerpt.textContent = a.anchorText || (a.type === "comment" ? "(commented text deleted)" : "(glossed text deleted)");
  body.appendChild(excerpt);

  if (a.type === "gloss") {
    body.appendChild(
      a.affordances.editBody
        ? glossBodyEditor(a.handle, a.bodyText, handlers.onEditBody, opts.startEditingBody ?? false)
        : readOnlyGlossBody(a.bodyText),
    );
    return body;
  }

  if (a.affordances.react) body.appendChild(reactionRow(opts.agent, a.handle, a.reactions, handlers.onReact));

  // Replies: attribution then blocks, rendered via `blocksToHtml` — SAFE escaped HTML (grouping
  // consecutive list-item blocks into one <ul>, same as every other reader), assigned to
  // innerHTML directly (text + href are already escaped there; do NOT re-escape or use
  // textContent).
  //
  // Attribution is TYPOGRAPHICALLY PRIMARY (brief Finding 2, "Attribution A"): the author is its
  // own small-caps element in the AGENT'S OWN COLOUR (colour is the agent, everywhere on this
  // surface) and the claimed time — or the retraction note, under showDeleted — is a separate quiet
  // one in the corner, so a thread reads as a conversation at a glance. It used to be one string,
  // `sam · 12/07/2026, 09:14`, in the same face, size and colour as the sentence beneath it, which
  // is why Julian asked "are those two comments?" about his own product. The " · " separator went
  // with it: once the parts are visually distinct, punctuation joining them is noise.
  // The first reply is the thread's opening utterance; later ones inset (CSS, index.html).
  for (const r of a.replies) {
    const box = document.createElement("div");
    // House fade (seen-set gated): a reply whose handle is not yet in `seen` is newly-arrived and
    // fades in once; then it's recorded so a later re-render of the same reply doesn't re-fade.
    const fresh = seen ? !seen.has(r.handle) : false;
    box.className = "panel-reply" + (r.deleted ? " deleted" : "") + (fresh ? " fadein" : "");
    if (seen) seen.add(r.handle);
    // Attribution A: author in small-caps + the agent's colour (colour IS the agent, everywhere),
    // claimed time (or the retraction note) quiet in the corner.
    const meta = document.createElement("div");
    meta.className = "panel-meta";
    const who = document.createElement("span");
    who.className = "panel-who";
    who.textContent = r.author;
    who.style.color = agentColor(r.author);
    meta.appendChild(who);
    const t = opts.replyTimes.get(replyKey(r.handle));
    const when = document.createElement("span");
    when.className = "panel-when";
    when.textContent = r.deleted ? `retracted by ${r.deletedBy ?? "?"}` : t ? new Date(t).toLocaleString() : "";
    meta.appendChild(when);
    box.appendChild(meta);
    const bodies = document.createElement("div");
    bodies.className = "turn-bodies";
    bodies.innerHTML = blocksToHtml(r.blocks, { selfSeat: opts.agent });
    box.appendChild(bodies);
    if (a.affordances.react) box.appendChild(reactionRow(opts.agent, r.handle, r.reactions, handlers.onReact));
    body.appendChild(box);
  }

  if (a.affordances.reply) body.appendChild(replyComposer(handlers.onReply, opts.seats));
  return body;
};

// ---- the two registers ---------------------------------------------------------------------

// LIFECYCLE (brief Finding 3). Quiet small-caps text-actions in the panel's header region, in the
// register of the runhead's SHOW DELETED — never adjacent to the composer, and never the loudest
// thing in the drawer. `.text-action` is the same class the selection affordance uses, so this
// reads as one house style rather than a second invention; `.panel-lifecycle` only positions it.
const lifecycleRow = (a: Annotation, handlers: PanelHandlers): HTMLElement => {
  const row = document.createElement("div");
  row.className = "panel-lifecycle";
  if (a.affordances.resolve) row.appendChild(textAction("resolve", handlers.onResolve));
  if (a.affordances.retract) row.appendChild(textAction("retract", handlers.onRetract));
  return row;
};

const textAction = (label: string, onClick: () => void): HTMLButtonElement => {
  const b = document.createElement("button");
  b.className = "text-action";
  b.textContent = label;
  b.onclick = (e) => { e.stopPropagation(); onClick(); };
  return b;
};

// The reply composer. A `<textarea>`, not an `<input>`, for one reason: `Client.reply` runs the
// text through `parseMarkdownToParas`, which splits paragraphs on BLANK LINES — so with a
// single-line field a multi-paragraph reply was structurally UNREACHABLE from the browser, even
// though the builder (`buildReplyRich`), the record (one ReplyBlock per paragraph) and the
// renderer (`blockToHtml`, above) all support it. Capability without a door — the same shape as
// the gloss-creation defect, and the reason this is a bugfix rather than a feature.
//
// Enter sends (bare, or with Cmd/Ctrl) and swallows the keystroke so no stray newline is left
// behind in the field; Shift+Enter falls through to the browser's own newline insertion, which is
// what makes the blank line — and so the second paragraph — typable at all.
//
// The hint DEMONSTRATES the syntax instead of naming it: the marks have always worked (bold,
// italic, code and safe links, see @zettel/marginalia's reply-render), they were just invisible.
// A real rich draft-then-submit surface is still Comments v2 slice 3c; this is only the door.
//
// The field itself is hairline-underlined rather than a bordered box, and its send is a typeset
// `↵` glyph, not a browser button (brief Finding 4 — this whole composer used to be stock chrome
// on handmade paper). The glyph is a real door too: Enter-to-send is invisible to anyone who
// hasn't been told, and a pointer user should never have to guess a keystroke.
const replyComposer = (onReply: PanelHandlers["onReply"], seats?: () => readonly MentionableSeat[]): HTMLElement => {
  const wrap = document.createElement("div");
  wrap.className = "reply-composer";
  const field = document.createElement("textarea");
  field.className = "reply-input";
  field.rows = 1;
  field.placeholder = "reply…";
  // The menu is asked FIRST on every keydown: an Enter that picks a seat must never also send
  // the reply. It lives on `wrap` so the menu paints inside the composer's own box.
  const menu = seats ? attachMentionMenu(field, wrap, seats) : null;
  const send = (): void => {
    const text = field.value.trim();
    if (!text) return;
    onReply(text);
    field.value = "";
  };
  field.onkeydown = (e) => {
    if (menu?.handleKey(e)) return;              // the menu consumed it (pick / move / dismiss)
    if (e.key !== "Enter" || e.shiftKey) return; // Shift+Enter: let the browser insert a newline
    e.preventDefault();                          // Enter is send — never also a newline
    send();
  };
  const foot = document.createElement("div");
  foot.className = "reply-foot";
  const hint = document.createElement("div");
  hint.className = "reply-hint";
  hint.textContent = "**bold** · `code` · ⇧↵ newline · blank line = new ¶";
  const sendGlyph = textAction("↵", send);
  sendGlyph.classList.add("reply-send");
  sendGlyph.title = "send (Enter)";
  foot.appendChild(hint);
  foot.appendChild(sendGlyph);
  wrap.appendChild(field);
  wrap.appendChild(foot);
  return wrap;
};

const readOnlyGlossBody = (bodyText: string): HTMLElement => {
  const glossBody = document.createElement("div");
  glossBody.className = "panel-body";
  glossBody.textContent = bodyText;
  return glossBody;
};

// Task 2.4 (SPIKE, Path B): a view/edit toggle over the gloss body, no on-page host or
// panel-mounted @zettel/editor involved (record-native via `buildEditGlossBody` +
// `commitLocal` — see gloss-command.ts). Default state is the read-only view + an "edit"
// button; clicking it (or `startEditing`, see below) swaps in a `<textarea>` seeded with
// `bodyText` + save/cancel buttons. Save fires `onEditBody(handle, newText)` and leaves the
// swap in place — the caller's next `renderPanel()` (after the commit round-trips) rebuilds
// the panel from the fresh doc, which naturally resets back to the read-only view.
//
// `startEditing` (Requirement C): when true, `enterEdit()` runs immediately instead of waiting
// for the edit button click — the door for a freshly-created gloss (empty `bodyText`) to open
// already in edit mode. Focusing the resulting textarea is main.ts's job (a node not yet
// attached to `document` cannot receive focus), not this function's.
const glossBodyEditor = (
  handle: string, bodyText: string, onEditBody: PanelHandlers["onEditBody"], startEditing: boolean,
): HTMLElement => {
  const wrap = document.createElement("div");
  const view = readOnlyGlossBody(bodyText);
  const editRow = document.createElement("div");
  editRow.className = "row";
  const editBtn = document.createElement("button");
  editBtn.textContent = "edit";
  const enterEdit = (): void => {
    const textarea = document.createElement("textarea");
    textarea.className = "panel-body-edit";
    textarea.value = bodyText;
    const save = document.createElement("button");
    save.textContent = "save";
    save.onclick = (e2) => { e2.stopPropagation(); onEditBody(handle, textarea.value); };
    const cancel = document.createElement("button");
    cancel.textContent = "cancel";
    cancel.onclick = (e2) => { e2.stopPropagation(); wrap.replaceChildren(view, editRow); };
    const saveCancelRow = document.createElement("div");
    saveCancelRow.className = "row";
    saveCancelRow.appendChild(save);
    saveCancelRow.appendChild(cancel);
    wrap.replaceChildren(textarea, saveCancelRow);
  };
  editBtn.onclick = (e) => { e.stopPropagation(); enterEdit(); };
  editRow.appendChild(editBtn);
  wrap.appendChild(view);
  wrap.appendChild(editRow);
  if (startEditing) enterEdit();
  return wrap;
};
