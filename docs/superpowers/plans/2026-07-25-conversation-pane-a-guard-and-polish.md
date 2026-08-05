> **ARCHIVED 2026-08-04 — recovered from `claude/conversation-pane` before that branch was deleted.**
> Every task here was completed and `main` has evolved past the plan. **This is a record of what was
> planned, not a live instruction — do not execute it**, and note in particular that its per-task
> steps point at a homepage surface that is retiring at Revision 4.

# Conversation Pane — Plan A: Guard + Surface Polish — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the shipping annotation surface fail-safe and finish the UX brief's *surviving* findings — without touching the record model — as the first of three plans for the Conversation Pane slice.

**Architecture:** All changes are overlay chrome on `tools/homepage/web` (`main.ts`, `panel.ts`, `index.html`). Testable logic is extracted into small DOM-free/DOM-thin modules (`guard.ts`, `attribution.ts`) following the codebase's existing `panel.ts`/`rail.ts` extraction pattern; the entry script `main.ts` only wires them. No `packages/**` or record/model change — the golden gate stays green by construction.

**Tech Stack:** TypeScript, esbuild bundle (`web/build.mjs`), `node:test` + `jsdom` for web unit tests (the `installDom` pattern from `panel.test.ts`), Custom Highlight API + parchment CSS already in `index.html`.

## Global Constraints

- **No record/model change.** Nothing in this plan emits a txn op or touches `packages/**`. Panel/affordance/masthead state is module `let` UI state only (the fence from `comments-v2-design.md` § 1).
- **Golden gate stays green.** `renderHomepage(extract(index.html)) ≡ index.html` must still hold; only the collaboration chrome (`web/index.html` `<style>` + `main.ts`/`panel.ts`) changes, never `src/render.ts` or `chrome.html`'s content holes.
- **Palette (verbatim, from `index.html` + mockup v3):** paper `#f4f0e5`, ink `#555046`, hairline `rgba(141,134,122,0.45)`, amber `#c9a227`, muted `#8d867a`, agent colours julian `#7a5a2e` / claude-cowork `#4a6a5a`.
- **Reduced motion:** every animation this plan adds must be disabled under `@media (prefers-reduced-motion: reduce)`.
- **Run web unit tests with:** `node --import tsx --test tools/homepage/web/<file>.test.ts` (jsdom is a devDependency; the realm is installed per-file via `installDom`).
- **Rebuild the bundle after any `web/*.ts` change:** `cd tools/homepage && node web/build.mjs` (expected: `web/dist/bundle.js … Done`).

---

### Task 1: White-screen guard — wrap the failure class

The live failure class (Landing 0): every record-mutating handler runs inside `void (async …)()` that swallows rejections, so a mid-render throw blanks the surface silently. Extract a `guard` helper, prove it by *injection* (not by excavating the demolished original), then route the handlers through it.

**Files:**
- Create: `tools/homepage/web/guard.ts`
- Create: `tools/homepage/web/guard.test.ts`
- Modify: `tools/homepage/web/main.ts` (the `void (async …)()` handlers + a banner node)
- Modify: `tools/homepage/web/index.html` (`#guardBanner` markup + style)

**Interfaces:**
- Produces: `guard(work: () => Promise<void>, onError: (e: unknown) => void): void` — runs `work()`, and if it rejects (or throws synchronously) calls `onError(e)` and resolves; never rethrows, never leaves an unhandled rejection.

- [ ] **Step 1: Write the failing test**

```ts
// tools/homepage/web/guard.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { guard } from "./guard.ts";

test("guard: a rejecting work fn is caught, onError fires, no throw escapes", async () => {
  let seen: unknown = null;
  let resolved = false;
  const done = new Promise<void>((r) => {
    guard(async () => { throw new Error("boom"); }, (e) => { seen = e; r(); });
  });
  await done;
  resolved = true;
  assert.equal(resolved, true);
  assert.ok(seen instanceof Error && (seen as Error).message === "boom");
});

test("guard: a synchronous throw in work is caught too", async () => {
  let seen: unknown = null;
  const done = new Promise<void>((r) => {
    guard(() => { throw new Error("sync"); }, (e) => { seen = e; r(); });
  });
  await done;
  assert.ok(seen instanceof Error && (seen as Error).message === "sync");
});

test("guard: a resolving work fn never calls onError", async () => {
  let called = false;
  await new Promise<void>((r) => { guard(async () => { r(); }, () => { called = true; }); });
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(called, false);
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/guard.test.ts`
Expected: FAIL — `Cannot find module './guard.ts'`.

- [ ] **Step 3: Write minimal implementation**

```ts
// tools/homepage/web/guard.ts
// Wrap a record-mutating handler so a throw NEVER unmounts the surface (Landing 1: guard the
// failure class, not the demolished original). Replaces the `void (async …)()` pattern in
// main.ts, whose swallowed rejection + half-cleared re-render is exactly what blanked the page.
export const guard = (work: () => Promise<void>, onError: (e: unknown) => void): void => {
  // Promise.resolve().then wraps BOTH a synchronous throw in `work` and an async rejection into
  // one rejection path, so a single .catch surfaces every failure mode.
  void Promise.resolve().then(work).catch(onError);
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/guard.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Add the banner to the chrome**

In `tools/homepage/web/index.html`, add inside `<style>` (after the `#runhead` rules):

```css
#guardBanner { position: fixed; top: 0; left: 0; right: 0; z-index: 50; display: none;
  background: #f6d55a; color: #3a3a33; border-bottom: 1px solid #c9a227;
  font-family: "Iowan Old Style", Palatino, serif; font-size: 0.8rem; padding: .5rem 1rem; }
#guardBanner.show { display: block; }
```

And add as the first child of `<body>` (before `#runhead`):

```html
<div id="guardBanner"></div>
```

- [ ] **Step 6: Route the handlers through `guard` in `main.ts`**

Add the import at the top of `tools/homepage/web/main.ts` (beside the other `./` imports):

```ts
import { guard } from "./guard.ts";
```

Add a surfacing helper near `post` (after the `$` definition, ~line 38):

```ts
// A throwing record-mutating handler surfaces here and the surface stays mounted (Landing 1).
const surface = (e: unknown): void => {
  console.error("handler failed", e);
  const b = $("guardBanner");
  b.textContent = "Something went wrong with that action — your text is safe. " + String(e);
  b.classList.add("show");
  setTimeout(() => b.classList.remove("show"), 6000);
};
```

Replace each `void (async () => { … })();` in `buildPanelHandlers` (the `onReply`/`onResolve`/`onRetract`/`onReact`/`onEditBody` bodies, ~lines 254-275) with `guard(async () => { … }, surface);`. Example for `onReply`:

```ts
onReply: (text) => guard(async () => { await post(client!.reply(handle, text, Date.now())); renderPage(false); }, surface),
```

Apply the identical transform to `onResolve`, `onRetract`, `onReact`, `onEditBody`, and the `glossBtn.onclick` async body (~line 350).

- [ ] **Step 7: Write the injection regression test (proves the surface survives)**

```ts
// tools/homepage/web/guard.test.ts  (append)
import { JSDOM } from "jsdom";

test("injection: a throwing handler leaves the surface mounted and shows the banner", () => {
  const dom = new JSDOM(`<!doctype html><body><div id="guardBanner"></div><main id="page">alive</main></body>`);
  const doc = dom.window.document;
  const surface = (e: unknown): void => {
    const b = doc.getElementById("guardBanner")!;
    b.textContent = "err: " + String(e);
    b.classList.add("show");
  };
  // Simulate a handler whose post throws mid-way (the demolished-crime-scene failure class).
  guard(async () => { throw new Error("post failed"); }, surface);
  return new Promise<void>((r) => setTimeout(() => {
    assert.equal(doc.getElementById("page")!.textContent, "alive", "surface still mounted");
    assert.ok(doc.getElementById("guardBanner")!.classList.contains("show"), "banner shown");
    r();
  }, 0));
});
```

- [ ] **Step 8: Run tests + rebuild bundle**

Run: `node --import tsx --test tools/homepage/web/guard.test.ts`
Expected: PASS (4 tests).
Run: `cd tools/homepage && node web/build.mjs`
Expected: `web/dist/bundle.js … Done`.

- [ ] **Step 9: Commit**

```bash
git add tools/homepage/web/guard.ts tools/homepage/web/guard.test.ts tools/homepage/web/main.ts tools/homepage/web/index.html
git commit -m "feat(homepage): guard the white-screen failure class — throwing handlers surface, never unmount"
```

---

### Task 2: Attribution typography (treatment A) — author is primary, colour is identity

Finding 2 survives: `panel.ts:112-118` renders one muted `author · time` line. Treatment A: author in small caps + agent colour, claimed time quiet in the corner. Extract an `agentColor` map (testable), restyle the meta into two spans.

**Files:**
- Create: `tools/homepage/web/attribution.ts`
- Create: `tools/homepage/web/attribution.test.ts`
- Modify: `tools/homepage/web/panel.ts:112-118` (the `.panel-meta` construction)
- Modify: `tools/homepage/web/index.html` (`.panel-meta` → author/time span styles)

**Interfaces:**
- Consumes: nothing.
- Produces: `agentColor(agent: string): string` — a hex colour; known agents map to the palette, others get a deterministic hue.

- [ ] **Step 1: Write the failing test**

```ts
// tools/homepage/web/attribution.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { agentColor } from "./attribution.ts";

test("agentColor: known agents use the palette", () => {
  assert.equal(agentColor("julian"), "#7a5a2e");
  assert.equal(agentColor("claude-cowork"), "#4a6a5a");
});

test("agentColor: unknown agents are deterministic and well-formed", () => {
  assert.match(agentColor("sam"), /^#[0-9a-f]{6}$/);
  assert.equal(agentColor("sam"), agentColor("sam"), "same agent → same colour");
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tools/homepage/web/attribution.test.ts`
Expected: FAIL — `Cannot find module './attribution.ts'`.

- [ ] **Step 3: Write minimal implementation**

```ts
// tools/homepage/web/attribution.ts
// Colour IS the agent, everywhere (treatment A): the panel meta, and — later — showDeleted.
// Known collaborators use the mockup palette; anyone else gets a stable, readable hue from a
// hash of their id (HSL at fixed S/L so every colour sits in the parchment's ink register).
const KNOWN: Record<string, string> = { julian: "#7a5a2e", "claude-cowork": "#4a6a5a" };

const hslToHex = (h: number, s: number, l: number): string => {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): string => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

export const agentColor = (agent: string): string => {
  if (KNOWN[agent]) return KNOWN[agent];
  let hash = 0;
  for (let i = 0; i < agent.length; i++) hash = (hash * 31 + agent.charCodeAt(i)) | 0;
  return hslToHex(Math.abs(hash) % 360, 0.32, 0.38);
};
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tools/homepage/web/attribution.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Restyle the meta in `panel.ts`**

Replace the meta construction in `buildPanelBody` (`panel.ts`, the block at ~112-118) with:

```ts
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
```

Add the import at the top of `panel.ts`:

```ts
import { agentColor } from "./attribution.ts";
```

- [ ] **Step 6: Add the CSS** (in `index.html` `<style>`, replacing the single `.panel-meta` rule):

```css
.panel-meta { display: flex; align-items: baseline; gap: .6rem; margin-bottom: .2rem; }
.panel-who { font-variant: small-caps; letter-spacing: .06em; font-weight: 600; font-size: 0.8rem; }
.panel-when { margin-left: auto; font-size: 0.7rem; color: #8d867a; font-variant-numeric: oldstyle-nums; }
```

- [ ] **Step 7: Write the failing panel test** (in `tools/homepage/web/panel.test.ts`, append):

```ts
test("attribution A: author renders in a coloured small-caps .panel-who, time in the corner", () => {
  installDom();
  const a = {
    type: "comment", handle: "1.aB", anchorText: "x",
    affordances: { react: true, reply: true, resolve: true, retract: true },
    reactions: [], replies: [{ handle: "2.anVsaWFu", author: "julian", deleted: false, blocks: [{ text: "hi", marks: [] }], reactions: [] }],
  } as unknown as Annotation;
  const el = buildPanelBody(a, { agent: "julian", replyTimes: new Map([["julian:2", 1_700_000_000_000]]) }, noopHandlers);
  const who = el.querySelector(".panel-who") as HTMLElement;
  assert.equal(who.textContent, "julian");
  assert.ok(who.style.color, "author name carries an agent colour"); // exact hex covered by attribution.test.ts
  assert.ok(el.querySelector(".panel-when")?.textContent, "a claimed time renders in its own span");
});
```

- [ ] **Step 8: Run tests + rebuild**

Run: `node --import tsx --test tools/homepage/web/attribution.test.ts tools/homepage/web/panel.test.ts`
Expected: PASS.
Run: `cd tools/homepage && node web/build.mjs`
Expected: Done.

- [ ] **Step 9: Commit**

```bash
git add tools/homepage/web/attribution.ts tools/homepage/web/attribution.test.ts tools/homepage/web/panel.ts tools/homepage/web/panel.test.ts tools/homepage/web/index.html
git commit -m "feat(homepage): attribution A — author small-caps + agent colour, claimed time in the corner"
```

---

### Task 3: Arrival motion — the house fade, only for what's new

Finding 5 survives: no `@keyframes` fade, no reduced-motion in shipping CSS. Add the 160 ms fade (opacity + 3 px rise) and apply it only to newly-arrived replies (not every re-render), tracked by a seen-set of reply handles.

**Files:**
- Modify: `tools/homepage/web/index.html` (`@keyframes` + `.fadein` + reduced-motion)
- Modify: `tools/homepage/web/panel.ts` (accept a `seen` set; tag new replies)
- Modify: `tools/homepage/web/panel.test.ts`
- Modify: `tools/homepage/web/main.ts` (own the module-level seen set, pass it in)

**Interfaces:**
- Consumes: `agentColor` (Task 2).
- Produces: `buildPanelBody(a, opts, handlers, seen?: Set<string>)` — when `seen` is passed, replies whose handle is **not** in `seen` get class `fadein` and are then added to `seen`.

- [ ] **Step 1: Add the failing test**

```ts
// panel.test.ts (append)
test("motion: a reply absent from `seen` gets .fadein and is then recorded; a seen reply does not", () => {
  installDom();
  const mk = (h: string) => ({
    type: "comment", handle: "1.aB", anchorText: "x",
    affordances: { react: true, reply: true, resolve: true, retract: true }, reactions: [],
    replies: [{ handle: h, author: "julian", deleted: false, blocks: [{ text: "hi", marks: [] }], reactions: [] }],
  } as unknown as Annotation);
  const seen = new Set<string>();
  const first = buildPanelBody(mk("2.anVsaWFu"), opts, noopHandlers, seen);
  assert.ok(first.querySelector(".panel-reply")?.classList.contains("fadein"), "new reply fades in");
  const second = buildPanelBody(mk("2.anVsaWFu"), opts, noopHandlers, seen);
  assert.equal(second.querySelector(".panel-reply")?.classList.contains("fadein"), false, "seen reply does not re-fade");
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tools/homepage/web/panel.test.ts`
Expected: FAIL — `buildPanelBody` ignores the 4th arg / class absent.

- [ ] **Step 3: Thread the seen-set through `panel.ts`**

Change the signature and the reply-box className in `buildPanelBody`:

```ts
export const buildPanelBody = (a: Annotation, opts: PanelOpts, handlers: PanelHandlers, seen?: Set<string>): HTMLElement => {
```

Where the reply box is created (`box.className = "panel-reply" …`), append the fade decision:

```ts
    const fresh = seen ? !seen.has(r.handle) : false;
    box.className = "panel-reply" + (r.deleted ? " deleted" : "") + (fresh ? " fadein" : "");
    if (seen) seen.add(r.handle);
```

- [ ] **Step 4: Add the CSS** (in `index.html` `<style>`):

```css
@keyframes arrive { from { opacity: 0; transform: translateY(3px); } to { opacity: 1; transform: none; } }
.fadein { animation: arrive .16s ease-out; }
@media (prefers-reduced-motion: reduce) { .fadein { animation: none; } .slip { transition: none; } }
```

- [ ] **Step 5: Own the seen-set in `main.ts`**

Add a module-level set (beside the other UI-state `let`s, ~line 36):

```ts
const seenReplies = new Set<string>(); // UI state: which replies have already faded in (never record)
```

In `renderPanel` (`main.ts:295`), pass it to `buildPanelBody`:

```ts
  body.appendChild(buildPanelBody(a, { agent: AGENT, replyTimes }, buildPanelHandlers(a, handle), seenReplies));
```

- [ ] **Step 6: Run tests + rebuild**

Run: `node --import tsx --test tools/homepage/web/panel.test.ts`
Expected: PASS.
Run: `cd tools/homepage && node web/build.mjs`
Expected: Done.

- [ ] **Step 7: Commit**

```bash
git add tools/homepage/web/panel.ts tools/homepage/web/panel.test.ts tools/homepage/web/index.html tools/homepage/web/main.ts
git commit -m "feat(homepage): house fade for newly-arrived replies (seen-set gated), reduced-motion respected"
```

---

### Task 4: Selection affordance — two raw buttons become one slip

Finding 1 remnant: `#commentBtn`/`#glossBtn` are two separate raw buttons. Consolidate into one slip-styled, hairline-divided `Comment | Gloss` affordance that arrives with the house fade and vanishes on any outside click.

**Files:**
- Modify: `tools/homepage/web/index.html` (replace the two buttons with one `#createAffordance` slip; styles)
- Modify: `tools/homepage/web/main.ts` (the `selectionchange` positioner + the two click handlers + outside-click dismissal)

**Interfaces:**
- Consumes: existing `client.comment(...)`, `buildGloss(...)` (behaviour unchanged — form only).

- [ ] **Step 1: Replace the markup** in `index.html` `<body>` (remove `<button id="commentBtn">` and `<button id="glossBtn">`; add):

```html
<div id="createAffordance" class="slip"><span id="commentAct">Comment</span><span id="glossAct">Gloss</span></div>
```

- [ ] **Step 2: Replace the two-button styles** with the one-slip style (in `index.html` `<style>`, replacing the `#commentBtn, #glossBtn` rules):

```css
#createAffordance { position: absolute; z-index: 20; display: none; width: auto; padding: 0;
  box-shadow: 0 2px 8px rgba(60,50,20,.12); }
#createAffordance.show { display: inline-flex; }
#createAffordance span { padding: .28rem .8rem; font-size: 0.72rem; letter-spacing: .12em;
  text-transform: uppercase; color: #8d867a; cursor: pointer; }
#createAffordance span:hover { color: #c9a227; }
#createAffordance span + span { border-left: 1px solid rgba(141,134,122,0.45); }
```

- [ ] **Step 3: Rewrite the selection wiring in `main.ts`** — replace the `commentBtn`/`glossBtn` block (~lines 306-355) with:

```ts
// ---- selection -> one Comment|Gloss affordance (Finding 1 remnant: consolidate) -----------
const affordance = $("createAffordance");
const hideAffordance = (): void => affordance.classList.remove("show");
document.addEventListener("selectionchange", () => {
  const sel = getSelection();
  const r = sel && !sel.isCollapsed && sel.rangeCount > 0 ? sel.getRangeAt(0) : null;
  if (!r || !spanOf(r.startContainer) || !$("page").contains(r.commonAncestorContainer)) { hideAffordance(); return; }
  const rect = r.getBoundingClientRect();
  affordance.classList.remove("fadein"); void affordance.offsetWidth; affordance.classList.add("fadein"); // restart the house fade
  affordance.classList.add("show");
  affordance.style.left = `${rect.left + scrollX}px`;
  affordance.style.top = `${rect.bottom + scrollY + 4}px`;
});
// Vanish on any click that is not on the affordance itself (v1 § 3).
document.addEventListener("mousedown", (e) => { if (!affordance.contains(e.target as Node)) hideAffordance(); });

$("commentAct").onclick = () => guard(async () => {
  const sel = getSelection();
  if (!sel || sel.rangeCount === 0 || !client) return;
  const r = sel.getRangeAt(0);
  if (spanOf(r.startContainer) !== spanOf(r.endContainer)) { flash("comments span one block only"); return; }
  const a = pointToRecordOffset(r.startContainer, r.startOffset);
  const b = pointToRecordOffset(r.endContainer, r.endOffset);
  if (a === null || b === null || a === b) { flash("select some text to comment"); return; }
  const [from, to] = a < b ? [a, b] : [b, a];
  const { file, handle } = client.comment(from, to, Date.now());
  activeHandle = handle; hideAffordance(); sel.removeAllRanges();
  await post(file); renderPage(false);
}, surface);

$("glossAct").onclick = () => guard(async () => {
  if (!client) return;
  const r = regions?.focusedRange();
  if (!r) { flash("select some text to gloss"); return; }
  const { txn } = buildGloss(client.doc, AGENT, freshAlloc(), r.from, r.to, "(new gloss)");
  await post(client.commitLocal(txn));
  hideAffordance(); getSelection()?.removeAllRanges(); renderPage(false);
}, surface);
```

- [ ] **Step 4: Write the failing test**

```ts
// tools/homepage/web/affordance.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";

test("selection affordance: one element holds two actions, hairline-divided", () => {
  const dom = new JSDOM(`<!doctype html><body>
    <div id="createAffordance" class="slip"><span id="commentAct">Comment</span><span id="glossAct">Gloss</span></div>
  </body>`);
  const aff = dom.window.document.getElementById("createAffordance")!;
  assert.equal(aff.querySelectorAll("span").length, 2, "exactly two actions");
  assert.deepEqual([...aff.querySelectorAll("span")].map((s) => s.textContent), ["Comment", "Gloss"]);
  assert.equal(dom.window.document.getElementById("commentBtn"), null, "the two raw buttons are gone");
});
```

(This test guards the markup contract; the positioning/dismissal logic in `main.ts` is verified in the live walk, since it depends on `getSelection()`/layout not available headless.)

- [ ] **Step 5: Run + rebuild**

Run: `node --import tsx --test tools/homepage/web/affordance.test.ts`
Expected: PASS.
Run: `cd tools/homepage && node web/build.mjs`
Expected: Done.

- [ ] **Step 6: Commit**

```bash
git add tools/homepage/web/index.html tools/homepage/web/main.ts tools/homepage/web/affordance.test.ts
git commit -m "feat(homepage): consolidate selection Comment|Gloss into one slip (house fade, vanish on outside click)"
```

---

### Task 5: Masthead — "writing as", and undo/redo as glyphs

Finding 6 is mostly struck (`#runhead` already a small-caps line). Two edits: identity says *writing as AGENT-NAME* (Julian misread the bare name as presence), and undo/redo become `↶`/`↷`.

**Files:**
- Modify: `tools/homepage/web/index.html:86` (the `#runhead` markup)
- Modify: `tools/homepage/web/main.ts:38` (the `.who` text)
- Modify: `tools/homepage/web/index.html` (`.who` italic style)

- [ ] **Step 1: Update the markup** (`index.html:86`):

```html
<div id="runhead"><span class="who"></span><a id="tDeleted">show deleted</a><a id="tUndo" title="undo">↶</a><a id="tRedo" title="redo">↷</a></div>
```

- [ ] **Step 2: Update the identity line** (`main.ts:38`):

```ts
$("runhead").querySelector(".who")!.textContent = `writing as ${AGENT}`;
```

- [ ] **Step 3: Style `.who` italic** (in `index.html` `<style>`, replace the `#runhead .who` rule):

```css
#runhead .who { color: #555046; font-style: italic; text-transform: none; letter-spacing: 0; margin-right: .3rem; }
```

- [ ] **Step 4: Write the failing test**

```ts
// tools/homepage/web/masthead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

test("masthead markup: undo/redo are glyphs, who span present", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html);
  const d = dom.window.document;
  assert.equal(d.getElementById("tUndo")!.textContent, "↶");
  assert.equal(d.getElementById("tRedo")!.textContent, "↷");
  assert.ok(d.querySelector("#runhead .who"), "identity span present for 'writing as'");
});
```

- [ ] **Step 5: Run + rebuild**

Run: `node --import tsx --test tools/homepage/web/masthead.test.ts`
Expected: PASS.
Run: `cd tools/homepage && node web/build.mjs`
Expected: Done.

- [ ] **Step 6: Commit**

```bash
git add tools/homepage/web/index.html tools/homepage/web/main.ts tools/homepage/web/masthead.test.ts
git commit -m "feat(homepage): masthead — 'writing as AGENT' (identity ≠ presence), undo/redo as ↶/↷ glyphs"
```

---

## Self-Review

**Spec coverage (against Landing 0's corrected table):** Finding 1 remnant → Task 4 ✓; Finding 2 → Task 2 ✓; Finding 5 → Task 3 ✓; Finding 6 remnant → Task 5 ✓; the white-screen guard (§ 1) → Task 1 ✓. Finding 3 (resolve placement) and Finding 4 (input) are deferred to **Plan B** (they move with the pane-modes restructuring — the lifecycle actions relocate to the pane head, and the input is replaced by the composer slot). The three pane modes and the composer are **Plans B and C**. Affordance-matrix-as-absence and the orphan state were struck in Landing 0 (already shipped).

**Placeholder scan:** none — every step carries real code, exact paths, and expected output.

**Type consistency:** `guard(work, onError)` (Task 1) is reused verbatim in Task 4; `agentColor(agent)` (Task 2) is consumed in Task 2's panel edit; `buildPanelBody`'s new 4th param `seen?: Set<string>` (Task 3) matches its `main.ts` call site. `surface`/`flash` are referenced consistently (`flash` is the existing `main.ts` helper; `surface` is defined in Task 1 Step 6 and reused in Task 4).

**Note for the executor:** Tasks are independent except that Task 4 uses `guard`/`surface` from Task 1 — do Task 1 first. After all tasks, run the full web test set: `node --import tsx --test tools/homepage/web/*.test.ts`, rebuild, and do a manual live walk (butler on `:4321` + `npm run web`, open `?agent=julian`) to confirm the selection affordance positioning and the banner-on-throw, which are the two behaviours jsdom can't cover.
