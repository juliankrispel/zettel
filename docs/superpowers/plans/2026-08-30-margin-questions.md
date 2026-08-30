# Margin Questions Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** An agent's question lands as a reply turn rendered as a tickable card in the pane; a tap mints a ruling turn branched onto the question that decides it and summons the asker.

**Architecture:** Three new flat reply-block kinds (`question`, `option`, `ruling`) ride the existing `lang`/`checked` marker-mark storage; a pure fold in `@zettel/marginalia` derives card state (quote outranks ordinal — the law); `zettel_ask` gains thread targeting and `zettel_rule` a reply-grain arm in the MCP layer; the pane grows a sibling card presentation over `blocksToHtml` plus click delegation. No nesting extension, no view-dom import into the pane.

**Tech Stack:** TypeScript; `packages/marginalia` (vitest), `packages/collaboration` (vitest), `tools/zettel-cli` (node native runner + tsx), `tools/newsprint` (vitest jsdom + playwright e2e).

**Spec:** `docs/superpowers/specs/2026-08-30-margin-questions-design.md` — the plan argues from it; read both. §ns below cite it.

## Global Constraints

- **Task order is load-bearing:** the crossed-writes fixture (Task 3, spec gate 6) lands BEFORE any renderer work — the reading law is proven before anything paints (operator ruling, 2026-08-30).
- Reply storage stays flat v1: no `nested` support, no new envelope fields. New block kinds + two block-level fields only, stored as marker marks exactly like `lang`.
- The decided fold: earliest ruling **in the thread body's slot order over the converged set** — never arrival order, never `meta.time` (spec §4).
- The quote outranks the ordinal; a mismatch reads as testimony, never silent re-resolution (spec §4).
- Ruled question turns freeze at every edit door (spec §4); un-ruled turns edit freely.
- Pane card machinery is a deliberate sibling of the body card — do NOT import `@zettel/view-dom` into pane code (spec §5).
- Worktree hygiene: mirror node_modules per `pnpm-run-destroys-worktree-node-modules` memory; never run pnpm verbs in the worktree. Test commands: `npx vitest run <path>` from repo root for packages/newsprint; `cd tools/zettel-cli ; node --import tsx --test test/<file>` (use `;` — the nvm `cd` trap) for the CLI.
- Every user-visible change lands with the version bump + changelog entry in the same commit (Task 10; single bump for the slice: **0.53.0**, minor — new tool surface).
- Doors named in txn meta: `ask/mcp` (existing), `rule/mcp` (existing) — reuse; the pane tap writes through the page's normal write path with door `editor/ruling`.

---

### Task 1: The vocabulary — three kinds and two fields in the reply builder

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (REPLY_BLOCK_KINDS ~line 359, REPLY_LIST_FAMILY ~375, `ReplyInputBlock` ~384, `validateReplyBlocks` ~413, the builder's mark `emit` site ~565-574, `blockClaims` ~1290, `ReplyBlock` ~910)
- Test: `packages/marginalia/src/comments.test.ts` (create if absent; sibling of `question-ruling.test.ts`)

**Interfaces:**
- Consumes: existing `validateReplyBlocks`, `LANG_MARK`-style marker-mark storage, `blockClaims`.
- Produces (later tasks rely on these exact names):
  - `REPLY_BLOCK_KINDS` gains `"question" | "option" | "ruling"`; `REPLY_LIST_FAMILY` maps all three to `null` (they are not list items; the DEGRADATION to list lines happens at the readers, not by making them list family members — see Task 7/8).
  - `ReplyInputBlock` and stored `ReplyBlock` gain `readonly recommended?: boolean` (legal only on `option`) and `readonly ordinal?: number` (REQUIRED on `ruling`, illegal elsewhere).
  - New marks (module-private consts, `lang` precedent): `const RECOMMENDED_MARK = "recommended"; const ORDINAL_MARK = "ordinal";`
  - Shape rules enforced in `validateReplyBlocks`, whole-write refusals (spec §5), exact sentences below.

- [ ] **Step 1: Write the failing tests** — in `packages/marginalia/src/comments.test.ts`, drive the public reply door the existing tests use (`buildReplyRich` via a `Client` from `@zettel/collaboration`, or the same harness `question-ruling.test.ts` uses — read that file first and mirror its fixture setup):

```ts
import { describe, expect, test } from "vitest";
// Mirror question-ruling.test.ts's imports/fixture for a doc with one thread.

const q = { kind: "question", text: "Ship now, or wait?", spans: [] };
const opt = (text: string, recommended?: boolean) =>
  ({ kind: "option", text, spans: [], ...(recommended ? { recommended: true } : {}) });

test("a question turn round-trips: kinds, recommended, and ordinal survive to the reading", () => {
  // reply with [q, opt("Ship now"), opt("Wait", true)] → readThreads →
  // the turn's blocks[0].kind === "question", blocks[2].recommended === true
});

test("a ruling block round-trips its ordinal and quote", () => {
  // reply with [{ kind: "ruling", text: "Wait", spans: [], ordinal: 1 }] →
  // reading blocks[0].kind === "ruling", blocks[0].ordinal === 1, text === "Wait"
});

test.each([
  [[opt("orphan")], /an option block needs a question block above it/],
  [[q, opt("a"), q, opt("b")], /one question per turn/],
  [[q], /a question offers at least two options/],
  [[q, opt("a", true), opt("b", true)], /at most one option is recommended/],
  [[{ kind: "ruling", text: "x", spans: [] }], /a ruling names its option by ordinal/],
  [[q, opt("a"), opt("b"), { kind: "ruling", text: "x", spans: [], ordinal: 0 }], /a ruling is its own turn/],
])("shape refusals mint nothing", (blocks, refusal) => {
  // expect the reply door to throw matching `refusal`, and the doc to hold no new reply
});
```

Write the assertions in full — the sketches above name the behavior; the test file must construct the real fixture and assert on real `readThreads` output.

- [ ] **Step 2: Run to verify failure** — `npx vitest run packages/marginalia/src/comments.test.ts`. Expected: the round-trip tests fail with `reply: block 1 has unsupported kind 'question'` (the current refusal — proof the vocabulary is genuinely closed today), the refusal tests fail on message mismatch.

- [ ] **Step 3: Implement.** (a) Add the three kinds to `REPLY_BLOCK_KINDS` and `REPLY_LIST_FAMILY` (the total-record type makes every reader that switches on kind a compile error until handled — fix each site the compiler names by rendering as plain text for now; Tasks 7/8 give them real presentations). (b) Add `recommended`/`ordinal` to `ReplyInputBlock` + `ReplyBlock`. (c) In the builder's mark-emit site, follow `lang` exactly: `if (kind === "option" && para.recommended === true) emit(RECOMMENDED_MARK, true); if (kind === "ruling") emit(ORDINAL_MARK, para.ordinal);`. (d) In `blockClaims`, read both back (`typeof attrs[ORDINAL_MARK] === "number"` guard). (e) In `validateReplyBlocks`, add the shape pass over the whole `paras` array (it already iterates; add a post-loop structural check): every `option` must follow a `question` in the same turn with no non-option between; at most one `question`; a `question` requires ≥2 `option`s; ≤1 `recommended`; `ruling` requires `Number.isInteger(ordinal) && ordinal >= 0`; a `ruling` must be the turn's ONLY block. Refusal sentences exactly as the tests expect, each ending `Nothing was written.` (house style).

- [ ] **Step 4: Run to verify pass** — same command; then the package's full suite: `npx vitest run packages/marginalia`. Expected: all green, with a COUNT (a zero-collection run is not a pass).

- [ ] **Step 5: Commit** — `git add packages/marginalia/src/comments.ts packages/marginalia/src/comments.test.ts` (plus any compiler-named reader sites) then `git commit -m "feat(marginalia): question/option/ruling reply kinds — flat carrier for margin cards"`.

### Task 2: The fold — card state from a turn and its branches, quote outranks ordinal

**Files:**
- Create: `packages/marginalia/src/question-card.ts`
- Test: `packages/marginalia/src/question-card.test.ts`
- Modify: `packages/marginalia/src/index.ts` (export the new module)

**Interfaces:**
- Consumes: `Reply` (with `blocks`, `inReplyTo`, `handle`, `author`), `Thread` from `comments.ts`; `foldBranches`/branch ordering from `branches.ts` if it already exposes slot order — read `branches.ts` first and reuse its ordering rather than re-deriving.
- Produces (exact, later tasks import these):

```ts
export interface QuestionCardOption { readonly text: string; readonly recommended: boolean }
export interface QuestionCardDecision {
  readonly ordinal: number;
  readonly quote: string;
  /** false = the slate at `ordinal` no longer carries `quote` — render the testimony notice. */
  readonly quoteMatchesSlate: boolean;
  readonly by: string;            // AgentId of the ruler
  readonly rulingHandle: string;  // the ruling turn's reply handle
}
export interface QuestionCard {
  readonly question: string;
  readonly options: readonly QuestionCardOption[];
  readonly decided: QuestionCardDecision | null;
}
/** null when `turn` is not a question turn (blocks[0].kind !== "question"). */
export const questionCardOf = (thread: Thread, turn: Reply): QuestionCard | null;
```

- [ ] **Step 1: Write the failing tests.** Cover, with real fixtures built through the Task 1 door: (a) a plain turn → `null`; (b) an un-ruled question turn → options in order, recommended flagged, `decided: null`; (c) one ruling branched onto the turn (`inReplyTo` = turn handle, `ruling` block) → `decided` with `quoteMatchesSlate: true`; (d) TWO rulings → the earliest **in the thread body's slot order** wins — construct them so arrival/claimed-time order contradicts slot order and assert slot order decides; (e) ruling whose quote ≠ slate at ordinal → `quoteMatchesSlate: false` and `quote` still the ruling's own text (never the slate's); (f) a ruling turn that is retracted (`deleted: true`) does not decide.

- [ ] **Step 2: Run to verify failure** — `npx vitest run packages/marginalia/src/question-card.test.ts`. Expected: module not found.

- [ ] **Step 3: Implement** `questionCardOf`: read the turn's blocks (question = blocks[0] text; options = blocks with kind `option` in order, `recommended === true` flag); rulings = thread replies whose `inReplyTo?.state === "resolved"` and value === turn.handle and blocks[0]?.kind === "ruling" and `!deleted`, taken in the order they appear in `thread.replies` (that order IS body slot order — verify against `branches.ts`'s own comment before relying on it, and say so in a code comment citing spec §4); decision from the first such ruling: `quote = block.text`, `ordinal = block.ordinal`, `quoteMatchesSlate = options[ordinal]?.text === quote`.

- [ ] **Step 4: Run to verify pass**, then `npx vitest run packages/marginalia` (count!).

- [ ] **Step 5: Commit** — `git commit -m "feat(marginalia): questionCardOf — the decided fold, quote outranks ordinal"`.

### Task 3: The crossed-writes fixture — spec gate 6, BEFORE any renderer exists

**Files:**
- Test: `packages/collaboration/src/margin-question-crossed-writes.test.ts` (create)

**Interfaces:**
- Consumes: `Client` (`replyBlocks`, `editReplyBlocks`, `files()`), `loadDoc`, `readThreads` (marginalia), `questionCardOf` (Task 2).
- Produces: nothing for later tasks — this is the law's gate, and it must be green before Task 8 paints anything.

- [ ] **Step 1: Write the test** (it should pass against Tasks 1–2 if the fold is right — its value is pinning the LAW against the merge, deterministically):

```ts
test("crossed edit-and-ruling reads as testimony, byte-identical in both arrival orders", () => {
  // One base doc with a thread. Seat A mints a question turn (q + 2 options).
  // Fork the txn set: hostA = files so far; hostB = same files.
  // On A: editReplyBlocks(...) changes option 1's text ("Wait a week" -> "Wait a month").
  // On B: a ruling turn branched onto the question turn: { kind: "ruling", ordinal: 1,
  //        text: "Wait a week" } (the quote as B saw it).
  // Merge order 1: base ∪ A's edit ∪ B's ruling. Merge order 2: base ∪ B's ruling ∪ A's edit.
  // For each order: loadDoc, readThreads, questionCardOf.
  // Assert: decided !== null; decided.quote === "Wait a week";
  //         decided.quoteMatchesSlate === false;
  //         JSON.stringify(card@order1) === JSON.stringify(card@order2);
  //         and the underlying serialized docs are byte-identical across orders.
});
test("the un-crossed case still matches", () => { /* no edit → quoteMatchesSlate: true */ });
```

Note: the edit happens while the turn is **un-ruled on A's host** — both writes are legal at their own doors; that is the point (spec §4). If Task 6's freeze were consulted here it would refuse nothing.

- [ ] **Step 2: Run it** — `npx vitest run packages/collaboration/src/margin-question-crossed-writes.test.ts`. If it fails, the FOLD is wrong — fix Task 2, not the test. Prove it can fail: temporarily make `questionCardOf` resolve the quote from the current slate instead of the ruling block, watch this test go red for the silent-re-resolution reason, revert.

- [ ] **Step 3: Commit** — `git commit -m "test(collaboration): crossed edit-and-ruling gate — testimony, both orders, byte-identical (spec gate 6)"`.

### Task 4: `zettel_ask {thread}` — the question turn door

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (the `zettel_ask` tool, added at CLI 0.52.0 — between `zettel_rule` and `zettel_edit_reply`)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts` (the two `zettel_ask` tests from 0.52.0 stay; add margin tests beside them)

**Interfaces:**
- Consumes: `Client.replyBlocks(handle, blocks, door, time, replyTo?)`; `requireHandle(doc, dir, handle, { accept: ["thread"], door: "ask", surface: "mcp" })`; Task 1's kinds.
- Produces: `zettel_ask` accepts optional `thread` (a `thread=` handle) and optional `reply` (a `reply=` handle to branch onto). With `thread`: mints ONE reply turn `[{kind:"question",text:question,spans:[]}, ...options.map((text,i)=>({kind:"option",text,spans:[],...(i===recommended?{recommended:true}:{})}))]` via `replyBlocks(threadHandle, blocks, "ask/mcp", Date.now(), replyArg)`. Receipt: `{ asked: <the new turn's reply handle>, thread: <thread handle>, options: <option count> }` — margin options are addressed by ordinal (spec §3), so the receipt carries a count, not handles. Without `thread`: body behavior unchanged, byte-identical to 0.52.0.

- [ ] **Step 1: Write the failing tests**: (a) ask-with-thread mints one reply turn whose blocks read back as question+options with the recommendation, receipt shape as above (find the new turn via `readThreads` and assert `questionCardOf` sees it un-decided); (b) `reply` arg records the branch (`inReplyTo.value` === target); (c) a `thread` that is not a thread handle refuses via `requireHandle`'s sentence; (d) body mode regression: the existing two 0.52.0 tests still pass untouched.

- [ ] **Step 2: Run to verify failure** — `cd tools/zettel-cli ; node --import tsx --test --test-name-pattern "zettel_ask" test/mcp-tools.test.ts`. Expected: the thread-mode tests fail (the arg is ignored today → card lands in the body, receipt shape wrong).

- [ ] **Step 3: Implement** inside the existing tool's `call`: when `args["thread"]` is present, resolve it with `requireHandle` (accept `["thread"]`), optionally resolve `args["reply"]` (accept `["reply"]`, must live in that thread — mirror `zettel_edit_reply`'s cross-check), build the blocks, one `writeAtDoor`. Reuse the existing option/recommended validation verbatim (it runs before either mode).

- [ ] **Step 4: Verify pass**, then the whole file: `node --import tsx --test test/mcp-tools.test.ts` (expect the full count, currently 47 + new).

- [ ] **Step 5: Commit** — `git commit -m "feat(mcp): zettel_ask {thread} — the question turn lands in the margin"`.

### Task 5: `zettel_rule` reply arm — tick by turn handle + ordinal

**Files:**
- Modify: `tools/zettel-cli/src/mcp-tools.ts` (`zettel_rule` tool, ~line 617)
- Test: `tools/zettel-cli/test/mcp-tools.test.ts`

**Interfaces:**
- Consumes: `requireHandle(... accept: ["reply"] ...)`, `Client.replyBlocks` with `replyTo`, `readThreads`, `questionCardOf`, `ReplyInputBlock.objects` (mention carrier: `{offset, seat}`).
- Produces: `zettel_rule` accepts EITHER the body form `{handle: <block>}` (unchanged) OR `{handle: <reply=>, option: <n>}`. Reply form mints ONE reply turn branched onto the question turn (`replyTo` = its handle), blocks: `[{ kind: "ruling", ordinal: n, text: <option n's text as read NOW>, spans: [], objects: [{ offset: 0, seat: <asker> }] }]` where asker = the question turn's `author` — the mention IS the summon (spec §4). Door: `"rule/mcp"`. Receipt: `{ ruled: <ordinal>, question: <turn handle>, thread: <thread handle>, decidedFor: <asker> }` — `decidedFor` parity with the body arm. Refusals: reply handle without `option` → `rule: a margin option is named by ordinal: {"option": <n>}`; target turn not a question turn → `rule: <handle> is not a question turn`; ordinal out of range → names the slate size; already-decided turn → refuse naming the earlier ruling (`rule: this question was decided by <handle>; later turns are dissent — reply instead`).

- [ ] **Step 1: Write the failing tests**: the mint + receipt + `questionCardOf` shows `decided` with `by` = ruler's seat and `quoteMatchesSlate: true`; each refusal fires with its sentence; the wake mention: the ruling turn's `objects` carries the asker's seat (assert via `mentionedSeats` from `@zettel/marginalia` over the written file, the same helper the e2e suite uses).

- [ ] **Step 2: Verify failure** (reply handle today → `rule: ... is not a block`).

- [ ] **Step 3: Implement** the arm; keep the body path byte-identical.

- [ ] **Step 4: Verify pass** + whole file count.

- [ ] **Step 5: Commit** — `git commit -m "feat(mcp): zettel_rule reply arm — a tick is a branched ruling turn that summons the asker"`.

### Task 6: The freeze — a ruled question turn refuses edits, at the builder

**Files:**
- Modify: `packages/marginalia/src/comments.ts` (`buildEditReply` — it already resolves the reply from its handle at run time, ADR 024)
- Test: `packages/marginalia/src/comments.test.ts` (Task 1's file), plus one MCP-level test in `tools/zettel-cli/test/mcp-tools.test.ts` proving `zettel_edit_reply` inherits it

**Interfaces:**
- Consumes: Task 2's ruling-detection (share the predicate: export `const rulingsTargeting = (thread: Thread, turn: Reply): readonly Reply[]` from `question-card.ts` and use it in both — one decider, two doors).
- Produces: `buildEditReply` refuses when the target reply is a question turn (blocks[0].kind === "question") that any live ruling targets: `edit-reply: this question was ruled (<ruling handle>); a ruled slate is frozen — reply with dissent instead. Nothing was written.` Both `editReplyMarkdown` and `editReplyBlocks` inherit (they converge on it); `zettel_edit_reply` and the pane's turn editor inherit for free — verify, don't assume: the turn-editor saves through `editReplyBlocks` (read `tools/newsprint/web/turn-editor.ts` to confirm and note the call site in the test's comment).

- [ ] **Step 1: Failing tests**: (a) editing an un-ruled question turn succeeds; (b) after a ruling (built as Task 5 mints it), the same edit refuses with the sentence; (c) editing a NON-question turn in the same thread still succeeds; (d) MCP: `zettel_edit_reply` on the ruled turn surfaces the same sentence.

- [ ] **Step 2: Verify failure** (edits currently succeed).

- [ ] **Step 3: Implement** — the check runs inside `buildEditReply` against the doc it resolves from, before any op is minted.

- [ ] **Step 4: Verify pass** — marginalia suite + the MCP file, both with counts. Also re-run Task 3's fixture: it must STILL pass (the freeze is door-local; the crossed case never consults it).

- [ ] **Step 5: Commit** — `git commit -m "feat(marginalia): a ruled question turn freezes — edits refuse by name"`.

### Task 7: CLI reading — the degradation gate

**Files:**
- Modify: `tools/zettel-cli/src/reading.ts` (`renderThreads` — wherever the compiler pointed in Task 1)
- Test: `tools/zettel-cli/test/reading-margin-question.test.ts` (create; use the harness pattern of a sibling reading test — read one first)

**Interfaces:**
- Consumes: `ReplyBlock.kind` (total switch), Task 1's kinds.
- Produces: `read --comments` renders a question turn as plain lines — the question sentence, then each option as `  - <text>` with ` (recommended)` suffixed on the flagged one; a ruling turn renders `ruled: "<quote>" (option <n>)` and, when `questionCardOf` reports `quoteMatchesSlate: false`, appends ` — the options have since changed` (spec §4's testimony, in the CLI reader too). No crash, no hidden text — the spec's "readable everywhere" as a gate (spec gate 5).

- [ ] **Step 1: Failing test**: build a record with a ruled + a crossed-edit question turn via the Task 4/5 doors, run the real `read --comments` rendering function, assert the lines above and that EVERY block's text appears somewhere in the output (the no-hidden-text half).

- [ ] **Step 2: Verify failure** (today: whatever placeholder Task 1's compile-fix chose).

- [ ] **Step 3: Implement**; **Step 4: verify pass + suite count; Step 5: commit** — `git commit -m "feat(cli): question and ruling turns read as plain honest lines"`.

### Task 8: The pane card — render only (no tap yet)

**Files:**
- Modify: `packages/marginalia/src/` `blocksToHtml`'s module (locate: `grep -n "blocksToHtml" packages/marginalia/src/*.ts`) — question/option/ruling emit semantic HTML with stable hooks: the turn's container gains nothing; option rows render `<div class="margin-option" data-margin-option="<ordinal>">…<button type="button" class="margin-option-tap" data-margin-option-tap="<ordinal>">Choose</button></div>`, the recommended row appends `<span class="margin-option-recommended">Recommended</span>`, a ruling renders `<div class="margin-ruling">ruled: "<quote>"</div>` (+ `<span class="margin-ruling-drift">the options have since changed</span>` on mismatch — but see next line).
- Modify: `tools/newsprint/web/pane-view.tsx` (~line 232, the `blocksToHtml` call site): the DECIDED state is thread-level knowledge `blocksToHtml` cannot have (it sees one turn's blocks) — compute `questionCardOf(thread, reply)` here and pass a new options bag `blocksToHtml(reply.blocks, { decided, quoteMatchesSlate })` that suppresses taps once decided and adds the drift span. Keep the bag optional so every existing caller compiles unchanged.
- Test: the module's existing test file (`block-marks-equivalence.test.ts` neighbors it; create `packages/marginalia/src/blocks-to-html-question.test.ts`) + a jsdom test in `tools/newsprint/web/pane-question-card.test.ts` asserting the pane passes the fold's verdict through (decided card has no tap buttons; drift notice present exactly when `quoteMatchesSlate` is false).

**Interfaces:**
- Consumes: Task 2's `questionCardOf`; Task 1 kinds.
- Produces: the DOM contract Task 9 clicks: `[data-margin-option-tap]` buttons carrying the ordinal; suppressed when decided. **Do not import `@zettel/view-dom`** (Global Constraints; spec §5 — sibling by decision).

- [ ] **Step 1: Failing tests** (both files); **Step 2: verify failure**; **Step 3: implement**; **Step 4: `npx vitest run packages/marginalia tools/newsprint/web` with counts**; **Step 5: commit** — `git commit -m "feat(pane): the question turn renders as a card — taps drawn, decided suppresses them"`.

### Task 9: The tap + the browser gate

**Files:**
- Modify: `tools/newsprint/web/pane.ts` or `pane-view.tsx` (click delegation — mirror how existing pane buttons dispatch, e.g. resolve/react; read those first) and `tools/newsprint/web/writes.ts` (the ruling mint: same block shape as Task 5's arm, door `"editor/ruling"`, through the page's normal `post` path)
- Test: `tools/newsprint/e2e/margin-question.e2e.ts` (create; harness pattern of `conversation.e2e.ts`)

**Interfaces:**
- Consumes: Task 8's `[data-margin-option-tap]`; `client.replyBlocks` via the writes module; Task 2's fold for repaint.
- Produces: the e2e proof of spec gate 4.

- [ ] **Step 1: Write the e2e** (red first): startSession; CLI (`--agent cc/asker`) posts a comment thread, then a question turn into it through the REAL `zettel_ask {thread}` invoked via the CLI's MCP layer path used in `mcp-tools.test.ts` — or, simpler and equally real, drive `zettel reply` is NOT possible (kinds are MCP/blocks-only), so seed via a small node script calling `zettelTools` directly like the unit tests do, against the session's record dir. Open the page, `openThreadFromComments`, assert the card renders with two `[data-margin-option-tap]` buttons and the Recommended label; click one; assert the card repaints decided (buttons gone, `.margin-ruling` shows the quote); assert on disk (CLI `read --comments`, a different reader) the branched ruling turn exists and names the asker (grep the wake mention via `mentionedSeats` as `conversation.e2e.ts` does).
- [ ] **Step 2: Watch it fail** at the click/repaint step (buttons render from Task 8 but the tap mints nothing yet).
- [ ] **Step 3: Implement** the delegation + mint; **Step 4: run the spec file green, then the two neighboring e2e files (`conversation.e2e.ts`, `changes-pane.e2e.ts`) for fallout — `conversation.e2e.ts:306` is a KNOWN pre-existing red on main (pane-worker-avatar); do not chase it, do verify it is the ONLY red and identical to main's**; **Step 5: commit** — `git commit -m "feat(pane): the tap — a click mints the branched ruling and the card repaints decided"`.

### Task 10: Version, changelog, whole-branch pass

**Files:**
- Modify: `tools/zettel-cli/package.json` (0.52.x → **0.53.0**), `tools/zettel-cli/CHANGELOG.md`

- [ ] **Step 1:** Bump + entry (minor: `zettel_ask {thread}`, `zettel_rule {handle, option}`, the freeze, the card in the pane, the honest CLI reading — one entry, bullets per surface, testimony rule stated).
- [ ] **Step 2:** `node --import tsx --test test/version.test.ts` in tools/zettel-cli — pass with count.
- [ ] **Step 3:** The whole-branch pass (house standing practice): read the branch as ONE diff (`git diff main...HEAD`), then run: marginalia + collaboration + newsprint vitest (counts), full CLI suite (`node --import tsx --test test/*.test.ts`, count vs 1286 baseline + new), typechecks (`npx tsc --noEmit -p` for tools/zettel-cli, tools/newsprint, packages/marginalia, packages/collaboration — NEVER bare `tsc -b`), the margin e2e + neighbors.
- [ ] **Step 4:** Commit — `git commit -m "chore(cli): 0.53.0 — margin questions"`.
- [ ] **Step 5: STOP. Ask the merge question in so many words.** Per the operator's standing rule (merge-seam-is-a-named-pause), the plan ends by ASKING Julian for the merge word — never merging on a generic completion. Restate: branch, test counts, the known pre-existing red, and the demo path (pose a real margin question in `testing-colophon` — which is a SIGNED record, so seeding goes through the live host's MCP, and the pane card will be the first thing he ticks).

## Self-Review (done at plan time)

- Spec coverage: §2 → Task 1; §4 fold/law → Tasks 2–3; §3 doors → Tasks 4–5; §4 freeze → Task 6; gate 5 degradation → Task 7; §5 render → Task 8; gate 4 tap → Task 9; §7 gates map 1→T1, 2→T4/5, 3→T6, 4→T9, 5→T7, 6→T3. Deferrals (§6) have no tasks, deliberately.
- Ordering: the law's gate (T3) precedes all rendering (T8–9) — the operator's constraint.
- Type consistency: `questionCardOf(thread, turn)`, `QuestionCardDecision.quoteMatchesSlate`, `[data-margin-option-tap]`, `rulingsTargeting` are each defined once and consumed by name.
