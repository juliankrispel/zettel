# Comments v2 — 3a: Panel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add an adjustable-width, independently-scrollable side **panel** on the seam-demo page that opens on card click and shows the full thread — anchor excerpt (orphan-card styled if the anchored text is gone), all replies with attribution + claimed times + rich inline formatting (bold/italic/link/code), reaction chips + an interactive picker — while the rail stays byte-for-byte unchanged.

**Architecture:** The panel is a **right-side drawer** (`position: fixed`, own scroll, drag-resizable) layered over the existing two-column doc+rail grid — so **the rail is untouched** (binding decision, §1). All panel state (open thread handle, width, scroll) is **module-`let` UI state, never a record op** (§1 / docket 007). The panel renders from the same `readThreads(editor.doc, {showDeleted})` the rail uses — no new record reads. `Reply.blocks` (from 3b) render via a **pure `blockToHtml` helper** that wraps mark spans in `<strong>`/`<em>`/`<a>`/`<code>` — the **code class-map is web-side** (the hybrid amendment; composer subset stays bold/italic/links, unchanged here). **Claimed times** are correlated web-side from the txn envelopes the page already fetches (reply marker id → the envelope whose range covers it → `envelope.time`) — a judgment call, since times live in the wire envelope, not the record; best-effort, absent → omitted. The interactive **reaction picker** dispatches feature-1's `react` op per target (opening comment or a reply), quiet/paper-like to match the gloss visual language. The composer stays the existing plain `<input>` (the rich draft-then-submit composer is **3c**, deferred).

**Judgment calls (Julian reviews at the finish line):** (1) panel = right-side fixed drawer, not a third grid column (keeps the rail grid untouched); (2) claimed times correlated from envelopes, best-effort; (3) picker = a small `＋` revealing a fixed row of ~6 common emoji, paper-toned; (4) code inline mark → `<code class="z-code-inline">` monospace.

**Tech Stack:** TypeScript (web, esbuild); `tools/collab-proto/web/seam-demo.{ts,html}`; pure helpers unit-tested via `node --test`. Node ≥22.18 native type-stripping for any `tools/**` non-web logic.

## Global Constraints

- **Zero core edits, zero record-model change.** Everything in `tools/collab-proto/web/seam-demo.{ts,html}` and small pure helpers (a new `tools/collab-proto/src/reply-render.ts` for `blockToHtml`, and a `replyTimes` helper) + their tests. No `packages/**`, no `comments.ts`/`client-core.ts` record changes.
- **Rail unchanged.** `renderRail`/`buildCard`/`layoutRail`/`decorations` behavior stays byte-for-byte. The panel is additive; the rail card's click now ALSO opens the panel (setting the panel handle) but its existing `activeHandle` behavior is preserved.
- **All panel state is module-`let` UI state**, never written to a transaction/op: the open thread handle, panel width (px), and scroll position. Mirrors `activeHandle`/`showDeleted`.
- **Code styling is web-side only** (class map), per the hybrid amendment — no model/projection/view-dom change. If styling code ever needs a core change, STOP and report it (a finding about where rendering lives).
- **Commit source only** — `web/dist/` is gitignored; never stage it.
- **`tools/**` native type-stripping** — no parameter properties/enums/namespaces.
- **Build gate:** `node web/build.mjs` (from `tools/collab-proto`) builds both bundles with no esbuild error — the acceptance signal for DOM-wiring tasks. Pure helpers are unit-tested (`node --import tsx --test test/reply-render.test.ts`). **Sandbox:** exec may be swallowed — use `dangerouslyDisableSandbox: true`, avoid `cd` in `&&` chains and `| tail`.

---

### Task 1: Close the 3b coverage gap — second-reply + continuation-block marks

**Files:**
- Test: `tools/collab-proto/test/rich-reply.test.ts` (append)

**Interfaces:** Consumes 3b's `Client.reply`/`readThreads`/`Reply.blocks`. No production code (the whole-branch review of 3b traced these paths correct; this closes the untested gap the panel will depend on).

- [ ] **Step 1: Write the test**

Append to `tools/collab-proto/test/rich-reply.test.ts`:

```ts
test("second reply in a thread (base>0) + continuation block[1] marks are correct", () => {
  const { c, handle } = seed();
  c.reply(handle, "first reply plain", 1001);            // reply #1 (advances the slot)
  c.reply(handle, "p1 **b1**\n\np2 *i2*", 1002);          // reply #2, two paragraphs, at base>0
  const replies = readThreads(c.doc).find((t) => t.handle === handle)!.replies;
  assert.equal(replies.length, 2);                        // two distinct replies, not merged/split
  const r2 = replies[1]!;
  assert.equal(r2.blocks.length, 2);
  assert.deepEqual(r2.blocks[0]!.marks.map((m) => m.type), ["bold"]);
  assert.deepEqual(r2.blocks[1]!.marks.map((m) => m.type), ["italic"]);  // block[1] marks land in block[1]
  // block-local offsets: "p1 b1" → bold covers "b1" at [3,5)
  assert.deepEqual({ from: r2.blocks[0]!.marks[0]!.from, to: r2.blocks[0]!.marks[0]!.to }, { from: 3, to: 5 });
});
```

- [ ] **Step 2: Run it**

Run (from `tools/collab-proto`): `node --import tsx --test test/rich-reply.test.ts`
Expected: PASS (3b's implementation is correct; this asserts the previously-untested base>0 + block[1] path). If it FAILS, that's a real 3b defect the panel would inherit — STOP and report specifics.

- [ ] **Step 3: Commit**

```bash
git add tools/collab-proto/test/rich-reply.test.ts
git commit -m "test(collab): close 3b gap — second-reply (base>0) + continuation block[1] mark placement"
```

---

### Task 2: `blockToHtml` — pure render of `Reply.blocks` to styled HTML

**Files:**
- Create: `tools/collab-proto/src/reply-render.ts`
- Test: `tools/collab-proto/test/reply-render.test.ts`

**Interfaces:**
- Consumes: `type ReplyBlock`, `type ReplyMarkSpan` from `./comments.ts`.
- Produces: `export const blockToHtml = (block: ReplyBlock): string` — the block's text HTML-escaped, with mark spans wrapped: `bold`→`<strong>`, `italic`→`<em>`, `code`→`<code class="z-code-inline">`, `link`→`<a href="…" rel="noopener" target="_blank">`. Overlapping/nested marks handled by splitting at every mark boundary and wrapping each segment in all its active marks. Deterministic.

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/reply-render.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { blockToHtml } from "../src/reply-render.ts";

test("blockToHtml wraps bold/italic/code/link and escapes text", () => {
  const html = blockToHtml({ text: "a b c code x", marks: [
    { type: "bold", from: 2, to: 3 },
    { type: "code", from: 6, to: 10 },
    { type: "link", from: 11, to: 12, value: "http://e" },
  ] });
  assert.match(html, /a <strong>b<\/strong> c <code class="z-code-inline">code<\/code> /);
  assert.match(html, /<a href="http:\/\/e" rel="noopener" target="_blank">x<\/a>/);
});

test("blockToHtml escapes HTML special chars in text and link href", () => {
  const html = blockToHtml({ text: "<b> & \"q\"", marks: [] });
  assert.doesNotMatch(html, /<b>/);           // literal <b> must be escaped
  assert.match(html, /&lt;b&gt; &amp; /);
});

test("blockToHtml handles a plain block (no marks)", () => {
  assert.equal(blockToHtml({ text: "plain", marks: [] }), "plain");
});
```

- [ ] **Step 2: Run to verify it fails**

Run (from `tools/collab-proto`): `node --import tsx --test test/reply-render.test.ts`
Expected: FAIL — `reply-render.ts` doesn't exist.

- [ ] **Step 3: Implement**

Create `tools/collab-proto/src/reply-render.ts`:

```ts
import type { ReplyBlock, ReplyMarkSpan } from "./comments.ts";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// Wrap a single already-escaped text segment in every active mark (deterministic order:
// link outermost, then bold, italic, code — so nesting is stable).
const wrap = (escaped: string, active: readonly ReplyMarkSpan[]): string => {
  const order: Record<string, number> = { link: 0, bold: 1, italic: 2, code: 3 };
  const sorted = [...active].sort((a, b) => (order[a.type] ?? 9) - (order[b.type] ?? 9));
  let out = escaped;
  for (let i = sorted.length - 1; i >= 0; i--) {
    const m = sorted[i]!;
    if (m.type === "bold") out = `<strong>${out}</strong>`;
    else if (m.type === "italic") out = `<em>${out}</em>`;
    else if (m.type === "code") out = `<code class="z-code-inline">${out}</code>`;
    else if (m.type === "link") out = `<a href="${escapeHtml(String(m.value ?? ""))}" rel="noopener" target="_blank">${out}</a>`;
    // unknown mark type → rendered as plain text (open vocabulary: readers interpret what they know)
  }
  return out;
};

// Render a reply block to HTML by splitting the text at every mark boundary and wrapping each
// segment in the marks active over it. Boundaries = the sorted unique set of every mark from/to.
export const blockToHtml = (block: ReplyBlock): string => {
  const { text, marks } = block;
  if (marks.length === 0) return escapeHtml(text);
  const bounds = new Set<number>([0, text.length]);
  for (const m of marks) { bounds.add(Math.max(0, m.from)); bounds.add(Math.min(text.length, m.to)); }
  const points = [...bounds].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const lo = points[i]!, hi = points[i + 1]!;
    if (hi <= lo) continue;
    const active = marks.filter((m) => m.from <= lo && m.to >= hi);
    out += wrap(escapeHtml(text.slice(lo, hi)), active);
  }
  return out;
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test test/reply-render.test.ts` — Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/reply-render.ts tools/collab-proto/test/reply-render.test.ts
git commit -m "feat(web): blockToHtml — pure styled render of Reply.blocks (bold/italic/code/link, escaped)"
```

---

### Task 3: `replyTimes` — correlate reply handles to claimed times from txn envelopes

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (add a `replyTimes` module map + populate it where txns are ingested)
- Test: `tools/collab-proto/test/reply-render.test.ts` (add a pure-helper test for the correlation function)

**Interfaces:**
- Produces: a pure helper `export const timesFromEnvelopes = (envelopes: readonly { agent: string; range: string; time?: number }[]): Map<string, number>` in `tools/collab-proto/src/reply-render.ts` — maps `"<agent>:<counter>"` → `time` for every counter in each envelope's range. The web page builds this from the envelopes it fetches and looks up `reply.handle`'s parsed `agent:counter` (best-effort; absent → no time shown).

> NOTE (judgment): times live in the wire envelope, not the record — this is a web-surface correlation, intentionally NOT a `readThreads` field (that would put ephemeral wire metadata into the record read). A reply whose envelope isn't present (e.g. base-doc replies) simply shows no time.

- [ ] **Step 1: Write the failing test**

Append to `tools/collab-proto/test/reply-render.test.ts`:

```ts
import { timesFromEnvelopes } from "../src/reply-render.ts";

test("timesFromEnvelopes maps every counter in a range to the envelope time", () => {
  const m = timesFromEnvelopes([
    { agent: "julian", range: "5-7", time: 1000 },
    { agent: "julian", range: "9", time: 2000 },
  ]);
  assert.equal(m.get("julian:5"), 1000);
  assert.equal(m.get("julian:7"), 1000);
  assert.equal(m.get("julian:9"), 2000);
  assert.equal(m.get("julian:8"), undefined);
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test test/reply-render.test.ts` — Expected: FAIL (`timesFromEnvelopes` not exported).

- [ ] **Step 3: Implement the helper + wire it**

In `tools/collab-proto/src/reply-render.ts` add:

```ts
// A reply's claimed time lives in its txn ENVELOPE (wire metadata), not the record. Map every
// counter an envelope's range covers to that envelope's time, so a reply handle ("agent:counter")
// resolves to the time of the txn that minted it. Range token is "from" or "from-to".
export const timesFromEnvelopes = (
  envelopes: readonly { agent: string; range: string; time?: number }[],
): Map<string, number> => {
  const out = new Map<string, number>();
  for (const e of envelopes) {
    if (e.time === undefined) continue;
    const [a, b] = e.range.split("-");
    const from = Number(a), to = b === undefined ? from : Number(b);
    for (let c = from; c <= to; c++) out.set(`${e.agent}:${c}`, e.time);
  }
  return out;
};
```

In `tools/collab-proto/web/seam-demo.ts`: add `let replyTimes = new Map<string, number>();` module state; wherever txn envelopes are ingested (`load()` and `refresh()`), rebuild/extend `replyTimes` from the fetched envelopes via `timesFromEnvelopes(envelopes)` (the page already decodes envelopes via `txnFromJson` — pass `{ agent, range, time }` from each). A reply's time = `replyTimes.get(reply.handle-as-"agent:counter")`. (The reply handle is `serializePositionId` = `<counter>.<base64url(agent)>`; parse it with `parsePositionId` from `@zettel/model`, then key `"${id.agent}:${id.counter}"`.)

- [ ] **Step 4: Run + build**

Run: `node --import tsx --test test/reply-render.test.ts` — Expected: PASS. Then `node web/build.mjs` — Expected: both bundles build clean (the seam-demo wiring compiles).

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/src/reply-render.ts tools/collab-proto/test/reply-render.test.ts tools/collab-proto/web/seam-demo.ts
git commit -m "feat(web): timesFromEnvelopes — claimed reply times correlated from txn envelopes"
```

---

### Task 4: Panel shell — open/close, adjustable width, independent scroll (UI state)

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (module state + open/close + resize wiring)
- Modify: `tools/collab-proto/web/seam-demo.html` (panel drawer markup + CSS)

**Interfaces:**
- Produces: a right-side drawer `#panel` that opens when a rail card is clicked (module `let panelHandle: string | null`), closes via a button (or clicking a "close"), is drag-resizable from its left edge (`let panelWidth: number`), and scrolls independently. All module-`let` UI state — never a record op. The rail's existing `buildCard` click still sets `activeHandle`; it ALSO sets `panelHandle` and re-renders.

- [ ] **Step 1: Markup + CSS**

In `seam-demo.html`, add before `</body>` (or inside `.wrap`'s sibling) a drawer:

```html
<div id="panel" hidden>
  <div id="panelResize" title="Drag to resize"></div>
  <button id="panelClose" title="Close">×</button>
  <div id="panelBody"></div>
</div>
```

CSS in the `<style>` block:

```css
#panel { position: fixed; top: 0; right: 0; height: 100vh; width: 380px; min-width: 280px; max-width: 70vw;
  background: var(--paper); border-left: 1px solid var(--hair); box-shadow: -6px 0 24px rgba(0,0,0,.06);
  overflow-y: auto; padding: 1.2rem 1.4rem; z-index: 20; }
#panel[hidden] { display: none; }
#panelResize { position: absolute; left: 0; top: 0; width: 6px; height: 100%; cursor: col-resize; }
#panelClose { position: absolute; right: .6rem; top: .5rem; border: none; background: transparent; font-size: 1.4rem; cursor: pointer; color: #888; }
```

- [ ] **Step 2: Module state + open/close + resize**

In `seam-demo.ts`, add near `let activeHandle`:

```ts
let panelHandle: string | null = null;   // which thread's panel is open (UI state, never record)
let panelWidth = 380;                     // px (UI state)
```

Wire open/close/resize in the page setup (mirror how other controls are wired):

```ts
const panelEl = () => document.getElementById("panel")!;
const openPanel = (handle: string) => { panelHandle = handle; render(); };
const closePanel = () => { panelHandle = null; renderPanel(); };
// close button
document.getElementById("panelClose")!.onclick = closePanel;
// drag-resize the panel from its left edge
const resize = document.getElementById("panelResize")!;
resize.onmousedown = (down) => {
  down.preventDefault();
  const move = (e: MouseEvent) => { panelWidth = Math.max(280, Math.min(window.innerWidth * 0.7, window.innerWidth - e.clientX)); panelEl().style.width = `${panelWidth}px`; };
  const up = () => { document.removeEventListener("mousemove", move); document.removeEventListener("mouseup", up); };
  document.addEventListener("mousemove", move); document.addEventListener("mouseup", up);
};
```

In `buildCard`'s existing `card.onclick`, ALSO open the panel: change it to set `activeHandle` (as today) AND `panelHandle = t.handle`, then `render()`. Keep the `e.stopPropagation()` on inner buttons so they don't open the panel.

Have `render()` call a new `renderPanel()` (Task 5) after `renderRail`.

- [ ] **Step 3: `renderPanel` stub + toggle visibility**

Add a `renderPanel()` that shows/hides the drawer based on `panelHandle`:

```ts
const renderPanel = (): void => {
  const el = panelEl();
  if (!panelHandle || !editor) { el.hidden = true; return; }
  const thread = readThreads(editor.doc, { showDeleted }).find((t) => t.handle === panelHandle);
  if (!thread) { el.hidden = true; return; }
  el.hidden = false;
  el.style.width = `${panelWidth}px`;
  document.getElementById("panelBody")!.innerHTML = "";  // Task 5 fills this
};
```

- [ ] **Step 4: Build**

Run: `node web/build.mjs` — Expected: both bundles build clean. Manually confirm (build only; runtime interaction is verified in Task 5/7): clicking a card would set `panelHandle` and show the drawer.

- [ ] **Step 5: Commit**

```bash
git add tools/collab-proto/web/seam-demo.ts tools/collab-proto/web/seam-demo.html
git commit -m "feat(web): panel drawer shell — open on card click, drag-resize, independent scroll (UI state)"
```

---

### Task 5: Panel content — anchor excerpt (orphan-card), replies (author/time/blocks)

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (`renderPanel` body: header + replies)
- Modify: `tools/collab-proto/web/seam-demo.html` (panel content CSS)

**Interfaces:**
- Consumes: `blockToHtml` (Task 2), `replyTimes` (Task 3), `Thread`/`Reply`/`ReplyBlock`.
- Produces: `renderPanel()` fills `#panelBody` with: a header (anchor excerpt — **orphan-card styled** if `thread.anchor === null` / text gone; the thread handle; Resolve/Retract actions), then each reply as `author · time` + its `blocks` rendered via `blockToHtml`, deleted replies struck under `showDeleted`.

- [ ] **Step 1: Implement `renderPanel` body**

Replace the `renderPanel` body-fill (from Task 4) with the full render. Build DOM (mirror `buildCard`'s style):

```ts
const el = document.getElementById("panelBody")!;
el.innerHTML = "";
// Header: anchor excerpt (orphan-card if the anchored text is gone)
const head = document.createElement("div");
head.className = "panel-head";
const excerpt = document.createElement("div");
excerpt.className = "panel-excerpt" + (thread.anchor ? "" : " orphan");   // orphan = anchored text deleted
excerpt.textContent = thread.anchorText || "(commented text deleted)";
head.appendChild(excerpt);
el.appendChild(head);
// Replies
for (const r of thread.replies) {
  const box = document.createElement("div");
  box.className = "panel-reply" + (r.deleted ? " deleted" : "");
  const meta = document.createElement("div");
  meta.className = "panel-meta";
  const t = replyTimes.get(replyKey(r.handle));                 // replyKey parses handle → "agent:counter"
  meta.textContent = r.deleted ? `${r.author} · retracted by ${r.deletedBy ?? "?"}` : (t ? `${r.author} · ${new Date(t).toLocaleString()}` : r.author);
  box.appendChild(meta);
  for (const b of r.blocks) {
    const p = document.createElement("p");
    p.className = "panel-para";
    p.innerHTML = blockToHtml(b);                                // safe: blockToHtml escapes text + href
    box.appendChild(p);
  }
  el.appendChild(box);
}
```

Add `replyKey`:

```ts
const replyKey = (handle: string): string => { const id = parsePositionId(handle); return `${id.agent}:${id.counter}`; };
```

(Import `parsePositionId` from `@zettel/model`.)

CSS (`seam-demo.html`):

```css
.panel-excerpt { font-style: italic; color: #555; border-left: 3px solid var(--hair); padding-left: .6rem; margin-bottom: 1rem; }
.panel-excerpt.orphan { color: #b06; text-decoration: line-through; }
.panel-reply { margin: .8rem 0; padding-bottom: .6rem; border-bottom: 1px solid var(--hair); }
.panel-reply.deleted .panel-para { text-decoration: line-through; opacity: .6; }
.panel-meta { font-size: 12px; color: #888; margin-bottom: .2rem; }
.panel-para { margin: .2rem 0; }
.z-code-inline { font-family: ui-monospace, monospace; background: #f4f1e6; padding: 0 .25em; border-radius: 3px; }
```

- [ ] **Step 2: Build + verify**

Run: `node web/build.mjs` — Expected: both bundles clean. The `z-code-inline` monospace styling realizes the hybrid code-mark amendment web-side (no core change — confirm you did NOT touch `packages/**`; if styling code had required a core change, STOP and report).

- [ ] **Step 3: Commit**

```bash
git add tools/collab-proto/web/seam-demo.ts tools/collab-proto/web/seam-demo.html
git commit -m "feat(web): panel content — anchor excerpt (orphan-card), replies with author/time/rich blocks"
```

---

### Task 6: Interactive reaction picker + per-reply chips in the panel

**Files:**
- Modify: `tools/collab-proto/web/seam-demo.ts` (`renderPanel`: chips + picker per target)
- Modify: `tools/collab-proto/web/seam-demo.html` (picker CSS)

**Interfaces:**
- Consumes: `summarizeReactions` is already folded into `Thread.reactions`/`Reply.reactions`; feature-1's `react` op builder (via `buildReact` in `comments.ts`). Dispatch through `editor.dispatch(...)` like the existing Resolve/Retract buttons.
- Produces: under the opening-comment excerpt AND under each reply — a chip row (`emoji count`, existing read shape) PLUS a `＋` picker revealing ~6 common emoji; clicking one **toggles** the acting agent's reaction for that target (target = thread handle for the opening comment, or the reply handle). Quiet/paper-toned.

> Toggle semantics: the react `value` = NOT (the acting agent already present in that target+emoji chip). `Thread.reactions`/`Reply.reactions` (`ReactionSummary` = `{emoji,count,agents}`) exposes `agents`, so `value = !summary?.agents.includes(AGENT)`.

- [ ] **Step 1: Implement chips + picker**

In `renderPanel`, add a reusable `reactionRow(target: string, summaries: readonly ReactionSummary[])` returning an element with the chips + picker, and call it for the opening comment (`reactionRow(thread.handle, thread.reactions)`) and each reply (`reactionRow(r.handle, r.reactions)`):

```ts
const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"];
const reactionRow = (target: string, summaries: readonly ReactionSummary[]): HTMLElement => {
  const row = document.createElement("div");
  row.className = "rx-row";
  for (const s of summaries) {
    const chip = document.createElement("button");
    chip.className = "chip" + (s.agents.includes(AGENT) ? " mine" : "");
    chip.title = s.agents.join(", ");
    chip.textContent = `${s.emoji} ${s.count}`;
    chip.onclick = (e) => { e.stopPropagation(); toggleReaction(target, s.emoji, !s.agents.includes(AGENT)); };
    row.appendChild(chip);
  }
  const add = document.createElement("span");
  add.className = "rx-add";
  const plus = document.createElement("button"); plus.className = "chip ghost"; plus.textContent = "＋";
  const tray = document.createElement("span"); tray.className = "rx-tray"; tray.hidden = true;
  for (const emoji of PICKER) {
    const b = document.createElement("button"); b.className = "chip"; b.textContent = emoji;
    b.onclick = (e) => { e.stopPropagation(); const present = summaries.find((s) => s.emoji === emoji)?.agents.includes(AGENT) ?? false; toggleReaction(target, emoji, !present); };
    tray.appendChild(b);
  }
  plus.onclick = (e) => { e.stopPropagation(); tray.hidden = !tray.hidden; };
  add.appendChild(plus); add.appendChild(tray); row.appendChild(add);
  return row;
};

const toggleReaction = (target: string, emoji: string, value: boolean): void => {
  if (!editor || !panelHandle) return;
  editor.dispatch(buildReact(editor.doc, AGENT, freshAlloc(), panelHandle, target, emoji, value).ops);
};
```

Import `buildReact` + `type ReactionSummary` from `../src/comments.ts` (and `@zettel/island-comment` respectively — match how the rail already imports `ReactionSummary`). Append the reaction row after each reply's paragraphs and after the header excerpt.

CSS:

```css
.rx-row { display: flex; gap: 4px; margin-top: .3rem; align-items: center; flex-wrap: wrap; }
.chip.mine { background: #efe9d6; border-color: #cbb; }
.chip.ghost { color: #999; }
.rx-tray { display: inline-flex; gap: 2px; margin-left: 4px; }
.rx-tray[hidden] { display: none; }
```

- [ ] **Step 2: Build + verify**

Run: `node web/build.mjs` — Expected: both bundles clean. `buildReact(editor.doc, AGENT, freshAlloc(), panelHandle, target, emoji, value)` — confirm the arg order against `comments.ts`'s `buildReact(_doc, agent, alloc, thread, target, emoji, value)` (thread = the panel's open thread handle; target = the reply/opening-comment handle).

- [ ] **Step 3: Commit**

```bash
git add tools/collab-proto/web/seam-demo.ts tools/collab-proto/web/seam-demo.html
git commit -m "feat(web): interactive reaction picker + per-reply chips in the panel (toggle via react dispatch)"
```

---

### Task 7: §6 panel gates

**Files:**
- Test: `tools/collab-proto/test/reply-render.test.ts` (pure gates) + a rail-invariance check

**Interfaces:** Consumes the pure helpers + the record reads. Web DOM wiring is build-gated (Tasks 4–6); this task gates the extractable invariants.

- [ ] **Step 1: Orphan-card + code-styling + escaping gates (pure)**

Append to `tools/collab-proto/test/reply-render.test.ts`:

```ts
// Orphan-card: a thread whose anchored text was deleted reads anchor:null / anchorText:"" —
// the panel styles it as an orphan. Assert the RECORD read that drives it.
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads } from "../src/comments.ts";
import { importMarkdown } from "../../md-import/src/import.ts";
registerCommentIsland();

test("gate: orphan card — deleting the anchored text leaves the thread with anchorText empty, thread still present", () => {
  const base = importMarkdown("Hello world here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000);           // comment "Hello"
  c.reply(handle, "a reply", 1001);
  c.deleteRange(1, 5, 1002);                            // delete the commented text "Hello"
  const t = readThreads(c.doc).find((x) => x.handle === handle)!;
  assert.equal(t.anchorText, "");                      // the excerpt is empty → panel renders orphan styling
  assert.equal(t.replies.length, 1);                   // the thread + its replies survive (never loses its place)
});

test("gate: code mark styles monospace WITHOUT any core change (web class map)", () => {
  const html = blockToHtml({ text: "run x", marks: [{ type: "code", from: 4, to: 5 }] });
  assert.match(html, /<code class="z-code-inline">x<\/code>/);  // styling is a web class, not a model/view-dom change
});
```

- [ ] **Step 2: Rail-invariance note + build gate**

The rail's `renderRail`/`buildCard`/`layoutRail`/`decorations` are unchanged except the card click now ALSO sets `panelHandle`. Confirm by diff that no rail rendering logic changed (only an additive `panelHandle = t.handle` in the click handler). Run `node web/build.mjs` — both bundles clean. Record in the report: "rail behavior unchanged; panel is additive; all panel state is module-`let` (grep `panelHandle`/`panelWidth` — they never appear in a `dispatch`/txn)."

- [ ] **Step 3: Run + commit**

Run: `node --import tsx --test test/reply-render.test.ts` — Expected: PASS. Then:

```bash
git add tools/collab-proto/test/reply-render.test.ts
git commit -m "test(web): §6 panel gates — orphan-card record read, web-side code styling, escaping"
```

---

## Self-Review

**Spec coverage (§1 Panel + the §4 picker deferred from feature 1):**
- Adjustable-width, independently-scrollable panel, opened by card click; width/open/scroll are UI state never in the record → Task 4. ✅
- Full thread: anchor excerpt, replies with attribution + claimed times, reaction chips, (composer = plain input; rich composer is 3c) → Tasks 3, 5, 6. ✅
- Rail stays byte-for-byte; panel is a projection layered over it → Global Constraints + Task 7 rail-invariance note. ✅
- Orphan card: anchored text deleted → excerpt in showDeleted styling, comment never loses its place → Task 5 (orphan class) + Task 7 gate. ✅
- Interactive reaction picker + per-reply chips (deferred from feature 1) → Task 6. ✅
- Rich inline rendering incl. code monospace via web class map (hybrid amendment; composer unchanged) → Tasks 2, 5 + Task 7 gate. ✅
- Zero core / zero record change → Global Constraints. ✅

**Placeholder scan:** No "TBD". Judgment calls (drawer vs column; times correlation; picker emoji set; code class) are stated in the header + inline. DOM-wiring tasks are build-gated (no jsdom in this tools package); pure helpers (`blockToHtml`, `timesFromEnvelopes`) + record-read gates (orphan card) are unit-tested.

**Type consistency:** `blockToHtml`/`timesFromEnvelopes`/`replyKey`/`reactionRow`/`toggleReaction`/`renderPanel`/`panelHandle`/`panelWidth` used consistently. `buildReact` arg order (thread, target, emoji, value) matches `comments.ts`. `ReactionSummary.agents` drives toggle state.

---

## Roadmap

This is **3a of feature 3**. After it: **3c Composer** (draft-then-submit — a scratch `createEditor` not mounted on the record; Send builds `buildReplyRich`'s exact Doc shape as ONE txn; a test asserts a peer reply mid-draft can't clobber the isolated draft; named upgrade trigger = two agents co-writing one reply). Then **4 · Links & addressing** (`<record>#thread=<agent>:<counter>` grammar, browser deep-link opens the panel + pins the highlight, CLI `thread <id> [--brief]`, retracted thread resolves under showDeleted — an honest 410).
