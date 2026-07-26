# Mentions — the summons object and the composer's `@` — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A mention becomes a real void object in the record, insertable from the reply composer, and `zettel watch` (board row 4) gets a tested `mentionedSeats(txn)` to wake on.

**Architecture:** A mention is an `InlineObjectRun` (`objectType: "mention"`, `props: {seat}`) occupying one position inside a comment thread's `body` slot. On both sides of the pipeline it is represented as **one `U+FFFC` character in the block text plus one entry in an `objects` array** — that keeps text offsets and position offsets aligned, so the existing mark machinery (`blockMarks`, `addMark`) needs no change. Minting happens at submit, in `Client.reply`, which both the browser panel and `zettel reply` already call.

**Tech Stack:** TypeScript, vitest for `packages/**` (`npx vitest run <file>`), Node 22 native test runner for `tools/**` (`node --import tsx --test <file>`), jsdom for DOM units, no new dependencies.

**Spec:** `docs/superpowers/specs/2026-07-26-mention-routing-design.md`. Read it before Task 1 — every decision below is justified there.

## Global Constraints

- **Repo root for every path below:** `/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6` (a worktree; branch `claude/mention-routing`). `Files:` blocks use repo-relative paths; `Run:` lines use absolute paths.
- **The record is append-only.** Nothing in this plan edits or deletes a file under `site/homepage.zettel/`. Browser verification (Task 9) runs against a **copy** of the record; the live record is never written.
- **The dateline ("Revision N") is Julian's hand alone** — no test, fixture, or code may touch or assert it.
- **🧊 The standing freeze holds:** no gloss→island migration, no compaction, no re-serialization of `base.json`, no republish of `site/index.html`.
- **A package may never import from `tools/`.** `@zettel/marginalia` stays DOM-free and tools-free. (This is why Task 1 exists.)
- **Zero core edits.** No file under `packages/model`, `packages/projection`, `packages/view-dom`, `packages/editor`, or `packages/editor-core` is modified by this plan.
- **Every new gate must be seen red before its fix.** A step that says "verify it fails" is not optional, and the expected failure text is given.
- **Scope is comment replies only** — not gloss bodies, not prose, no view-dom rendering.
- **Mentionable seats arrive as a parameter**, never fetched by a package.
- Commit after every task. Conventional-commit style, matching the log (`feat(marginalia): …`, `fix(homepage/web): …`).

---

## File Structure

**Create**
- `packages/marginalia/src/agent-color.ts` — `agentColor`, moved down from tools (Finding 1).
- `packages/marginalia/src/agent-color.test.ts` — the characterization pins for the move.
- `packages/marginalia/src/mentions.ts` — the mention vocabulary: constants, `parseMentions`, `mentionedSeats`, `seatsInDoc`.
- `packages/marginalia/src/mentions.test.ts` — mention unit + round-trip + wake-contract gates.
- `tools/homepage/web/mention-menu.ts` — the `@` menu (DOM, no record knowledge).
- `tools/homepage/web/mention-menu.test.ts` — jsdom gates for the menu.

**Modify**
- `packages/marginalia/src/index.ts` — export the two new modules.
- `packages/marginalia/src/comments.ts` — `InlinePara.objects`, `ReplyBlock.objects`, `buildReplyRich` emits object runs, `readReplies` reads them.
- `packages/marginalia/src/reply-render.ts` — `blockToHtml(block, opts?)` renders chips.
- `tools/homepage/web/attribution.ts` — becomes a re-export.
- `tools/collab-proto/src/client-core.ts` — `Client.reply(handle, markdown, time?, seats?)`.
- `tools/zettel-cli/src/index.ts` — pass `seatsInDoc(c.doc)` at both reply call-sites.
- `tools/homepage/web/panel.ts` — `PanelOpts.seats`, chip self-marking, composer menu hook.
- `tools/homepage/web/main.ts` — roster state, `mentionableSeats()`, wire both through.
- `tools/homepage/web/index.html` — chip + menu CSS.
- `docs/task-board.md` — row 6 landed.

---

### Task 1: Move `agentColor` into the package (Finding 1)

`blockToHtml` (a package) must colour chips, and `agentColor` lives in `tools/`. Move it down; the tools file becomes a re-export so no call-site changes.

**Files:**
- Create: `packages/marginalia/src/agent-color.ts`
- Create: `packages/marginalia/src/agent-color.test.ts`
- Modify: `packages/marginalia/src/index.ts`
- Modify: `tools/homepage/web/attribution.ts` (entire contents replaced by a re-export)

**Interfaces:**
- Consumes: nothing.
- Produces: `agentColor(agent: string): string` exported from `@zettel/marginalia`, and unchanged from `tools/homepage/web/attribution.ts`.

- [ ] **Step 1: Capture the current outputs (characterization baseline)**

Run:
```bash
node --import tsx -e "import('/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage/web/attribution.ts').then(m=>['julian','claude-cowork','advisor/claude','import/html','cc/confident-pasteur-d734d6','cc/gloss-in-editor','constructor','__proto__'].forEach(s=>console.log(s,m.agentColor(s))))"
```

Copy the printed pairs — they are pasted verbatim into the test in Step 2. Do not hand-compute them.

- [ ] **Step 2: Write the failing test**

Create `packages/marginalia/src/agent-color.test.ts`. Replace each `PASTE_…` with the hex printed for that seat in Step 1:

```ts
import { test, expect } from "vitest";
import { agentColor } from "./agent-color.js";

// Characterization of the Finding 1 move: agentColor came down from
// tools/homepage/web/attribution.ts, where it was already load-bearing for reply attribution,
// the roster and showDeleted. These hexes were captured from the tools implementation BEFORE
// the move (see the plan's Task 1 Step 1), so a changed colour is a red test here rather than
// a silently redecorated page.
const BASELINE: readonly (readonly [string, string])[] = [
  ["julian", "PASTE_julian"],
  ["claude-cowork", "PASTE_claude-cowork"],
  ["advisor/claude", "PASTE_advisor/claude"],
  ["import/html", "PASTE_import/html"],
  ["cc/confident-pasteur-d734d6", "PASTE_cc/confident-pasteur-d734d6"],
  ["cc/gloss-in-editor", "PASTE_cc/gloss-in-editor"],
];

test("agentColor: every seat keeps the colour it had before the move", () => {
  for (const [seat, hex] of BASELINE) expect(agentColor(seat)).toBe(hex);
});

test("agentColor: unknown seats are deterministic and well-formed", () => {
  expect(agentColor("sam")).toMatch(/^#[0-9a-f]{6}$/);
  expect(agentColor("sam")).toBe(agentColor("sam"));
});

// A Map (not an object literal) backs the known palette, so a seat named after an
// Object.prototype member is an ordinary miss rather than an inherited hit.
test("agentColor: reserved-word seat ids don't collide with Object.prototype", () => {
  for (const id of ["constructor", "__proto__", "toString"]) expect(agentColor(id)).toMatch(/^#[0-9a-f]{6}$/);
});
```

- [ ] **Step 3: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/agent-color.test.ts`
Expected: FAIL — `Failed to resolve import "./agent-color.js"`.

- [ ] **Step 4: Create the moved module**

Create `packages/marginalia/src/agent-color.ts` with the body moved **verbatim** from `tools/homepage/web/attribution.ts` (do not retype it — copy the file), with its doc comment updated to say where it now lives:

```ts
// Colour IS the agent, everywhere (treatment A): the panel meta, the roster, mention chips, and
// — later — showDeleted. Known collaborators use the mockup palette; anyone else gets a stable,
// readable hue from a hash of their id (HSL at fixed S/L so every colour sits in the parchment's
// ink register).
//
// This lives in the package, not in tools/, because `blockToHtml` (reply-render.ts) colours
// mention chips and a package may never import from tools/ — the same boundary that keeps
// markdown parsing on the tools side of buildReplyRich. tools/homepage/web/attribution.ts is now
// a re-export, so every existing call-site keeps its import path.
const KNOWN = new Map<string, string>([["julian", "#7a5a2e"], ["claude-cowork", "#4a6a5a"]]);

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
  const known = KNOWN.get(agent);
  if (known) return known;
  let hash = 0;
  for (let i = 0; i < agent.length; i++) hash = (hash * 31 + agent.charCodeAt(i)) | 0;
  return hslToHex(Math.abs(hash) % 360, 0.32, 0.38);
};
```

- [ ] **Step 5: Export it from the package index**

Modify `packages/marginalia/src/index.ts` — add the line after the existing exports:

```ts
export * from "./agent-color.js";
```

- [ ] **Step 6: Run the test to verify it passes**

Run: `npx vitest run packages/marginalia/src/agent-color.test.ts`
Expected: PASS, 3 tests.

- [ ] **Step 7: Turn the tools file into a re-export**

Replace the **entire contents** of `tools/homepage/web/attribution.ts` with:

```ts
// agentColor moved down into @zettel/marginalia (the package renders mention chips and may not
// import from tools/). This file stays as the tools-side name so every existing call-site —
// panel.ts, presence.ts, and their tests — keeps its import path unchanged.
export { agentColor } from "@zettel/marginalia";
```

- [ ] **Step 8: Verify the tools side is untouched behaviourally**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage/web/'*.test.ts`
Expected: PASS — including `attribution.test.ts` with **no edits to its assertions** (`julian` → `#7a5a2e`, `claude-cowork` → `#4a6a5a`) and `presence.test.ts`, which compares roster squares against `agentColor` through the re-export.

- [ ] **Step 9: Commit**

```bash
git add packages/marginalia/src/agent-color.ts packages/marginalia/src/agent-color.test.ts packages/marginalia/src/index.ts tools/homepage/web/attribution.ts
git commit -m "refactor(marginalia): agentColor moves into the package; tools re-exports (spec Finding 1)"
```

---

### Task 2: The mention vocabulary and the token parser

The pure function that turns `@seat` text into sentinel + objects, with the three-arm mark arithmetic. No record, no DOM.

**Files:**
- Create: `packages/marginalia/src/mentions.ts`
- Create: `packages/marginalia/src/mentions.test.ts`
- Modify: `packages/marginalia/src/index.ts`
- Modify: `packages/marginalia/src/comments.ts` (add `objects` to `InlinePara` only)

**Interfaces:**
- Consumes: `InlinePara`, `ReplyMarkSpan` from `./comments.js`.
- Produces:
  - `MENTION_OBJECT = "mention"`, `MENTION_SENTINEL = "￼"`
  - `interface MentionRef { readonly offset: number; readonly seat: string }`
  - `parseMentions(paras: readonly InlinePara[], seats: readonly string[]): InlinePara[]`
  - `InlinePara.objects?: readonly MentionRef[]`

- [ ] **Step 1: Write the failing test**

Create `packages/marginalia/src/mentions.test.ts`:

```ts
import { test, expect } from "vitest";
import { parseMentions, MENTION_SENTINEL } from "./mentions.js";
import type { InlinePara } from "./index.js";

const SEATS = ["julian", "cc/foo", "cc/foo-bar", "advisor/claude"];
const para = (text: string, spans: InlinePara["spans"] = []): InlinePara => ({ text, spans });

test("a bare @seat becomes one sentinel plus one object", () => {
  const [p] = parseMentions([para("hey @julian look")], SEATS);
  expect(p!.text).toBe(`hey ${MENTION_SENTINEL} look`);
  expect(p!.objects).toEqual([{ offset: 4, seat: "julian" }]);
});

test("an unknown @token is left exactly as typed", () => {
  const [p] = parseMentions([para("hey @some-agent look")], SEATS);
  expect(p!.text).toBe("hey @some-agent look");
  expect(p!.objects ?? []).toEqual([]);
});

test("an email address never triggers: @ must follow a non-alphanumeric", () => {
  const [p] = parseMentions([para("write to julian@julian please")], SEATS);
  expect(p!.text).toBe("write to julian@julian please");
  expect(p!.objects ?? []).toEqual([]);
});

test("longest match wins: @cc/foo-bar is not @cc/foo plus '-bar'", () => {
  const [p] = parseMentions([para("ping @cc/foo-bar")], SEATS);
  expect(p!.objects).toEqual([{ offset: 5, seat: "cc/foo-bar" }]);
  expect(p!.text).toBe(`ping ${MENTION_SENTINEL}`);
});

test("trailing punctuation stays text", () => {
  const [p] = parseMentions([para("ok @julian, thanks")], SEATS);
  expect(p!.text).toBe(`ok ${MENTION_SENTINEL}, thanks`);
});

test("two mentions in one paragraph both mint, offsets in final space", () => {
  const [p] = parseMentions([para("@julian and @cc/foo")], SEATS);
  expect(p!.text).toBe(`${MENTION_SENTINEL} and ${MENTION_SENTINEL}`);
  expect(p!.objects).toEqual([{ offset: 0, seat: "julian" }, { offset: 6, seat: "cc/foo" }]);
});

test("a user-typed sentinel is stripped and mints nothing", () => {
  const [p] = parseMentions([para(`a${MENTION_SENTINEL}b`)], SEATS);
  expect(p!.text).toBe("ab");
  expect(p!.objects ?? []).toEqual([]);
});

// --- the decisive pin: all three arms of the same arithmetic -------------------------------

test("ARM 1 — a mark AFTER a mention shifts with the text", () => {
  const [p] = parseMentions([para("hey @julian bold here", [{ type: "bold", from: 12, to: 16 }])], SEATS);
  expect(p!.text).toBe(`hey ${MENTION_SENTINEL} bold here`);
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe("bold");
});

test("ARM 2 — a mark COVERING a mention shrinks by the same amount", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 11 }])], SEATS);
  expect(p!.text).toBe(`a ${MENTION_SENTINEL} b`);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 5 });
});

test("ARM 3 — a mark that STARTS INSIDE the token clamps to the sentinel", () => {
  // bold opens mid-token (offset 6, inside "@julian" at 2..9) and closes after it.
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 6, to: 11 }])], SEATS);
  expect(p!.text).toBe(`a ${MENTION_SENTINEL} b`);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 2, to: 5 });
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe(`${MENTION_SENTINEL} b`);
});

test("ARM 3b — a mark that ENDS INSIDE the token clamps to the sentinel's end", () => {
  const [p] = parseMentions([para("a @julian b", [{ type: "bold", from: 0, to: 6 }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "bold", from: 0, to: 3 });
});

test("mark values survive the remap", () => {
  const [p] = parseMentions([para("see @julian docs", [{ type: "link", from: 12, to: 16, value: "https://x" }])], SEATS);
  expect(p!.spans[0]).toMatchObject({ type: "link", value: "https://x" });
  expect(p!.text.slice(p!.spans[0]!.from, p!.spans[0]!.to)).toBe("docs");
});

test("no seats known → the text is returned untouched", () => {
  const [p] = parseMentions([para("hey @julian")], []);
  expect(p!.text).toBe("hey @julian");
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — `Failed to resolve import "./mentions.js"`.

- [ ] **Step 3: Add `objects` to `InlinePara`**

Modify `packages/marginalia/src/comments.ts`. Replace the `InlinePara` interface (currently one line above `buildReplyRich`) with:

```ts
// A mention contributes exactly ONE `U+FFFC` character to `text` and one entry to `objects`,
// whose `offset` indexes that character. One object = one position = one char, which is why
// `spans` (offset-based) need no special handling anywhere downstream. See mentions.ts.
export interface InlinePara {
  readonly text: string;
  readonly spans: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
}
```

- [ ] **Step 4: Write the implementation**

Create `packages/marginalia/src/mentions.ts`:

```ts
import type { InlinePara, ReplyMarkSpan } from "./comments.js";

// A mention is a VOID inline object: one position, zero slots, `props.seat` naming the seat
// summoned. Outside the record it travels as one U+FFFC (OBJECT REPLACEMENT CHARACTER) in the
// text plus one entry in `objects` — the convention that keeps text offsets and position
// offsets aligned so mark spans need no special case.
export const MENTION_OBJECT = "mention";
export const MENTION_SENTINEL = "￼";

export interface MentionRef { readonly offset: number; readonly seat: string }

// One rewrite of a paragraph's text: [from, to) becomes `text`. A mention edit replaces the
// `@seat` token with the sentinel and carries a seat; a hygiene edit deletes a user-typed
// sentinel and carries none. Both go through the same offset remap, so the arithmetic that
// matters is exercised by both cases.
interface Edit { readonly from: number; readonly to: number; readonly text: string; readonly seat?: string }

// `@` only triggers at a word boundary — start of paragraph, or after a non-alphanumeric. This
// is what keeps `julian@example.com` an email address rather than a summons.
const isBoundary = (prev: string | undefined): boolean => prev === undefined || !/[\p{L}\p{N}]/u.test(prev);

// Map an OLD offset into the post-edit space. `bias` decides what happens to an offset that
// falls strictly INSIDE a replaced token: a span start clamps to the replacement's start, a
// span end clamps to its end — so a mark that only partially overlapped a token comes out
// covering the whole chip rather than slicing it.
const mapOffset = (o: number, edits: readonly Edit[], bias: "start" | "end"): number => {
  let shift = 0;
  for (const e of edits) {
    if (o <= e.from) break;
    if (o >= e.to) { shift += e.text.length - (e.to - e.from); continue; }
    return bias === "start" ? e.from + shift : e.from + shift + e.text.length;
  }
  return o + shift;
};

const applyEdits = (para: InlinePara, edits: readonly Edit[]): InlinePara => {
  if (edits.length === 0) return para;
  let text = "";
  let cursor = 0;
  const objects: MentionRef[] = [];
  for (const e of edits) {
    text += para.text.slice(cursor, e.from);
    if (e.seat !== undefined) objects.push({ offset: text.length, seat: e.seat });
    text += e.text;
    cursor = e.to;
  }
  text += para.text.slice(cursor);
  const spans: ReplyMarkSpan[] = [];
  for (const sp of para.spans) {
    const from = mapOffset(sp.from, edits, "start");
    const to = mapOffset(sp.to, edits, "end");
    if (to > from) spans.push({ type: sp.type, from, to, value: sp.value });
  }
  return objects.length > 0 ? { text, spans, objects } : { text, spans };
};

// Find every mention token and every stray sentinel in one left-to-right pass. Seats are matched
// by LONGEST literal prefix against the known set — never by a token regex, because a seat is
// whatever row 14 derived (`cc/confident-pasteur-d734d6`, `advisor/claude`), and any grammar we
// invented here would be a second, weaker definition of a seat.
const editsFor = (text: string, byLength: readonly string[]): Edit[] => {
  const edits: Edit[] = [];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (ch === MENTION_SENTINEL) { edits.push({ from: i, to: i + 1, text: "" }); continue; }
    if (ch !== "@" || !isBoundary(text[i - 1])) continue;
    const seat = byLength.find((s) => text.startsWith(s, i + 1));
    if (seat === undefined) continue;
    edits.push({ from: i, to: i + 1 + seat.length, text: MENTION_SENTINEL, seat });
    i += seat.length; // the loop's own i++ steps past the last matched char
  }
  return edits;
};

// Turn `@seat` tokens into mention objects, and strip any sentinel the author typed. Runs AFTER
// the markdown pass, so `spans` already exist over the pre-mention text and are remapped here.
// `seats` is a parameter and never fetched: the package cannot see the butler's roster, and the
// caller (browser or CLI) is the one that knows which seats are addressable.
export const parseMentions = (paras: readonly InlinePara[], seats: readonly string[]): InlinePara[] => {
  const byLength = [...new Set(seats)].filter((s) => s.length > 0).sort((a, b) => b.length - a.length);
  return paras.map((p) => applyEdits(p, editsFor(p.text, byLength)));
};
```

- [ ] **Step 5: Export it**

Modify `packages/marginalia/src/index.ts` — add:

```ts
export * from "./mentions.js";
```

- [ ] **Step 6: Run the tests to verify they pass**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 13 tests.

- [ ] **Step 7: Prove the decisive pin red (both arms of the arithmetic)**

Temporarily break `mapOffset` by replacing `shift += e.text.length - (e.to - e.from);` with `shift += 0;`.
Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — ARM 1 and ARM 2 fail. Restore the line.

Then temporarily break the clamp: replace the `return bias === "start" ? … : …;` line with `return o + shift;`.
Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — ARM 3 and ARM 3b fail. Restore the line, re-run, expect PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/marginalia/src/mentions.ts packages/marginalia/src/mentions.test.ts packages/marginalia/src/index.ts packages/marginalia/src/comments.ts
git commit -m "feat(marginalia): the mention token parser — sentinel, longest-match seats, three-arm mark remap"
```

---

### Task 3: `buildReplyRich` emits mention objects

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`buildReplyRich`)
- Modify: `packages/marginalia/src/mentions.test.ts` (append)

**Interfaces:**
- Consumes: `InlinePara.objects` (Task 2), `MENTION_OBJECT`, `MENTION_SENTINEL`.
- Produces: a reply transaction whose slot content carries `inlineObject(id, "mention", {seat})` runs; text runs split around them.

- [ ] **Step 1: Write the failing test**

Append to `packages/marginalia/src/mentions.test.ts`:

```ts
import { doc, marker, text, createAllocator, apply, parsePositionId } from "@zettel/model";
import type { Doc, Run } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { buildComment, buildReplyRich } from "./index.js";
import { beforeAll } from "vitest";

beforeAll(() => registerCommentIsland());

// A seeded doc with one comment thread, mirroring marginalia.test.ts's own `seed`.
const seed = () => {
  const alloc = createAllocator("julian", 0);
  const ids = alloc.alloc(12); // 1 marker + 11 chars ("hello world")
  const base = doc(marker(ids[0]!, "paragraph"), text(ids[1]!, "hello world"));
  const { txn, handle } = buildComment(base, "julian", alloc, 1, 6);
  return { doc: apply(base, txn), alloc, handle };
};

// Every run inside the thread's body slot, in order. `handle` is the thread island's serialized
// PositionId, so parse it and match the island by id — never "the first comment-thread island",
// which would quietly read the wrong thread the day a test seeds two.
const bodyRuns = (d: Doc, handle: string): Run[] => {
  const id = parsePositionId(handle);
  for (const r of d.store.runs())
    if (r.kind === "island" && r.id.agent === id.agent && r.id.counter === id.counter)
      return [...(r.slots["body"]?.store.runs() ?? [])];
  return [];
};

test("buildReplyRich emits an inline-object run for each mention, text split around it", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian ok", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const runs = bodyRuns(after, handle).filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind)).toEqual(["marker", "text", "inline-object", "text"]);
  expect((runs[1] as { text: string }).text).toBe("hey ");
  expect(runs[2]).toMatchObject({ kind: "inline-object", objectType: "mention", props: { seat: "julian" } });
  expect((runs[3] as { text: string }).text).toBe(" ok");
});

test("a mention at the very start emits no leading text run", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@julian hi", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const runs = bodyRuns(after, handle).filter((r) => !r.deleted);
  expect(runs.map((r) => r.kind)).toEqual(["marker", "inline-object", "text"]);
});

test("buildReplyRich refuses an object offset that is not the sentinel", () => {
  const { doc: d, alloc, handle } = seed();
  expect(() => buildReplyRich(d, "julian", alloc, handle, [{ text: "plain text", spans: [], objects: [{ offset: 2, seat: "julian" }] }]))
    .toThrow(/sentinel/);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — the first test reports `["marker", "text"]` (the object never becomes a run), and the third reports that no error was thrown.

- [ ] **Step 3: Implement**

In `packages/marginalia/src/comments.ts`, add `inlineObject` to the `@zettel/model` import list, add `import { MENTION_OBJECT, MENTION_SENTINEL } from "./mentions.js";`, and replace the `source.forEach(…)` body inside `buildReplyRich` with:

```ts
  source.forEach((para, i) => {
    content.push(marker(alloc.alloc(1)[0]!, i === 0 ? REPLY_FIRST : REPLY_CONT));
    off += 1;
    for (const sp of para.spans) markSpecs.push({ from: off + sp.from, to: off + sp.to, type: sp.type, value: sp.value });
    // Each mention object replaces exactly ONE sentinel character, so the positions this
    // paragraph consumes still equal `para.text.length` — which is why the mark offsets
    // computed above (text-space) need no adjustment here (position-space).
    let cursor = 0;
    for (const o of [...(para.objects ?? [])].sort((a, b) => a.offset - b.offset)) {
      if (para.text[o.offset] !== MENTION_SENTINEL)
        throw new Error("buildReplyRich: object offset does not point at the sentinel");
      const lead = para.text.slice(cursor, o.offset);
      if (lead.length > 0) { content.push(text(alloc.alloc(lead.length)[0]!, lead)); off += lead.length; }
      content.push(inlineObject(alloc.alloc(1)[0]!, MENTION_OBJECT, { seat: o.seat }));
      off += 1;
      cursor = o.offset + 1;
    }
    const tail = para.text.slice(cursor);
    if (tail.length > 0) { content.push(text(alloc.alloc(tail.length)[0]!, tail)); off += tail.length; }
  });
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 16 tests.

- [ ] **Step 5: Verify nothing else in the package regressed**

Run: `npx vitest run packages/marginalia`
Expected: PASS — all existing marginalia suites green.

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/mentions.test.ts
git commit -m "feat(marginalia): buildReplyRich mints mention objects, splitting text around each sentinel"
```

---

### Task 4: `readReplies` surfaces mentions

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`ReplyBlock`, `readReplies`)
- Modify: `packages/marginalia/src/mentions.test.ts` (append)

**Interfaces:**
- Consumes: the object runs from Task 3.
- Produces: `ReplyBlock.objects?: readonly MentionRef[]`, `block.text` carrying the sentinel, `Reply.text` carrying `@seat`.

- [ ] **Step 1: Write the failing test**

Append to `packages/marginalia/src/mentions.test.ts`:

```ts
import { readThreads } from "./index.js";

const replyOf = (d: Doc, handle: string) => readThreads(d).find((t) => t.handle === handle)!.replies[0]!;

test("round trip: the block carries a sentinel and an object; the joined text reads @seat", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian ok", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = replyOf(after, handle);
  expect(reply.blocks[0]!.text).toBe(`hey ${MENTION_SENTINEL} ok`);
  expect(reply.blocks[0]!.objects).toEqual([{ offset: 4, seat: "julian" }]);
  expect(reply.text).toBe("hey @julian ok");
});

test("a mark AFTER a mention still covers its own words when read back", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian bold here", spans: [{ type: "bold", from: 12, to: 16 }] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const block = replyOf(after, handle).blocks[0]!;
  const bold = block.marks.find((m) => m.type === "bold")!;
  expect(block.text.slice(bold.from, bold.to)).toBe("bold");
});

test("a reply with no mention has no `objects` key at all (existing readers unchanged)", () => {
  const { doc: d, alloc, handle } = seed();
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, [{ text: "plain", spans: [] }]));
  expect(replyOf(after, handle).blocks[0]!.objects).toBeUndefined();
});

test("a mention in a continuation paragraph lands in that paragraph's block", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "first", spans: [] }, { text: "then @julian", spans: [] }], ["julian"]);
  const after = apply(d, buildReplyRich(d, "julian", alloc, handle, paras));
  const reply = replyOf(after, handle);
  expect(reply.blocks.length).toBe(2);
  expect(reply.blocks[0]!.objects).toBeUndefined();
  expect(reply.blocks[1]!.objects).toEqual([{ offset: 5, seat: "julian" }]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — the first test reports `block.text` as `"hey  ok"` (the object contributed nothing) and `objects` undefined.

- [ ] **Step 3: Implement — the `ReplyBlock` type**

In `packages/marginalia/src/comments.ts`, replace the `ReplyBlock` interface with:

```ts
// `objects` is present only when the block holds at least one inline object, so a reply without
// mentions reads exactly as it did before this field existed. Each entry's `offset` indexes the
// U+FFFC sentinel that stands in for the object in `text` (see mentions.ts).
export interface ReplyBlock {
  readonly text: string;
  readonly marks: readonly ReplyMarkSpan[];
  readonly objects?: readonly { readonly offset: number; readonly seat: string }[];
}
```

- [ ] **Step 4: Implement — the reader**

In `readReplies`, change the block accumulator type to carry objects. Replace:

```ts
    blocks: { text: string; start: number; end: number }[];
```

with:

```ts
    blocks: { text: string; start: number; end: number; objects: { offset: number; seat: string }[] }[];
```

Replace both `current.blocks.push({ text: "", start, end: start });` occurrences with:

```ts
        current.blocks.push({ text: "", start, end: start, objects: [] });
```

Replace the `blocks:` line inside `flush()` with:

```ts
      blocks: current.blocks.map((b) => (b.objects.length > 0
        ? { text: b.text, marks: blockMarks(body, b.start, b.end), objects: b.objects }
        : { text: b.text, marks: blockMarks(body, b.start, b.end) })),
```

And add this branch to the run loop, immediately after the `if (r.kind === "text") { … }` block:

```ts
    // An inline object occupies ONE position and contributes ONE sentinel character, which is
    // what keeps this block's text offsets aligned with its position offsets (and therefore
    // `blockMarks` correct). An object type this reader does not know still gets its sentinel —
    // open vocabulary, same posture reply-render takes with an unknown mark type — because
    // dropping it would silently shift every mark after it.
    if (r.kind === "inline-object") {
      const seat = typeof r.props["seat"] === "string" ? (r.props["seat"] as string) : "";
      if (current) {
        if (r.objectType === MENTION_OBJECT && seat !== "") current.text += `@${seat}`;
        const block = current.blocks[current.blocks.length - 1];
        if (block && live) {
          if (r.objectType === MENTION_OBJECT && seat !== "") block.objects.push({ offset: block.text.length, seat });
          block.text += MENTION_SENTINEL;
          block.end += 1;
        }
      }
      if (live) offset += 1;
      continue;
    }
```

- [ ] **Step 5: Run to verify it passes**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 20 tests.

- [ ] **Step 6: Prove the alignment pin red**

Temporarily remove `block.end += 1;` from the new branch.
Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — "a mark AFTER a mention still covers its own words" reports a truncated slice. Restore the line and re-run; expect PASS.

- [ ] **Step 7: Run the whole package**

Run: `npx vitest run packages/marginalia`
Expected: PASS.

- [ ] **Step 8: Commit**

```bash
git add packages/marginalia/src/comments.ts packages/marginalia/src/mentions.test.ts
git commit -m "feat(marginalia): readReplies surfaces mention objects, sentinel keeps mark offsets aligned"
```

---

### Task 5: `mentionedSeats` — the wake contract row 4 imports

**Files:**
- Modify: `packages/marginalia/src/mentions.ts`
- Modify: `packages/marginalia/src/mentions.test.ts` (append)

**Interfaces:**
- Produces: `mentionedSeats(txn: unknown): readonly string[]` — unique, first-appearance order, `[]` on anything unrecognizable.

- [ ] **Step 1: Write the failing test**

Append to `packages/marginalia/src/mentions.test.ts`:

```ts
import { mentionedSeats } from "./mentions.js";
import { invert, createAllocator as allocFor } from "@zettel/model";

test("mentionedSeats returns the seats a reply summons", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian", spans: [] }], ["julian"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["julian"]);
});

// PIN: the doorbell's idempotence is a property of this contract, not an accident of the walk.
test("mentionedSeats is UNIQUE — three mentions of one seat wake it once", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@julian @julian and @julian", spans: [] }], ["julian"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["julian"]);
});

test("two distinct seats come back in first-appearance order", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "@cc/foo then @julian", spans: [] }], ["julian", "cc/foo"]);
  expect(mentionedSeats(buildReplyRich(d, "julian", alloc, handle, paras))).toEqual(["cc/foo", "julian"]);
});

// PIN: a summons that re-fires whenever someone undoes near it is the doorbell's worst failure
// mode. An inverse splice carries deleteIds and NO insert content; a redo/revive carries
// reviveIds and no content either (creation is not a liveness assertion) — so neither can wake.
test("INVERSE transactions never wake — undo yields [], and so does redo/revive", () => {
  const { doc: d, alloc, handle } = seed();
  const paras = parseMentions([{ text: "hey @julian", spans: [] }], ["julian"]);
  const forward = buildReplyRich(d, "julian", alloc, handle, paras);
  const applied = apply(d, forward);
  const undo = invert(forward, d, allocFor("julian", 900));
  expect(undo.barrier).toBeFalsy();
  expect(mentionedSeats(undo.txn)).toEqual([]);
  const redo = invert(undo.txn!, applied, allocFor("julian", 950));
  expect(mentionedSeats(redo.txn)).toEqual([]);
});

test("mentionedSeats quarantines garbage instead of throwing", () => {
  for (const junk of [undefined, null, {}, { ops: "nope" }, { ops: [null] }, { ops: [{ op: "splice" }] },
                      { ops: [{ op: "splice", insert: { content: [{ kind: "inline-object", objectType: "mention", props: {} }] } }] },
                      { ops: [{ op: "splice", insert: { content: [{ kind: "inline-object", objectType: "mention", props: { seat: 7 } }] } }] }])
    expect(mentionedSeats(junk)).toEqual([]);
});

// THE SHAPE HERE IS DELIBERATE — do not "fix" it toward the wire format. The doorbell reads txn
// FILES but parses them through txn-io (`txnOf(txnFromJson(json))`) BEFORE calling this, so what
// mentionedSeats actually receives is an in-memory Transaction whose island slots are real Docs —
// hence `slots.body.store.runs()` as a FUNCTION. A future session that sees plain `runs` arrays
// in the JSON on disk and rewrites the walker toward that shape would break the real path.
// The other half of this contract is Task 8's "mentionedSeats survives serialize → parse of the
// txn file", which drives the actual wire round trip; read the two together.
test("mentionedSeats finds a mention nested in an island slot's content", () => {
  const nested = { ops: [{ op: "splice", insert: { content: [
    { kind: "island", islandType: "comment-thread", slots: { body: { store: { runs: () => [
      { kind: "inline-object", objectType: "mention", props: { seat: "advisor/claude" } },
    ] } } } },
  ] } }] };
  expect(mentionedSeats(nested)).toEqual(["advisor/claude"]);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — `mentionedSeats is not exported by ./mentions.js`.

- [ ] **Step 3: Implement**

Append to `packages/marginalia/src/mentions.ts`:

```ts
// The wake contract, imported by `zettel watch` (board row 4) rather than reimplemented there.
//
// Three properties, all gated: (1) UNIQUE — one reply naming a seat three times wakes it once,
// so the doorbell's idempotence lives here and not in the caller's accident; (2) INVERSE
// TRANSACTIONS NEVER WAKE — an inverse splice carries `deleteIds` and no insert content, and a
// redo/revive carries `reviveIds` and no content either (model/transaction.ts's invertSplice;
// creation asserts no liveness), so undoing near a summons can never re-ring it; (3) QUARANTINE,
// NOT THROW — the doorbell reads files that may be malformed or hostile, and a bad file must not
// take down the process whose whole job is to keep listening.
//
// Deliberately structural and deliberately NOT a `meta` hint: txn metadata is claimed and never
// verified, and the record is append-only, so a hint disagreeing with its own ops would be a
// permanent lie.
const seatOf = (run: unknown): string | undefined => {
  const r = run as { kind?: unknown; objectType?: unknown; props?: { seat?: unknown } } | null;
  if (!r || r.kind !== "inline-object" || r.objectType !== MENTION_OBJECT) return undefined;
  const seat = r.props?.seat;
  return typeof seat === "string" && seat.length > 0 ? seat : undefined;
};

// Island slots hold their own docs; a mention could arrive inside one if a future builder
// creates a thread and its first reply in a single op. Tolerant of both a live Doc (store.runs()
// is a function) and any other shape (skipped).
const slotRuns = (run: unknown): unknown[] => {
  const slots = (run as { kind?: unknown; slots?: Record<string, { store?: { runs?: unknown } }> } | null);
  if (!slots || slots.kind !== "island" || !slots.slots) return [];
  const out: unknown[] = [];
  for (const slot of Object.values(slots.slots)) {
    const runs = slot?.store?.runs;
    if (typeof runs === "function") { try { out.push(...(runs.call(slot.store) as unknown[])); } catch { /* unreadable slot: skip */ } }
  }
  return out;
};

export const mentionedSeats = (txn: unknown): readonly string[] => {
  const out: string[] = [];
  const seen = new Set<string>();
  const ops = (txn as { ops?: unknown } | null)?.ops;
  if (!Array.isArray(ops)) return out;
  const visit = (run: unknown): void => {
    const seat = seatOf(run);
    if (seat !== undefined && !seen.has(seat)) { seen.add(seat); out.push(seat); }
    for (const nested of slotRuns(run)) visit(nested);
  };
  for (const op of ops) {
    const content = (op as { insert?: { content?: unknown } } | null)?.insert?.content;
    if (Array.isArray(content)) for (const run of content) visit(run);
  }
  return out;
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 26 tests.

- [ ] **Step 5: Prove the uniqueness pin red**

Temporarily replace the `if (seat !== undefined && !seen.has(seat))` guard with `if (seat !== undefined)`.
Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — the uniqueness test reports `["julian","julian","julian"]`. Restore and re-run; expect PASS.

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/mentions.ts packages/marginalia/src/mentions.test.ts
git commit -m "feat(marginalia): mentionedSeats — unique, inverse-proof, quarantining (the row 4 wake contract)"
```

---

### Task 6: `seatsInDoc` — who is mentionable from the record

**Files:**
- Modify: `packages/marginalia/src/mentions.ts`
- Modify: `packages/marginalia/src/mentions.test.ts` (append)

**Interfaces:**
- Produces: `seatsInDoc(doc: Doc): readonly string[]` — sorted, unique, includes seats that have only ever replied (i.e. recurses into island slots).

- [ ] **Step 1: Write the failing test**

Append to `packages/marginalia/src/mentions.test.ts`:

```ts
import { seatsInDoc } from "./mentions.js";

test("seatsInDoc lists every seat that has written, including reply-only seats", () => {
  const { doc: d, alloc, handle } = seed();               // julian wrote the base + the comment
  const sam = createAllocator("sam", 0);
  const after = apply(d, buildReplyRich(d, "sam", sam, handle, [{ text: "only ever replied", spans: [] }]));
  const seats = seatsInDoc(after);
  expect(seats).toContain("julian");
  expect(seats).toContain("sam");                          // reply lives inside the thread's body SLOT
  expect(seats).toEqual([...seats].sort());                // stable order for a menu
  expect(new Set(seats).size).toBe(seats.length);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — `seatsInDoc is not exported by ./mentions.js`.

- [ ] **Step 3: Implement**

Append to `packages/marginalia/src/mentions.ts` (and add `import type { Doc, Run } from "@zettel/model";` at the top of the file):

```ts
// Every seat that has written into this doc — the record half of the mentionable set (the other
// half, who is connected right now, is the butler's ephemeral roster and reaches the composer as
// a parameter). Recurses into island slots because a seat that has only ever REPLIED wrote
// nothing at the top level, and being unmentionable until you edit prose would be a silly gap.
export const seatsInDoc = (doc: Doc): readonly string[] => {
  const seats = new Set<string>();
  const walk = (d: Doc): void => {
    for (const run of d.store.runs() as Iterable<Run>) {
      seats.add(run.kind === "text" ? run.startId.agent : run.id.agent);
      if (run.kind === "island") for (const slot of Object.values(run.slots)) walk(slot);
    }
    for (const op of d.markOps) seats.add(op.id.agent);
  };
  walk(doc);
  return [...seats].sort();
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 27 tests.

- [ ] **Step 5: Commit**

```bash
git add packages/marginalia/src/mentions.ts packages/marginalia/src/mentions.test.ts
git commit -m "feat(marginalia): seatsInDoc — the record half of the mentionable set"
```

---

### Task 7: Chips in the rendered reply

**Files:**
- Modify: `packages/marginalia/src/reply-render.ts`
- Modify: `packages/marginalia/src/mentions.test.ts` (append)

**Interfaces:**
- Consumes: `ReplyBlock.objects` (Task 4), `agentColor` (Task 1).
- Produces: `blockToHtml(block: ReplyBlock, opts?: { selfSeat?: string }): string`. Existing single-argument call-sites keep working.

- [ ] **Step 1: Write the failing test**

Append to `packages/marginalia/src/mentions.test.ts`:

```ts
import { blockToHtml, agentColor } from "./index.js";

const withMention: ReturnType<typeof parseMentions>[number] = parseMentions([{ text: "hi @julian!", spans: [] }], ["julian"])[0]!;
const block = () => ({ text: withMention.text, marks: [], objects: withMention.objects! });

test("a mention renders as a coloured chip carrying its seat", () => {
  const html = blockToHtml(block());
  expect(html).toContain(`data-seat="julian"`);
  expect(html).toContain(`color: ${agentColor("julian")}`);
  expect(html).toContain(">@julian<");
  expect(html).toContain("hi ");
  expect(html).toContain("!");
  expect(html).not.toContain(MENTION_SENTINEL);
});

test("data-self appears only for the reading seat, and never without opts", () => {
  expect(blockToHtml(block(), { selfSeat: "julian" })).toContain(`data-self="true"`);
  expect(blockToHtml(block(), { selfSeat: "sam" })).not.toContain("data-self");
  expect(blockToHtml(block())).not.toContain("data-self");
});

test("a seat with HTML in it is escaped in both the attribute and the text", () => {
  const html = blockToHtml({ text: MENTION_SENTINEL, marks: [], objects: [{ offset: 0, seat: `x"<b>` }] });
  expect(html).toContain("&quot;");
  expect(html).toContain("&lt;b&gt;");
  expect(html).not.toContain("<b>");
});

test("a mark covering a mention wraps the chip rather than interleaving with it", () => {
  const p = parseMentions([{ text: "a @julian b", spans: [{ type: "bold", from: 0, to: 11 }] }], ["julian"])[0]!;
  const html = blockToHtml({ text: p.text, marks: p.spans, objects: p.objects! });
  expect(html).toMatch(/<strong>.*<span class="mention".*<\/span>.*<\/strong>/s);
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: FAIL — the first test finds no `data-seat` (the sentinel renders as a bare character).

- [ ] **Step 3: Implement**

In `packages/marginalia/src/reply-render.ts`, add the imports and the chip helper, then teach `blockToHtml` about objects. Add near the top:

```ts
import { agentColor } from "./agent-color.js";
import { MENTION_SENTINEL } from "./mentions.js";

export interface BlockRenderOpts {
  // The seat whose tab is doing the reading, if any. A package cannot reach up for it, so it
  // arrives as a parameter; absent (a CLI render, a gate, a static export) means no chip is
  // marked as self, which is the correct rendering for a surface with no reading seat.
  readonly selfSeat?: string;
}

// A mention chip: the seat's own colour (colour IS the agent), `data-seat` for anything that
// wants to act on it, and `data-self` only when it names the reading seat — the quiet
// self-emphasis the roster's self square established, never a fill.
const chipHtml = (seat: string, self: boolean): string =>
  `<span class="mention"${self ? ` data-self="true"` : ""} data-seat="${escapeHtml(seat)}" style="color: ${agentColor(seat)}">@${escapeHtml(seat)}</span>`;
```

Then replace the body of `blockToHtml` with:

```ts
export const blockToHtml = (block: ReplyBlock, opts?: BlockRenderOpts): string => {
  const { text, marks } = block;
  const objects = block.objects ?? [];
  if (marks.length === 0 && objects.length === 0) return escapeHtml(text);
  const seatAt = new Map(objects.map((o) => [o.offset, o.seat]));
  const bounds = new Set<number>([0, text.length]);
  for (const m of marks) { bounds.add(Math.max(0, m.from)); bounds.add(Math.min(text.length, m.to)); }
  // Every object is its own segment, so a chip is never merged into a neighbouring text run.
  for (const o of objects) { bounds.add(o.offset); bounds.add(o.offset + 1); }
  const points = [...bounds].sort((a, b) => a - b);
  let out = "";
  for (let i = 0; i < points.length - 1; i++) {
    const lo = points[i]!, hi = points[i + 1]!;
    if (hi <= lo) continue;
    const active = marks.filter((m) => m.from <= lo && m.to >= hi);
    const seat = seatAt.get(lo);
    // A segment that IS an object renders as its chip; the sentinel character itself never
    // reaches the page. An unknown object (a sentinel with no entry) renders as nothing, which
    // keeps an open vocabulary readable rather than showing a replacement glyph.
    if (seat !== undefined && hi === lo + 1) { out += wrap(chipHtml(seat, seat === opts?.selfSeat), active); continue; }
    out += wrap(escapeHtml(text.slice(lo, hi)).split(MENTION_SENTINEL).join(""), active);
  }
  return out;
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `npx vitest run packages/marginalia/src/mentions.test.ts`
Expected: PASS, 31 tests.

- [ ] **Step 5: Verify no existing renderer test regressed**

Run: `npx vitest run packages/marginalia`
Expected: PASS.

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/collab-proto/test/reply-render.test.ts`
Expected: PASS — the existing single-argument `blockToHtml(block)` calls still work.

- [ ] **Step 6: Commit**

```bash
git add packages/marginalia/src/reply-render.ts packages/marginalia/src/mentions.test.ts
git commit -m "feat(marginalia): mention chips in blockToHtml, self-marking via an opts parameter"
```

---

### Task 8: Minting from both surfaces — `Client.reply` and the CLI

**Files:**
- Modify: `tools/collab-proto/src/client-core.ts`
- Modify: `tools/zettel-cli/src/index.ts`
- Create: `tools/collab-proto/test/mentions.test.ts`
- Modify: `tools/collab-proto/package.json` (add the new test file to `test:model`)

**Interfaces:**
- Consumes: `parseMentions`, `seatsInDoc`, `mentionedSeats` from `@zettel/marginalia`.
- Produces: `Client.reply(handle: string, markdown: string, time?: number, seats?: readonly string[]): TxnFile`. Existing three-argument calls keep working and mint nothing (empty seat set → every `@token` stays text).

- [ ] **Step 1: Write the failing test**

Create `tools/collab-proto/test/mentions.test.ts`:

```ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../src/client-core.ts";
import { readThreads, mentionedSeats, seatsInDoc, MENTION_SENTINEL } from "@zettel/marginalia";
import { importMarkdown } from "../../md-import/src/import.ts";
import { txnFromJson, txnOf } from "../src/txn-io.ts";

registerCommentIsland();

const seed = () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const c = new Client("julian", base, []);
  const { handle } = c.comment(1, 6, 1000);
  return { c, handle };
};

test("Client.reply mints a mention when the seat is in the passed set", () => {
  const { c, handle } = seed();
  c.reply(handle, "hey @sam take a look", 1001, ["sam"]);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.text, "hey @sam take a look");
  assert.deepEqual(reply.blocks[0]!.objects, [{ offset: 4, seat: "sam" }]);
  assert.ok(reply.blocks[0]!.text.includes(MENTION_SENTINEL));
});

test("without a seat set, an @token stays plain text (back-compatible call)", () => {
  const { c, handle } = seed();
  c.reply(handle, "hey @sam", 1001);
  const reply = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!;
  assert.equal(reply.blocks[0]!.objects, undefined);
  assert.equal(reply.blocks[0]!.text, "hey @sam");
});

test("markdown and mentions compose: bold after a mention keeps its words", () => {
  const { c, handle } = seed();
  c.reply(handle, "hey @sam **look** here", 1001, ["sam"]);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  const bold = block.marks.find((m) => m.type === "bold")!;
  assert.equal(block.text.slice(bold.from, bold.to), "look");
});

test("a typed sentinel never reaches the record", () => {
  const { c, handle } = seed();
  c.reply(handle, `a${MENTION_SENTINEL}b`, 1001, ["sam"]);
  const block = readThreads(c.doc).find((t) => t.handle === handle)!.replies[0]!.blocks[0]!;
  assert.equal(block.text, "ab");
});

// The doorbell reads txn FILES, not in-memory transactions: the wake must survive the wire.
test("mentionedSeats survives serialize → parse of the txn file", () => {
  const { c, handle } = seed();
  const file = c.reply(handle, "hey @sam", 1001, ["sam"]);
  assert.deepEqual(mentionedSeats(txnOf(txnFromJson(file.json))), ["sam"]);
});

// A second seat replies over the same base, carrying the first client's txn files — the shape a
// real second session has. Its only mark on the record is inside a thread's body SLOT, which is
// exactly the case seatsInDoc has to recurse for.
test("seatsInDoc sees a seat that has only replied", () => {
  const base = importMarkdown("Hello world paragraph here.\n", "import/md");
  const julian = new Client("julian", base, []);
  const { handle } = julian.comment(1, 6, 1000);
  const sam = new Client("sam", base, julian.files());
  sam.reply(handle, "sam only ever replied", 1002);
  const seats = seatsInDoc(sam.doc);
  assert.ok(seats.includes("sam"), "a reply-only seat is mentionable");
  assert.ok(seats.includes("julian"));
});
```

- [ ] **Step 2: Register the test file and run it to verify it fails**

Modify `tools/collab-proto/package.json` — append ` test/mentions.test.ts` to the end of the `test:model` script's file list.

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/collab-proto/test/mentions.test.ts`
Expected: FAIL — the first test reports `objects` as `undefined` (no seats parameter exists yet, so `@sam` stayed text).

- [ ] **Step 3: Implement — `Client.reply`**

In `tools/collab-proto/src/client-core.ts`, add `parseMentions` to the `@zettel/marginalia` import list, and replace `reply`:

```ts
  // `seats` is the mentionable set — the caller's knowledge, never fetched here. The browser
  // passes the butler's roster unioned with `seatsInDoc`; the CLI passes `seatsInDoc` alone
  // (it holds no connection and cannot see who is present). An empty set means every `@token`
  // stays plain text, which is exactly what an older three-argument call should do.
  reply(handle: string, markdown: string, time?: number, seats: readonly string[] = []): TxnFile {
    const paras = parseMentions(parseMarkdownToParas(markdown), seats);
    return this.commit((doc, alloc) => ({ txn: buildReplyRich(doc, this.agent, alloc, handle, paras), extra: null }), time).file;
  }
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/collab-proto/test/mentions.test.ts`
Expected: PASS.

- [ ] **Step 5: Wire the CLI**

In `tools/zettel-cli/src/index.ts`, add `seatsInDoc` to the `@zettel/marginalia` import, and pass it at both reply call-sites:

```ts
  if (textArg) writeTxn(dir, c.reply(thread, textArg, Date.now(), seatsInDoc(c.doc)));
```

(in `cmdComment`), and:

```ts
const cmdReply = (dir: string, thread: string, textArg: string): void => {
  const c = clientFor(dir, requireAgent());
  writeTxn(dir, c.reply(thread, textArg, Date.now(), seatsInDoc(c.doc)));
  console.log(`replied to ${thread}`);
};
```

Also extend the usage line so the door is visible:

```ts
  zettel reply   <dir> <thread-handle> <markdown>   (bold/italic/links/\`code\`; blank line = new paragraph; @seat mentions a seat that has written here)
```

- [ ] **Step 6: Run the CLI and collab-proto suites**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/zettel-cli/test/'*.test.ts`
Expected: PASS.

Run: `npm --prefix /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/collab-proto test`
Expected: PASS — every listed suite including the new one.

- [ ] **Step 7: Commit**

```bash
git add tools/collab-proto/src/client-core.ts tools/collab-proto/test/mentions.test.ts tools/collab-proto/package.json tools/zettel-cli/src/index.ts
git commit -m "feat(collab-proto,zettel-cli): Client.reply mints mentions from a caller-supplied seat set"
```

---

### Task 9: The composer's `@` menu

**Files:**
- Create: `tools/homepage/web/mention-menu.ts`
- Create: `tools/homepage/web/mention-menu.test.ts`
- Modify: `tools/homepage/web/panel.ts`
- Modify: `tools/homepage/web/main.ts`
- Modify: `tools/homepage/web/index.html`

**Interfaces:**
- Consumes: `seatsInDoc` (Task 6), `blockToHtml(block, opts)` (Task 7), `Client.reply(…, seats)` (Task 8).
- Produces:
  - `attachMentionMenu(field: HTMLTextAreaElement, host: HTMLElement, seats: () => readonly string[]): MentionMenu`
  - `interface MentionMenu { handleKey(e: KeyboardEvent): boolean; destroy(): void }` — `handleKey` returns `true` when the menu consumed the key, which is how Enter-picks never also send the reply.
  - `PanelOpts.seats?: () => readonly string[]`

- [ ] **Step 1: Write the failing test**

Create `tools/homepage/web/mention-menu.test.ts`:

```ts
import { test, before } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { attachMentionMenu, type MentionMenu } from "./mention-menu.ts";

before(() => {
  const dom = new JSDOM("<!doctype html><body></body>");
  (globalThis as unknown as { document: Document }).document = dom.window.document;
  (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent = dom.window.KeyboardEvent;
});

const SEATS = ["julian", "cc/foo", "advisor/claude"];

// Type `value` into a fresh field with the caret at the end, and open the menu the way the
// composer does — on `input`.
const typed = (value: string): { field: HTMLTextAreaElement; host: HTMLElement; menu: MentionMenu } => {
  const host = document.createElement("div");
  const field = document.createElement("textarea");
  host.appendChild(field);
  document.body.appendChild(host);
  const menu = attachMentionMenu(field, host, () => SEATS);
  field.value = value;
  field.selectionStart = value.length;
  field.selectionEnd = value.length;
  field.dispatchEvent(new (globalThis as unknown as { Event: typeof Event }).Event("input"));
  return { field, host, menu };
};

const items = (host: HTMLElement): string[] =>
  [...host.querySelectorAll(".mention-menu button")].map((b) => (b as HTMLElement).textContent ?? "");

test("typing @ opens the menu with every seat", () => {
  const { host } = typed("hey @");
  assert.deepEqual(items(host), SEATS);
});

test("the menu filters by what follows the @", () => {
  const { host } = typed("hey @cc/");
  assert.deepEqual(items(host), ["cc/foo"]);
});

test("no @ means no menu", () => {
  const { host } = typed("hey there");
  assert.equal(host.querySelector(".mention-menu"), null);
});

test("an @ inside a word does not open the menu", () => {
  const { host } = typed("julian@");
  assert.equal(host.querySelector(".mention-menu"), null);
});

test("Enter picks the active seat, replaces the token, and CONSUMES the key", () => {
  const { field, menu } = typed("hey @jul");
  const e = new KeyboardEvent("keydown", { key: "Enter" });
  assert.equal(menu.handleKey(e), true, "the composer must not also send this Enter");
  assert.equal(field.value, "hey @julian ");
  assert.equal(field.selectionStart, field.value.length);
});

test("ArrowDown moves the active item before Enter picks it", () => {
  const { field, menu } = typed("hey @");
  menu.handleKey(new KeyboardEvent("keydown", { key: "ArrowDown" }));
  menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" }));
  assert.equal(field.value, "hey @cc/foo ");
});

test("Escape closes the menu and consumes the key; a later Enter is the composer's", () => {
  const { host, menu } = typed("hey @");
  assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key: "Escape" })), true);
  assert.equal(host.querySelector(".mention-menu"), null);
  assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key: "Enter" })), false);
});

test("with the menu closed, handleKey never consumes anything", () => {
  const { menu } = typed("plain text");
  for (const key of ["Enter", "ArrowDown", "Escape"])
    assert.equal(menu.handleKey(new KeyboardEvent("keydown", { key })), false);
});

test("clicking an item picks it too", () => {
  const { field, host } = typed("hey @adv");
  (host.querySelector(".mention-menu button") as HTMLElement).click();
  assert.equal(field.value, "hey @advisor/claude ");
});
```

- [ ] **Step 2: Run it to verify it fails**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage/web/mention-menu.test.ts`
Expected: FAIL — `Cannot find module './mention-menu.ts'`.

- [ ] **Step 3: Implement the menu**

Create `tools/homepage/web/mention-menu.ts`:

```ts
// The composer's `@` menu. Knows nothing about the record: it is handed a seat supplier and it
// edits a textarea's text. Minting happens later, at submit, in Client.reply — so what this
// inserts is the literal `@seat` string, exactly as if it had been typed.
//
// `handleKey` is deliberately a FUNCTION the composer calls first, not a capture-phase listener:
// the composer's own `onkeydown` (Enter sends) is a property handler registered at construction,
// and listener order on the same element would decide the race. Asking the menu first makes the
// precedence explicit and testable.
export interface MentionMenu {
  handleKey(e: KeyboardEvent): boolean;   // true = consumed; the composer must not act on it
  destroy(): void;
}

// The active `@query` immediately before the caret, or null. The query may contain anything a
// seat may contain (`/`, `-`), so it ends only at whitespace — and the `@` must sit at a word
// boundary, which is what keeps `julian@…` an email address.
const activeQuery = (field: HTMLTextAreaElement): { at: number; query: string } | null => {
  const caret = field.selectionStart ?? 0;
  const head = field.value.slice(0, caret);
  const at = head.lastIndexOf("@");
  if (at < 0) return null;
  const query = head.slice(at + 1);
  if (/\s/.test(query)) return null;
  const prev = at === 0 ? undefined : head[at - 1];
  if (prev !== undefined && /[\p{L}\p{N}]/u.test(prev)) return null;
  return { at, query };
};

export const attachMentionMenu = (
  field: HTMLTextAreaElement,
  host: HTMLElement,
  seats: () => readonly string[],
): MentionMenu => {
  let el: HTMLElement | null = null;
  let matches: readonly string[] = [];
  let active = 0;

  const close = (): void => { el?.remove(); el = null; matches = []; active = 0; };

  const pick = (seat: string): void => {
    const q = activeQuery(field);
    if (!q) { close(); return; }
    const caret = field.selectionStart ?? 0;
    const insert = `@${seat} `;
    field.value = field.value.slice(0, q.at) + insert + field.value.slice(caret);
    const end = q.at + insert.length;
    field.selectionStart = end;
    field.selectionEnd = end;
    close();
    field.focus();
  };

  const paint = (): void => {
    if (!el) {
      el = field.ownerDocument.createElement("div");
      el.className = "mention-menu";
      host.appendChild(el);
    }
    el.textContent = "";
    matches.forEach((seat, i) => {
      const b = field.ownerDocument.createElement("button");
      b.type = "button";
      b.className = i === active ? "active" : "";
      b.textContent = seat;                       // textContent only — no innerHTML path here
      b.onmousedown = (e) => { e.preventDefault(); }; // keep the caret; the click does the work
      b.onclick = () => pick(seat);
      el!.appendChild(b);
    });
  };

  const refresh = (): void => {
    const q = activeQuery(field);
    if (!q) { close(); return; }
    const needle = q.query.toLowerCase();
    matches = seats().filter((s) => s.toLowerCase().startsWith(needle)).slice(0, 8);
    if (matches.length === 0) { close(); return; }
    if (active >= matches.length) active = 0;
    paint();
  };

  field.addEventListener("input", refresh);
  field.addEventListener("blur", close);

  return {
    handleKey: (e: KeyboardEvent): boolean => {
      if (!el || matches.length === 0) return false;
      if (e.key === "Escape") { e.preventDefault(); close(); return true; }
      if (e.key === "ArrowDown") { e.preventDefault(); active = (active + 1) % matches.length; paint(); return true; }
      if (e.key === "ArrowUp") { e.preventDefault(); active = (active - 1 + matches.length) % matches.length; paint(); return true; }
      if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); pick(matches[active]!); return true; }
      return false;
    },
    destroy: (): void => {
      field.removeEventListener("input", refresh);
      field.removeEventListener("blur", close);
      close();
    },
  };
};
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage/web/mention-menu.test.ts`
Expected: PASS, 9 tests.

- [ ] **Step 5: Prove the Enter-precedence pin red**

Temporarily change `if (e.key === "Enter" || e.key === "Tab")` to `if (e.key === "Tab")`.
Run the same command.
Expected: FAIL — "Enter picks the active seat…" reports `handleKey` returned `false`, which is exactly the bug where a pick would also send the reply. Restore and re-run; expect PASS.

- [ ] **Step 6: Wire the composer**

In `tools/homepage/web/panel.ts`:

Add the import: `import { attachMentionMenu } from "./mention-menu.ts";`

Extend `PanelOpts` with:

```ts
  // The mentionable seats (the butler's roster ∪ the record's authors), supplied lazily by
  // main.ts. Absent → no `@` menu, which is the right behaviour for any surface that has no
  // roster to offer.
  readonly seats?: () => readonly string[];
```

Pass the reading seat to the renderer — replace `p.innerHTML = blockToHtml(b);` with:

```ts
      p.innerHTML = blockToHtml(b, { selfSeat: opts.agent });
```

Replace `if (a.affordances.reply) body.appendChild(replyComposer(handlers.onReply));` with:

```ts
  if (a.affordances.reply) body.appendChild(replyComposer(handlers.onReply, opts.seats));
```

And rewrite `replyComposer`'s signature and key handler:

```ts
const replyComposer = (onReply: PanelHandlers["onReply"], seats?: () => readonly string[]): HTMLElement => {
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
    if (menu?.handleKey(e)) return;               // the menu consumed it (pick / move / dismiss)
    if (e.key !== "Enter" || e.shiftKey) return;  // Shift+Enter: let the browser insert a newline
    e.preventDefault();                           // Enter is send — never also a newline
    send();
  };
  const foot = document.createElement("div");
  foot.className = "reply-foot";
  const hint = document.createElement("div");
  hint.className = "reply-hint";
  hint.textContent = "**bold** · `code` · @mention · ⇧↵ newline · blank line = new ¶";
  const sendGlyph = textAction("↵", send);
  sendGlyph.classList.add("reply-send");
  sendGlyph.title = "send (Enter)";
  foot.appendChild(hint);
  foot.appendChild(sendGlyph);
  wrap.appendChild(field);
  wrap.appendChild(foot);
  return wrap;
};
```

- [ ] **Step 7: Wire main.ts**

In `tools/homepage/web/main.ts`:

Add `seatsInDoc` to the `@zettel/marginalia` import list.

Add module state beside the other UI-state declarations (after `const seenReplies = …`):

```ts
// The butler's roster, last frame only — ephemeral presence, never a record byte (§5). Kept
// beside the render so the composer's @ menu can offer seats that are HERE as well as seats that
// have WRITTEN.
let rosterSeats: readonly string[] = [];

// Roster ∪ record authors: you can summon whoever is here or has been here. A seat that is
// neither stays plain text at submit — the boundary the spec states out loud (Part D).
const mentionableSeats = (): readonly string[] =>
  [...new Set([...rosterSeats, ...(client ? seatsInDoc(client.doc) : [])])].sort();
```

In the `presence` listener inside `connect()`, record the seats before rendering:

```ts
  es.addEventListener("presence", (e) => {
    try {
      const seats = JSON.parse((e as MessageEvent).data) as Seat[];
      rosterSeats = seats.map((s) => s.agent);
      renderRoster($("seats"), seats, AGENT);
    } catch (err) {
      surface(err);
    }
  });
```

Pass the supplier into the panel — replace the `buildPanelBody(...)` call with:

```ts
  body.appendChild(buildPanelBody(a, { agent: AGENT, replyTimes, startEditingBody, seats: mentionableSeats }, buildPanelHandlers(a, handle), seenReplies));
```

And give the reply the same set — replace `onReply` in `buildPanelHandlers`:

```ts
  onReply: (text) => guard(async () => { await post(client!.reply(handle, text, Date.now(), mentionableSeats())); renderPage(false); }, surface),
```

- [ ] **Step 8: Style the chip and the menu**

In `tools/homepage/web/index.html`, add to the existing `<style>` block (this file is the collaboration surface, **not** the published `site/index.html`, so the golden gate is unaffected):

```css
    /* A mention reads as a name in the seat's own colour, not as a link or a button. */
    .mention { font-weight: 600; }
    .mention[data-self="true"] { box-shadow: inset 0 -1px 0 currentColor; }
    /* The @ menu: a quiet list inside the composer's box, in the house's small-caps register. */
    .reply-composer { position: relative; }
    .mention-menu { position: absolute; left: 0; bottom: 100%; z-index: 5; min-width: 180px;
      background: var(--paper, #f7f4ec); border: 1px solid rgba(0,0,0,.18); box-shadow: 0 2px 8px rgba(0,0,0,.12); }
    .mention-menu button { display: block; width: 100%; text-align: left; padding: 3px 8px;
      background: none; border: 0; font: inherit; font-size: 12px; cursor: pointer; }
    .mention-menu button.active { background: rgba(0,0,0,.07); }
```

- [ ] **Step 9: Run the web suite and typecheck**

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage/web/'*.test.ts`
Expected: PASS — the existing panel tests plus the 9 new menu tests.

Run: `npm --prefix /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage run typecheck:web`
Expected: no output (clean).

- [ ] **Step 10: Commit**

```bash
git add tools/homepage/web/mention-menu.ts tools/homepage/web/mention-menu.test.ts tools/homepage/web/panel.ts tools/homepage/web/main.ts tools/homepage/web/index.html
git commit -m "feat(homepage/web): the composer's @ menu, chips coloured by seat, self quietly marked"
```

---

### Task 10: Full gates, browser verification, board

**Files:**
- Modify: `docs/task-board.md` (row 6)

**Interfaces:**
- Consumes: everything above.
- Produces: a landed slice with a quoted replica identity.

- [ ] **Step 1: Run every suite**

Run: `cd /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6 && npx vitest run`
Expected: PASS — all `packages/*/src/**` suites.

Run: `npm --prefix /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/homepage test`
Expected: PASS — golden gate + sub-gates + publish + newsprint gates, **golden byte-identical**.

Run: `npm --prefix /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/collab-proto test`
Expected: PASS.

Run: `node --import tsx --test '/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/zettel-cli/test/'*.test.ts`
Expected: PASS.

Run: `node --test '/Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6/tools/butler/test/'*.test.ts`
Expected: PASS (untouched by this slice; run it to prove that).

Run: `cd /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6 && npx tsc -b`
Expected: clean.

- [ ] **Step 2: Take a copy of the record and quote its replica identity**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6
rm -rf /tmp/mention-record && cp -R site/homepage.zettel /tmp/mention-record
ls /tmp/mention-record/txns | wc -l
node --import tsx -e "import('./tools/collab-proto/src/doc-dir.ts').then(async m=>{const d=m.loadDoc('/tmp/mention-record');console.log('positions',(await import('@zettel/model')).positionCount(d));})"
```

Record the txn count and digest for the write-up. **The live record is never the target** — every command below points at `/tmp/mention-record`.

- [ ] **Step 3: Verify the CLI path end to end against the copy**

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6
ZETTEL_AGENT=cc/mention-test node --import tsx tools/zettel-cli/src/index.ts comments /tmp/mention-record | head -5
```

Pick an existing thread handle from that output, then:

```bash
ZETTEL_AGENT=cc/mention-test node --import tsx tools/zettel-cli/src/index.ts reply /tmp/mention-record "<handle>" "@julian does this ring?"
ZETTEL_AGENT=cc/mention-test node --import tsx tools/zettel-cli/src/index.ts comments /tmp/mention-record | grep -A2 "<handle>"
```

Expected: the reply prints as `@julian does this ring?`, and the newest txn file's JSON contains an `inline-object` run with `"objectType":"mention"` and `"seat":"julian"`.

- [ ] **Step 4: Verify the browser path against the copy**

Start the butler on the copy and the surface, then drive it:

The butler's argv is POSITIONAL (`<docDir> [port]`, `tools/butler/src/index.ts:8`) and the
surface reads `PORT` from the environment (default 5174, `web/serve.mjs:10`) — neither takes
flags:

```bash
cd /Users/juliankrispel/projects/zettel/.claude/worktrees/confident-pasteur-d734d6
node tools/butler/src/index.ts /tmp/mention-record 4399 &
npm --prefix tools/homepage run build:web && PORT=5175 npm --prefix tools/homepage run web &
```

Open `http://127.0.0.1:5175/?butler=http://127.0.0.1:4399&agent=cc/mention-test` and confirm, with a screenshot for the write-up:

1. Open a comment thread's panel, type `@` in the reply box → the menu appears listing seats, including `julian` (a record author) and `cc/mention-test` (this tab, from the roster).
2. Type `jul`, press Enter → the field reads `@julian `, and the reply was **not** sent by that Enter.
3. Press Enter again → the reply lands and renders with a coloured `@julian` chip.
4. Reply `@nobody-here hello` → it renders as plain text, no chip (the documented silent boundary).
5. In a second tab as `?agent=julian`, that same chip carries `data-self` (check the computed style/attribute, not the source).

Kill both servers when done. Confirm `site/homepage.zettel` is untouched: `git status --short site/homepage.zettel` prints nothing.

- [ ] **Step 5: Update the board**

Modify row 6 of `docs/task-board.md`: keep the Claimed column, and fill Landed with the merge commit, the suite counts, the replica identity quoted in Step 2, and any defect found in the browser that the jsdom pins could not see (with the commit that closed it).

- [ ] **Step 6: Commit and merge**

```bash
git add docs/task-board.md
git commit -m "docs(board): row 6 landed — mentions are objects, the composer summons"
git -C /Users/juliankrispel/projects/zettel merge --no-ff claude/mention-routing -m "merge: mentions — the summons object and the composer's @ (board row 6)"
```

Do **not** push. Remote pushes are Julian-gated (CLAUDE.md).

---

## Self-Review

**Spec coverage:** Part A → Tasks 3–4. Part B (sentinel both directions, `U+FFFC` stripping, readable `Reply.text`) → Tasks 2–4. Part C (`Client.reply` seam, longest match, word boundary, seats-as-parameter, CLI parity) → Tasks 2, 6, 8. Part D (menu, keys, unknown-seat silence) → Task 9 + Task 10 Step 4.4. Part E (chip, escaping, mark nesting, `agentColor` move, `data-self` parameter) → Tasks 1, 7. Part F (`mentionedSeats`: unique, inverse-proof, quarantining, nested) → Task 5, plus the wire round-trip in Task 8. Part G gates → distributed, with the red-first proofs in Tasks 2, 4, 5, 9. Out-of-scope items are absent from every task by construction (no view-dom, no prose, no gloss body, no `watch`).

**Placeholder scan:** clean — every code step carries the real code, every `Run:` line its expected output. The two sloppy spots the first pass produced (a `|| true` island lookup in Task 3, a stub second client in Task 8) are fixed in place rather than left as notes: plan text is a documented defect source in this repo (four of one slice's defects came from its plan's own snippets), so a snippet nobody could run is a plan failure, not a hint.

**Type consistency:** `MentionRef {offset, seat}` is the one shape used by `InlinePara.objects`, `ReplyBlock.objects`, and `parseMentions`' output. `blockToHtml(block, opts?)` is optional-second-argument throughout, so Task 7 does not break the single-argument call in `tools/collab-proto/test/reply-render.test.ts`. `Client.reply`'s fourth parameter defaults to `[]`, so every existing three-argument call keeps compiling and mints nothing.

**Known plan risks, named rather than discovered:**
- The `.mention-menu` CSS assumes `.reply-composer` can take `position: relative` without disturbing the panel's layout; if the menu clips, move the host from `wrap` to the panel body rather than reaching for `overflow` overrides.
- jsdom will not catch a menu that paints off-screen or under the panel's own stacking context. That is a real-browser check (Task 10, Step 4.1) — the class of defect the last two slices both found only in a real browser.
