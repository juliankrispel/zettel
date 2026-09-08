# Z2a — the conversation, read-only — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make `#c/<thread>` render the conversation instead of "Arrives in Z2." — the passage as
head, then its turns, so a reader who clicks a mark can finally read what was said.

**Architecture:** A new `conversation/` group under `.shell/zoom/`, mounted by the existing level
router. Turn *content* is rendered by `blocksToHtml` from `@zettel/marginalia` — already written,
already handles marks, links, code and mention chips, and its import graph is clean of everything
the zoom fence bans. This slice writes the **dress**: the head, the disc/name/run grouping, the
three distances, and the times.

**Tech Stack:** TypeScript, plain DOM (no Preact in new views), vitest + jsdom, Playwright, esbuild.

**Spec:** `docs/superpowers/specs/2026-09-07-zoom-shell.md` §5 (Level 2). Design source: Paper
*Colophon quiet* boards **1PH-0** (the simple conversation, right column) and **1VN-0** (the real
one: runs, four voices, rich content). Numbers below came from `get_jsx` on 1PH-0; where 1VN-0
governs it is said so.

## Global Constraints

- **Branch** `cc/zoom-conversation`, worktree `.worktrees/zoom-conversation`, off `main` at `3a65203d`.
- **Baseline red, pinned:** `block-menu.test.ts:280` fails on `main` and must stay the only red.
  `npx vitest run tools/newsprint/web/.shell` → **201 pass, 1 fail**. A second red is yours.
- **Never run any `pnpm` verb in this worktree** — its dep check deletes `node_modules`. Use
  `npx vitest`, `npx tsc`, `npx playwright`, `node --import tsx`.
- **`cd` is nvm-wrapped and exits 1 here.** Absolute paths only, never `cd X && …`.
- **All CSS in `tools/newsprint/web/.shell/zoom.css`** — inside `css-contract`'s `ruledCss`, which
  forbids a literal hue, `rgb()/hsl()`, literal `border-radius` and literal `font-family`
  anywhere in it. Use tokens or `color-mix(in srgb, var(--token) N%, transparent)`.
  **No new token** — `tokens.css`'s `:root` is asserted `toEqual` a fixed contract.
- **The fence stands.** No import of `.shell/margin.ts`, `.shell/margin/view.tsx`,
  `.shell/minimap.ts`, `.shell/changes.ts`, `.shell/toolbar.ts`, `.shell/suggestions.ts`,
  `documents-pane.tsx`, `left-pane-shell.ts`, or `createTableOfContents`. `fence.test.ts` enforces
  it and now records **all** parents, so a second route fails loudly.
- **Every gate proven red before green**, with the mutation asserted (`grep -c`) before the failure
  is trusted, and the real output pasted. A mutation claimed in prose is not evidence.
- **`registerCommentIsland()` before any `readThreads`** in a test, or every thread reads
  `replies: []` and the assertions pass while measuring nothing.

---

## What this slice does NOT build

Named here because three of them look like omissions and are not:

- **`edited` under the passage.** Spec §5 wants it; **it cannot be built.** `Thread.anchorText` is
  computed fresh from the present doc on every read (`comments.ts:1226-1231`) and `CommentProps`
  (`island-comment/src/index.ts:76-82`) has no wording field for an ordinary thread. Without any
  record of the prior wording we cannot even *detect* a change, so §10's fallback ("show `edited`
  without the quote") is unreachable too. It needs a model field or reconstruction through
  `client.docAt()` at the thread's minting txn — a decision, not a lookup. **Task 7 records this
  in the spec** so the next reader does not go looking.
- **The composer.** Z2b. This page is read-only; the reply field is not rendered at all.
- **The decision (Accept/Reject) and rich content** — lists, quotes from another record, images,
  tables. Z2c. `blocksToHtml` will render list items and code inline; the *dress* for the quoted
  record, the image and the table is Z2c's.
- **Level 3 / branches.** Spec §10: a reply-to-a-turn needs a marginalia ruling first. A turn's
  `N replies ›` renders as **text, not a door** in this slice — see Task 5.
- **Reactions.** Not in §5's four kinds of thing.

Six more, found by the final whole-branch review after the sections above were already written,
listed here so a future reader doesn't rediscover them from scratch. Stated as of the time of
this slice's review, not as a promise about current state — the parallel session editing
`view.ts`/`zoom.css` may have already closed some of these:

- **A run's second turn still prints its time.** Spec §5 says a continuation's time is the
  turn's second level and should not print on its own; `view.ts` calls `shortTime(turn.time)`
  unconditionally for every turn (`conversation/view.ts:89-91`), not gated on `startsRun`.
- **Day rules between days are absent entirely.** Spec §5 asks for a hairline reading "Tuesday 2
  September" / "Today" between days; neither `turns.ts` nor `view.ts` carries any day-boundary
  logic, so a thread spanning many days renders as though it all happened on one.
- **Mentions render in per-agent colours, not the page's one hue.** `chipHtml`
  (`packages/marginalia/src/reply-render.ts:32`) writes `style="color: ${agentColor(seat)}"`
  inline on every mention chip a turn's body renders via `blocksToHtml`, walking past the "one
  hue; the difference is shape" law spec §5 states for discs. `css-contract.test.ts` reads only
  the shell's own `.css` files (`zoom.css` among them) into its hue check; an inline style
  written by a package function at render time is invisible to it, so nothing catches this.
- **`ZoomPage.opened`'s `Client` parameter is dead residue.** The interface takes
  `opened(name: string, client: Client)` (`.shell/zoom/mount.ts:64`), but the implementation
  ignores it — `opened: (record, _client) => { ... }` (`.shell/zoom/mount.ts:221`) — left over
  from when the page's own chrome was expected to need the client. It does not; only the call
  site in `main.ts` that builds `mountConversationPage`'s closures reads it.
- **No browser gate asserts a turn's time actually resolves.** `times.ts` exists specifically to
  contain the mismatch between a reply handle's format and the attribution index's key
  (`conversation/times.ts:12-16`) — get that lookup wrong and every time silently reads
  `undefined`, rendering as "time unclaimed" rather than throwing. `shell-zoom-page.e2e.ts` never
  asserts on `.zoom-turn-time`'s text, so a regression that reintroduced the trap would ship
  green, looking like missing data rather than a defect.
- **The `.zoom-turn-replies` CSS rule is dead.** It is dressed and gated (`zoom.css:508`) for a
  reply count that no code constructs yet — `conversation/view.ts` renders no count today, by
  design (see "Level 3 / branches" above) — so the class currently has no element to attach to.

---

## File Structure

| File | Responsibility |
|---|---|
| `.shell/zoom/conversation/turns.ts` (new) | Pure: group replies into speaker runs, decide who prints a name, attach times. No DOM. |
| `.shell/zoom/conversation/view.ts` (new) | The dress: head, discs, names, turns, the three distances. |
| `.shell/zoom/conversation/mount.ts` (new) | Mounts the page for a thread handle; owns repaint. |
| `.shell/zoom/mount.ts` (modify) | Route `#c/<handle>` to the conversation instead of the placeholder; widen `opened()` to carry the `Client`. |
| `.shell/zoom/main.ts` (modify) | Stop discarding `client` from `onRecordMounted`. |
| `.shell/zoom.css` (modify) | Conversation dress. |
| `.shell/zoom/fence.test.ts` (modify) | Pin the one new package edge. |

**Reused, never edited:** `@zettel/marginalia`'s `readThreads`, `blocksToHtml`,
`agentColor`; `web/attribution.ts`'s `createAttributionIndexCache`, `idKey`, `formatClaimedTime`;
`@zettel/model`'s `parsePositionId`; `web/attribution.ts`'s `agentShaped`.

---

## Task 1: Grouping turns into runs

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/turns.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/turns.test.ts`

**Interfaces:**
- Consumes: `Reply` from `@zettel/marginalia` — `{ author, handle, text, blocks, reactions, deleted, deletedBy?, inReplyTo? }`.
- Produces:
  ```ts
  export interface Turn {
    readonly reply: Reply;
    readonly showName: boolean;   // first appearance of this speaker in the conversation
    readonly startsRun: boolean;  // a different speaker than the turn before
    readonly time: number | undefined;
  }
  export const turnsOf = (
    replies: readonly Reply[],
    timeOf: (handle: string) => number | undefined,
  ): readonly Turn[];
  ```

**The two rules this encodes**, both from spec §5 and visible in board 1VN-0:
- *Names are printed once, on a speaker's first appearance in the conversation.* Not once per run —
  in 1VN-0 `archivist` speaks twice and the second turn shows a disc with no name.
- *Runs*: consecutive turns by one speaker share one disc and one name. `startsRun` is false for
  the second and later turns of a run, which is what the 10px-vs-22px distance keys off.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { turnsOf } from "./turns.ts";

const reply = (author: string, handle: string) =>
  ({ author, handle, text: "x", blocks: [], reactions: [], deleted: false }) as never;

const times = new Map([["a", 1000], ["b", 2000]]);
const timeOf = (h: string) => times.get(h);

test("a speaker's name prints once, on first appearance — not once per run", () => {
  const turns = turnsOf([
    reply("nik", "a"),
    reply("archivist", "b"),
    reply("nik", "c"),
  ], timeOf);
  expect(turns.map((t) => t.showName)).toEqual([true, true, false]);
});

test("consecutive turns by one speaker are one run", () => {
  const turns = turnsOf([
    reply("nik", "a"),
    reply("nik", "b"),
    reply("archivist", "c"),
    reply("nik", "d"),
  ], timeOf);
  expect(turns.map((t) => t.startsRun)).toEqual([true, false, true, true]);
  // ...and the run's second turn prints no name either, because nik already appeared.
  expect(turns.map((t) => t.showName)).toEqual([true, false, false, false]);
});

test("times come from the lookup, and an unclaimed one stays undefined", () => {
  const turns = turnsOf([reply("nik", "a"), reply("nik", "zzz")], timeOf);
  expect(turns.map((t) => t.time)).toEqual([1000, undefined]);
});

// A retracted turn still occupies its place in the conversation: dropping it here would silently
// merge the speakers on either side of it into one run that never happened.
test("a deleted reply is kept, and still breaks a run", () => {
  const gone = { ...reply("archivist", "b"), deleted: true } as never;
  const turns = turnsOf([reply("nik", "a"), gone, reply("nik", "c")], timeOf);
  expect(turns).toHaveLength(3);
  expect(turns.map((t) => t.startsRun)).toEqual([true, true, true]);
});

test("an empty conversation is an empty list, not a throw", () => {
  expect(turnsOf([], timeOf)).toEqual([]);
});
```

- [ ] **Step 2: Run it and watch it fail**

Run: `npx vitest run tools/newsprint/web/.shell/zoom/conversation/turns.test.ts`
Expected: FAIL — cannot resolve `./turns.ts`.

- [ ] **Step 3: Write the implementation**

```ts
// Grouping. Spec §5: names print once on a speaker's FIRST APPEARANCE in the conversation, and
// consecutive turns by one speaker share a disc and a name. Those are two different rules, and
// board 1VN-0 shows why: `archivist` speaks twice, far apart, and the second turn carries a disc
// with no name. A "name once per run" reading would print it again.

import type { Reply } from "@zettel/marginalia";

export interface Turn {
  readonly reply: Reply;
  readonly showName: boolean;
  readonly startsRun: boolean;
  readonly time: number | undefined;
}

export const turnsOf = (
  replies: readonly Reply[],
  timeOf: (handle: string) => number | undefined,
): readonly Turn[] => {
  const seen = new Set<string>();
  let previous: string | null = null;
  return replies.map((reply) => {
    const showName = !seen.has(reply.author);
    seen.add(reply.author);
    const startsRun = reply.author !== previous;
    previous = reply.author;
    return { reply, showName, startsRun, time: timeOf(reply.handle) };
  });
};
```

- [ ] **Step 4: Run it and watch it pass** — 5 tests.

- [ ] **Step 5: Prove the two rules red**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-conversation
F=tools/newsprint/web/.shell/zoom/conversation/turns.ts
cp $F /tmp/t.bak
# (a) name-per-run instead of name-per-conversation
perl -0pi -e 's/    const showName = !seen\.has\(reply\.author\);/    const showName = reply.author !== previous;/' $F
grep -c 'showName = reply.author !== previous' $F   # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/turns.test.ts   # MUST fail
cp /tmp/t.bak $F
# (b) dropping deleted turns
perl -0pi -e 's/  return replies\.map\(\(reply\) => \{/  return replies.filter((r) => !r.deleted).map((reply) => {/' $F
grep -c 'filter((r) => !r.deleted)' $F              # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/turns.test.ts   # MUST fail
cp /tmp/t.bak $F
npx vitest run tools/newsprint/web/.shell/zoom/conversation/turns.test.ts   # green
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/turns.ts tools/newsprint/web/.shell/zoom/conversation/turns.test.ts
git commit -m "feat(zoom): group a conversation's replies into speaker runs"
```

---

## Task 2: Times from the attribution index

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/times.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/times.test.ts`

**Interfaces:**
- Consumes: `createAttributionIndexCache`, `idKey`, `formatClaimedTime` from `../../../attribution.ts`;
  `parsePositionId` from `@zettel/model`; `TxnFile = { name: string; json: string }`.
- Produces:
  ```ts
  export const createTimeLookup = () => ({
    refresh(files: readonly { readonly json: string }[]): void;
    of(handle: string): number | undefined;
  });
  export const shortTime = (time: number | undefined, now?: number): string;
  ```

**The trap this task exists to contain.** A reply handle is `` `${counter}.${toBase64Url(agent)}` ``
(`model/src/ids.ts:104`), while the attribution index is keyed `` `${agent}:${counter}` ``. They are
**not the same string** and one is not derivable from the other by slicing. Every lookup must go
through `idKey(parsePositionId(handle))`, exactly as `margin.ts:997` does. Getting this wrong
yields `undefined` for every turn — which renders as "time unclaimed" and looks like missing data
rather than a bug.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { createTimeLookup, shortTime } from "./times.ts";

registerCommentIsland();

const seeded = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "Insulin is a hormone.")));
  const client = new Client("julian", base);
  const thread = client.comment(1, 8, "test", 1_785_000_000_000).handle;
  client.replyMarkdown(thread, "First", "test", 1_785_000_100_000);
  client.replyMarkdown(thread, "Second", "test", 1_785_000_200_000);
  return { client, thread };
};

// THE POINT OF THIS TEST. The handle is `counter.base64(agent)`; the index is keyed
// `agent:counter`. A lookup that skips `idKey(parsePositionId(handle))` returns undefined for
// every turn, which renders as "time unclaimed" and reads like missing data, not a defect.
test("a reply handle resolves to the time its envelope claimed", () => {
  const { client, thread } = seeded();
  const lookup = createTimeLookup();
  lookup.refresh(client.files());
  const replies = readThreads(client.doc).find((t) => t.handle === thread)!.replies;
  expect(replies).toHaveLength(2);
  expect(lookup.of(replies[0]!.handle)).toBe(1_785_000_100_000);
  expect(lookup.of(replies[1]!.handle)).toBe(1_785_000_200_000);
});

test("an unknown handle is undefined, not a throw or a zero", () => {
  const lookup = createTimeLookup();
  lookup.refresh([]);
  expect(lookup.of("999.bm9ib2R5")).toBeUndefined();
});

test("a malformed handle is undefined rather than an exception", () => {
  const lookup = createTimeLookup();
  lookup.refresh([]);
  expect(lookup.of("not-a-handle")).toBeUndefined();
});

test("shortTime is a short relative string, and unclaimed time says so", () => {
  const now = 1_785_000_300_000;
  expect(shortTime(now - 2 * 60 * 60 * 1000, now)).toMatch(/2h/);
  expect(shortTime(undefined, now)).toBe("time unclaimed");
});
```

- [ ] **Step 2: Run it and watch it fail.**

- [ ] **Step 3: Write the implementation**

```ts
// Times for turns. `Reply` carries none -- time is a claim in the transaction envelope, so it
// comes from the attribution index built over the record's txn files.

import { parsePositionId } from "@zettel/model";
import { createAttributionIndexCache, formatClaimedTime, idKey } from "../../../attribution.ts";

export const createTimeLookup = () => {
  const cache = createAttributionIndexCache();
  let index = cache([]);
  return {
    refresh(files: readonly { readonly json: string }[]): void { index = cache(files); },
    /**
     * A reply handle is `counter.base64(agent)`; the index is keyed `agent:counter`. They are
     * different strings, so this MUST go through `idKey(parsePositionId(...))` -- the same route
     * `margin.ts:997` takes. A malformed handle is `undefined`, never a throw: one bad handle
     * must not take the page down.
     */
    of(handle: string): number | undefined {
      try {
        return index.byId.get(idKey(parsePositionId(handle)))?.time;
      } catch {
        return undefined;
      }
    },
  };
};

export const shortTime = (time: number | undefined, now: number = Date.now()): string =>
  formatClaimedTime(time, now, "coarse").text;
```

- [ ] **Step 4: Run it and watch it pass** — 4 tests.

- [ ] **Step 5: Prove the key-format gate red**

```bash
cd /Users/juliankrispel/projects/zettel/.worktrees/zoom-conversation
F=tools/newsprint/web/.shell/zoom/conversation/times.ts
cp $F /tmp/ti.bak
perl -0pi -e 's/index\.byId\.get\(idKey\(parsePositionId\(handle\)\)\)/index.byId.get(handle)/' $F
grep -c 'byId.get(handle)' $F     # MUST print 1
npx vitest run tools/newsprint/web/.shell/zoom/conversation/times.test.ts   # MUST fail
cp /tmp/ti.bak $F
npx vitest run tools/newsprint/web/.shell/zoom/conversation/times.test.ts   # green
```

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/times.ts tools/newsprint/web/.shell/zoom/conversation/times.test.ts
git commit -m "feat(zoom): resolve turn times through the attribution index"
```

---

## Task 3: The conversation view

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/view.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/view.test.ts`

**Interfaces:**
- Consumes: Tasks 1–2; `blocksToHtml` from `@zettel/marginalia`; `initialOf` from `../../../mention-menu.ts`; `agentShaped` from `../../../attribution.ts`.
- Produces:
  ```ts
  export interface ConversationModel {
    readonly context: { readonly before: string; readonly passage: string; readonly after: string };
    readonly turns: readonly Turn[];
    readonly self: string;
  }
  export const renderConversation = (host: HTMLElement, model: ConversationModel): void;
  ```

**Numbers, from board 1PH-0 (right column), measured with `get_jsx`:**

| | |
|---|---|
| body | `padding: 32px 56px 36px`, flex column, `gap: 18px` |
| passage context | Literata `--size-body`/`--leading-body`, `--ink-muted` |
| the passage itself | `background: var(--highlight)`, text `--ink` |
| rule under the head | `1px` `--hairline`, full width |
| speaker name | Inter `12.5px/16px`, **weight 600**; `--identity` for others, `--ink` for you |
| turn text | Inter **13px/150%**, `--ink` |
| time | Inter `11px/14px`, `--ink-muted`, inline, `column-gap: 8px` |
| words after a turn | `padding-top: 2px`, `gap: 10px`; facts `--ink-muted`, doors `--identity`, both `11px/14px` |

**Discs (spec §5, and visible in 1VN-0):** 20px in a **32px gutter**. A person is a filled
`--identity` disc with a `--paper-raised` initial; a staff seat is a **1.5px `--identity` ring**
with an identity initial; you are `--paper-soft` with a `--hairline` and an ink initial — the same
three dresses the sidebar's top bar already uses at 22px.

**The three distances (spec §5, and 1VN-0's own caption):** `2px` inside a turn, `10px` between
turns of one run, `22px` between speakers. *Nothing else on the page is 22px* — that is what makes
the eye read it as "new voice", so do not reuse 22 anywhere else in this file.

- [ ] **Step 1: Write the failing test**

```ts
// @vitest-environment jsdom
import { expect, test } from "vitest";
import { renderConversation } from "./view.ts";
import type { Turn } from "./turns.ts";

const turn = (author: string, text: string, over: Partial<Turn> = {}): Turn => ({
  reply: { author, handle: `${author}-1`, text, blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false } as never,
  showName: true, startsRun: true, time: 1_785_000_000_000, ...over,
});

const model = (turns: readonly Turn[], self = "julian") => ({
  context: { before: "Glucose production by the liver is ", passage: "strongly inhibited", after: " in the blood." },
  turns, self,
});

test("the head shows the passage washed, and its context dimmed around it", () => {
  const host = document.createElement("div");
  renderConversation(host, model([]));
  const head = host.querySelector(".zoom-convo-head")!;
  expect(head.querySelector(".zoom-convo-passage")!.textContent).toBe("strongly inhibited");
  expect(head.textContent).toContain("Glucose production by the liver is");
  expect(head.textContent).toContain("in the blood.");
});

test("a turn renders its text, its speaker and its time", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "Is “strongly” doing any work?")]));
  const t = host.querySelector(".zoom-turn")!;
  expect(t.querySelector(".zoom-turn-name")!.textContent).toBe("nik");
  expect(t.querySelector(".zoom-turn-body")!.textContent).toContain("Is “strongly” doing any work?");
  expect(t.querySelector(".zoom-turn-time")!.textContent!.length).toBeGreaterThan(0);
});

// Spec §5: printed once, on first appearance. The disc still shows.
test("a returning speaker gets a disc but no second name", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "one"),
    turn("archivist", "two"),
    turn("nik", "three", { showName: false }),
  ]));
  const turns = [...host.querySelectorAll(".zoom-turn")];
  expect(turns.map((t) => t.querySelector(".zoom-turn-name")?.textContent ?? null))
    .toEqual(["nik", "archivist", null]);
  expect(turns.every((t) => t.querySelector(".zoom-disc") !== null)).toBe(true);
});

// One hue; the difference is shape. Same three dresses as the sidebar's top bar.
test("a person, a staff seat and you get three different discs", () => {
  const host = document.createElement("div");
  renderConversation(host, model([
    turn("nik", "a"), turn("advisor/claude", "b"), turn("julian", "c"),
  ], "julian"));
  expect([...host.querySelectorAll(".zoom-disc")].map((d) => d.className.replace("zoom-disc ", "")))
    .toEqual(["zoom-disc-person", "zoom-disc-staff", "zoom-disc-you"]);
});

test("a run's later turn is marked so the CSS can close the gap", () => {
  const host = document.createElement("div");
  renderConversation(host, model([turn("nik", "a"), turn("nik", "b", { startsRun: false, showName: false })]));
  const turns = [...host.querySelectorAll<HTMLElement>(".zoom-turn")];
  expect(turns[0]!.dataset["run"]).toBe("start");
  expect(turns[1]!.dataset["run"]).toBe("same");
});

// Marks and mention chips come from `blocksToHtml`, which is already gated in its own package.
// This asserts it is REACHED, not that it is correct.
test("inline marks in a turn survive to the DOM", () => {
  const host = document.createElement("div");
  const t = turn("nik", "bold word");
  (t.reply as never as { blocks: unknown[] }).blocks = [
    { text: "bold word", marks: [{ type: "bold", from: 0, to: 4 }], kind: "paragraph" },
  ];
  renderConversation(host, model([t]));
  expect(host.querySelector(".zoom-turn-body strong")!.textContent).toBe("bold");
});

test("a retracted turn says so instead of showing its text", () => {
  const host = document.createElement("div");
  const t = turn("nik", "secret");
  (t.reply as never as { deleted: boolean }).deleted = true;
  renderConversation(host, model([t]));
  expect(host.querySelector(".zoom-turn-body")!.textContent).not.toContain("secret");
  expect(host.textContent).toMatch(/retracted/i);
});

test("an empty conversation renders the head and no turns", () => {
  const host = document.createElement("div");
  renderConversation(host, model([]));
  expect(host.querySelector(".zoom-convo-head")).not.toBeNull();
  expect(host.querySelectorAll(".zoom-turn")).toHaveLength(0);
});
```

- [ ] **Step 2: Run it and watch it fail.**

- [ ] **Step 3: Write the implementation.**

Build `renderConversation` so that it produces, into `host`:
- `<div class="zoom-convo-head">` — `<span>` before, `<mark class="zoom-convo-passage">`, `<span>` after;
- a `<hr class="zoom-convo-rule">`;
- one `<article class="zoom-turn" data-run="start|same">` per turn, each containing
  `<span class="zoom-disc zoom-disc-person|staff|you">` with `initialOf(author)` and the seat as
  `title`, an optional `<span class="zoom-turn-name">`, a `<div class="zoom-turn-body">` filled
  via `innerHTML = blocksToHtml(reply.blocks, { selfSeat: model.self })`, and a
  `<span class="zoom-turn-time">`.
- A deleted reply renders `retracted` in place of its body and no `blocksToHtml` call.

`blocksToHtml` returns a **string of HTML it has already escaped** (`reply-render.ts` escapes text
and validates link hrefs against `SAFE_URL`). Assigning it to `innerHTML` is the intended use and
is what `pane-view.tsx:394` does. Do not re-escape it, and do not build the body by string
concatenation around it.

- [ ] **Step 4: Run it and watch it pass** — 8 tests.

- [ ] **Step 5: Prove three gates red** — the name-once rule, the disc-kind mapping, and the
      retracted-turn guard. Assert each mutation applied with `grep -c` and paste the output.

- [ ] **Step 6: Commit**

```bash
git add tools/newsprint/web/.shell/zoom/conversation/view.ts tools/newsprint/web/.shell/zoom/conversation/view.test.ts
git commit -m "feat(zoom): the conversation view — head, discs, runs, times"
```

---

## Task 4: Mount it on the level

**Files:**
- Create: `tools/newsprint/web/.shell/zoom/conversation/mount.ts`
- Modify: `tools/newsprint/web/.shell/zoom/mount.ts`, `tools/newsprint/web/.shell/zoom/main.ts`
- Test: `tools/newsprint/web/.shell/zoom/conversation/mount.test.ts`

**Interfaces:**
- Produces:
  ```ts
  export interface ConversationPage {
    show(handle: string): void;   // render this thread
    hide(): void;
    refresh(): void;              // the doc or the txn files changed
    destroy(): void;
  }
  export const mountConversationPage = (opts: {
    readonly host: HTMLElement;
    readonly doc: () => Doc;
    readonly files: () => readonly { readonly json: string }[];
    readonly self: string;
  }) => ConversationPage;
  ```

**Two wiring facts the implementer will otherwise have to discover:**
1. `bootShell`'s `onRecordMounted` hands over `{ name, client }`, and `zoom/main.ts` currently
   **discards the client** (`({ name }) => page.opened(name)`). The txn files for times come from
   `client.files()`, so `ZoomPage.opened` must widen to take it.
2. The level router already routes `#c/<handle>` — `zoom/main.ts`'s `paint()` hides `#editor` and
   writes "Arrives in Z2." into `#zoom-pending`. **Replace that branch**, do not add a second one.

- [ ] **Step 1: Write the failing test** — cover: `show(handle)` renders that thread's turns and
      not another's; an unknown handle renders a "this conversation is gone" line rather than
      throwing; `refresh()` picks up a reply added after mount; `destroy()` empties the host.

- [ ] **Step 2–4:** red, implement, green.

- [ ] **Step 5: Prove red** that `show()` renders the *named* thread — mutate it to render
      `readThreads(doc)[0]` regardless of handle, assert the mutation applied, watch the
      wrong-thread test fail.

- [ ] **Step 6: Commit.**

---

## Task 5: Dress it

**Files:** Modify `tools/newsprint/web/.shell/zoom.css`; extend `.shell/zoom/fence.test.ts`.

- [ ] **Step 1: The dress.** Using the table in Task 3 and the three distances. All hues via
      tokens or `color-mix`; no literal radius; no literal font-family; no new token.
      `.zoom-turn[data-run="start"]` carries the 22px top margin, `[data-run="same"]` carries 10px,
      and the 2px is *inside* a turn between its name, body and time.

- [ ] **Step 2: `N replies ›` is text, not a door.** Level 3 is unbuilt and needs a marginalia
      ruling (spec §10). Render the count as `--ink-muted` (a fact), **not** `--identity` (a door),
      and add a test asserting it is not a `<button>` or an `<a>`. A door that goes nowhere is
      worse than no door.

- [ ] **Step 3: Fence.** `@zettel/marginalia` is a package, not a relative import, so `graph()`
      does not walk it — add an assertion that `conversation/view.ts` imports `blocksToHtml` from
      `@zettel/marginalia` and **not** from any relative path, so a future copy of that renderer
      into the tree cannot be silently substituted.

- [ ] **Step 4: Verify** — `npx vitest run tools/newsprint/web/.shell` (exactly 1 failure),
      `css-contract`, the zoom typecheck, `buildWeb`.

- [ ] **Step 5: Commit.**

---

## Task 6: The browser gate

**Files:** Modify `tools/newsprint/e2e/shell-zoom-page.e2e.ts`.

- [ ] **Step 1:** Add one scene: seed a record, add a comment and two replies from two different
      seats via the CLI, open the page, click the mark, and assert — the conversation renders,
      both turns are present with their text, the first speaker's name appears **once**, and
      **"Arrives in Z2." is gone**. Then press Escape and assert the text returns.
- [ ] **Step 2:** All **nine** tests in the file pass (the eight already there, plus this).
- [ ] **Step 3: Commit.**

---

## Task 7: Spec, version, changelog

- [ ] **Step 1: Record what cannot be built.** In `2026-09-07-zoom-shell.md` §5 and §10, replace
      the open question about `edited` with the finding: `Thread.anchorText` is computed from the
      present doc (`comments.ts:1226`), `CommentProps` holds no wording (`island-comment/src/index.ts:76`),
      so the change cannot be *detected*, let alone quoted. Name the two ways out — a model field,
      or reconstruction via `client.docAt()` at the thread's minting txn — and mark it Z2c's or its
      own slice's.
- [ ] **Step 2: Bump and write the entry.** Minor: `0.88.0` → `0.89.0`.

```markdown
## 0.89.0

- A conversation opens as a page. Clicking a mark now shows the passage it is about and the turns
  said about it — who spoke, when, and in runs, with a name printed once per speaker. Escape
  returns to the text at the offset you left.
- Still to come in this surface: the composer, rich content in turns, and accepting a suggestion.
  A turn's reply count reads as a fact rather than a door, because the level below it is unbuilt.
```

- [ ] **Step 3:** `node --import tsx --test tools/zettel-cli/test/version.test.ts` → 15 pass.
- [ ] **Step 4: Commit.**

---

## Final verification

- [ ] `npx vitest run` → **1 fail** (`block-menu.test.ts:280`), no others
- [ ] `ZETTEL_NO_BROWSER=1 npx playwright test --project=newsprint tools/newsprint/e2e/shell-zoom-page.e2e.ts` → 9 pass
- [ ] `node --import tsx --test tools/butler/test/*.test.ts` → 232 pass
- [ ] Zoom typecheck out of band (`.shell/**` is compiled by nothing — known, unclosed):
      ```bash
      printf '{ "extends": "./tsconfig.json", "include": ["web/.shell/zoom/**/*.ts"] }\n' > tools/newsprint/tsconfig.zoomprobe.json
      npx tsc --noEmit -p tools/newsprint/tsconfig.zoomprobe.json 2>&1 | grep "zoom/" || echo "0 errors"
      rm tools/newsprint/tsconfig.zoomprobe.json
      ```
- [ ] Receipts: a running-page screenshot of a real conversation, compared to **1PH-0 by number** —
      turn text 13/150%, name 12.5/16 weight 600, time 11/14, and the three distances 2/10/22.
- [ ] **Merge is a named question.** Ask it in so many words.
