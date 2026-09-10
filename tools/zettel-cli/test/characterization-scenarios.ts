// Task 2 (slice two): the scenario corpus -- the single source both the recorder
// (record-characterization.ts, run by hand in Task 3) and the twelve replay gates
// (char-<verb>.test.ts, wired in Task 3) consume. See characterization-harness.ts's own header
// for the token grammar ($BLOCK/$THREAD/$REPLY/$SEEDFILE/$MINTED) scenarios below lean on.
//
// AUTHORING RULE (load-bearing): every record-directory path in a CliStep's `args` is RELATIVE.
// `runScenario` sets `cwd` to the scenario's own mkdtemp root, so a relative path is
// location-independent -- which is what makes a capture replayable against a DIFFERENT temp
// root every time. An absolute path here is an authoring bug; the temp-root leak check in
// characterization-harness.ts is what would catch it, loudly, rather than as a silent diff at
// replay time.
//
// Scenarios are authored by their INPUTS (args/seed/seat), not by their expected OUTPUTS. The
// only output-shaped field on a Scenario is `expectedDoors`, taken from the spec's §3 table
// (door values: image, init, comment, revise/legacy, remove, reply, answer, resolve, react,
// retract, mark). Everything else -- exact refusal wording, exact receipt text, exact filenames
// -- is NOT predicted here: the recorder (Task 3) is the oracle, and its capture at the merge
// base is what later tasks replay against. Where an `expectedDoors` guess turns out wrong, the
// recorder's own assertion (Task 3 Step 3) will say so loudly, by scenario name, before any
// golden is written.
//
// `rule` is deliberately NOT authored here. Per the Task 2 brief, `rule`'s own scenarios are
// deferred to Task 3 Step 1's mini-census (spec Q1) -- the survey that fed this table predates
// deep survey of `rule`, so its flags, refusal set, and door value are census-first, not
// guessed. See the empty slot marked below.

export interface CliStep {
  readonly args: readonly string[]; // argv after the binary; record dir paths RELATIVE
  readonly seat: string; // ZETTEL_AGENT for this step
  readonly input?: string; // stdin
  readonly files?: Readonly<Record<string, string>>; // path→base64, written under cwd before the step
}

// FIX ROUND 1 (mark/refuse-unset-ambiguous): a fork-and-merge seed step, added because ordinary
// sequential CliSteps cannot manufacture two LIVE claims of one mark name -- `--set` always
// retires-then-adds (ADR 019), so a second `--set` of the same name, run after the first in the
// SAME directory, always sees and retires it. Two live claims only arise from two seats writing
// against independent replicas that never see each other -- exactly the recipe
// test/mark-verb.test.ts already uses (fork the record dir, write on each copy independently,
// merge the resulting txn files back). `runScenario` replays that recipe mechanically: `branches`
// is 2+ independent CliStep lists, each replayed against its OWN throwaway copy of `dir`'s
// on-disk state as it stood the moment the fork ran; every NEW txn file each branch's own copy
// produced is then copied back into `dir`'s txns/ afterward. This is a legal merge, not a
// fabricated record: records are append-only and every txn filename is seat-unique by
// construction (`<agent>.<range>.json`), so two branches using distinct seats can never collide
// on a filename, and a plain file copy is indistinguishable from those files having been written
// directly into `dir` by each seat in turn. See characterization-harness.ts's own header for the
// exact mechanics (`runForkMerge`) and how this step is excluded from the returned Capture (its
// branches' own stdout/stderr are read only to confirm exit 0; only the eventual ACT step is
// measured).
export interface ForkMergeStep {
  readonly kind: "fork-merge";
  readonly dir: string; // relative, same authoring rule as CliStep.args
  readonly branches: readonly (readonly CliStep[])[]; // each branch's own sequential steps
}

export type SeedStep = CliStep | ForkMergeStep;

export interface Scenario {
  readonly verb: string; // "image" | "init" | ... | "rule"
  readonly name: string; // unique per verb
  readonly seed: readonly SeedStep[]; // unmeasured setup steps
  readonly act: CliStep; // THE measured invocation
  readonly expectedDoors: readonly string[]; // meta.door per txn the act writes, in write order
}

// A minimal, valid, deterministic 1x1 transparent PNG -- hardcoded so image scenarios never
// depend on any bytes this repo did not commit.
const PNG_1X1_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
// Buffer.from("hello").toString("base64") -- an ordinary text file, for image's bad-format refusal.
const TEXT_HELLO_BASE64 = "aGVsbG8=";

// A question posed via the structured door: an outer list, the question list-item (kind=question
// applied separately, by `mark`, below), a nested list, and two option list-items. Mirrors
// question-rule.test.ts's own `seeded()` fixture literally (same labels, same text) -- born via
// `append --blocks -` since the markdown door flattens nesting and cannot express this shape.
// Birth order under `init`'s own paragraph (block 0): L=1 (list), Q=2 (question list-item),
// OPTS=3 (list), "Ship now"=4 (option), "Wait a week"=5 (sibling option) -- confirmed empirically
// against a real record before being relied on here as $BLOCK:2/$BLOCK:4.
const QUESTION_BLOCKS = JSON.stringify([
  { kind: "list", id: "L" },
  { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
  { kind: "list", id: "OPTS", parent: "Q" },
  { kind: "list-item", parent: "OPTS", text: "Ship now" },
  { kind: "list-item", parent: "OPTS", text: "Wait a week" },
]);

const DIR = "record.zettel";

// ---- tiny CliStep builders, kept local (plain data, no magic) -------------------------------

const step = (args: readonly string[], seat = "julian", extra: Partial<CliStep> = {}): CliStep =>
  ({ args, seat, ...extra });

const init = (dir = DIR, seat = "julian"): CliStep => step(["init", dir], seat);
const append = (text: string, dir = DIR, seat = "julian"): CliStep => step(["append", dir, text], seat);
const comment = (block: string, text: string, dir = DIR, seat = "julian"): CliStep =>
  step(["comment", dir, block, text], seat);
const reply = (target: string, text: string, dir = DIR, seat = "julian"): CliStep =>
  step(["reply", dir, target, text], seat);
const react = (handle: string, emoji: string, dir = DIR, seat = "julian"): CliStep =>
  step(["react", dir, handle, emoji], seat);
const markSet = (block: string, nameValue: string, dir = DIR, seat = "julian"): CliStep =>
  step(["mark", dir, block, "--set", nameValue], seat);
const remove = (handle: string, dir = DIR, seat = "julian"): CliStep => step(["remove", dir, handle], seat);
const image = (
  file: string, alt: string, files: Readonly<Record<string, string>>, dir = DIR, seat = "julian",
): CliStep => step(["image", dir, file, alt], seat, { files });

// ---- image (5) --------------------------------------------------------------------------------
// choke point: refuseTables + validateForAppend + buildAppendOps (shared with append/markdown,
// slice one). Cross-cutting arm (S2-G3, audit §7 trap): success-basic asserts door "image",
// never "append/markdown", since image writes THROUGH cmdAppend.

const IMAGE: readonly Scenario[] = [
  {
    verb: "image", name: "success-basic",
    seed: [init()],
    act: step(["image", DIR, "diagram.png", "Concurrent edits"], "julian", { files: { "diagram.png": PNG_1X1_BASE64 } }),
    expectedDoors: ["image"],
  },
  {
    verb: "image", name: "success-after-handle",
    seed: [init(), append("first block")],
    act: step(["image", "--after", "$BLOCK:1", DIR, "diagram.png", "a chart"], "julian", {
      files: { "diagram.png": PNG_1X1_BASE64 },
    }),
    expectedDoors: ["image"],
  },
  {
    verb: "image", name: "refuse-file-not-found",
    seed: [init()],
    act: step(["image", DIR, "missing.png", "alt"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "image", name: "refuse-bad-format",
    seed: [init()],
    act: step(["image", DIR, "note.txt", "alt"], "julian", { files: { "note.txt": TEXT_HELLO_BASE64 } }),
    expectedDoors: [],
  },
  {
    verb: "image", name: "refuse-before-and-after",
    seed: [init(), append("first block")],
    act: step(["image", "--before", "$BLOCK:1", "--after", "$BLOCK:1", DIR, "diagram.png", "alt"], "julian", {
      files: { "diagram.png": PNG_1X1_BASE64 },
    }),
    expectedDoors: [],
  },
];

// ---- init (4) ----------------------------------------------------------------------------------
// choke point: none today -> the named birth builder (Class C move, Task 8). No seat suffix
// (no requireAgent); time is a claimed literal 0.

const INIT: readonly Scenario[] = [
  { verb: "init", name: "success-fresh", seed: [], act: init("fresh.zettel"), expectedDoors: ["init"] },
  {
    verb: "init", name: "success-name-corrected",
    seed: [],
    act: init("myrecord"), // typed without the .zettel suffix on purpose -- the "named :" line
    expectedDoors: ["init"],
  },
  {
    verb: "init", name: "refuse-dir-not-empty",
    seed: [init("dupe.zettel")],
    act: init("dupe.zettel"),
    expectedDoors: [],
  },
  {
    verb: "init", name: "refuse-double-suffix",
    seed: [],
    act: init("foo.zettel.zettel"),
    expectedDoors: [],
  },
];

// ---- comment (5) --------------------------------------------------------------------------------
// choke point: buildComment (unconditional mint) + validateReplyBlocks for the opening reply.
// mint both, then write both -- both txns door "comment" when text is given.

const COMMENT: readonly Scenario[] = [
  {
    verb: "comment", name: "success-with-text",
    seed: [init(), append("some text")],
    act: comment("$BLOCK:1", "Is this the strongest form?"),
    expectedDoors: ["comment", "comment"],
  },
  {
    verb: "comment", name: "success-no-text",
    seed: [init(), append("some text")],
    // rest[1] must be PRESENT (else usage() fires) but may be an empty string -- that is
    // "no text", distinct from the argument being absent entirely.
    act: step(["comment", DIR, "$BLOCK:1", ""], "julian"),
    expectedDoors: ["comment"],
  },
  {
    verb: "comment", name: "refuse-empty-block",
    seed: [init()], // init's own birth block is empty
    act: comment("$BLOCK:0", "some text"),
    expectedDoors: [],
  },
  {
    verb: "comment", name: "refuse-wrong-grain",
    seed: [init(), append("some text"), comment("$BLOCK:1", "opening comment")],
    act: comment("$THREAD:0", "text"), // a thread handle where comment needs a block
    expectedDoors: [],
  },
  {
    verb: "comment", name: "refuse-no-such-handle",
    seed: [init()],
    act: comment("9999.bogusAgentHandle", "text"),
    expectedDoors: [],
  },
];

// ---- revise-legacy (5) --------------------------------------------------------------------------
// choke point: refuseTables + validateForAppend + containment (client-core.ts), reached through
// replaceBlockMarkdown's two forks -- slice one's choke points, reached via the revise door.

const REVISE_LEGACY: readonly Scenario[] = [
  {
    verb: "revise-legacy", name: "success-replace",
    seed: [init(), append("original text")],
    act: step(["revise", DIR, "$BLOCK:1", "replacement text"], "julian"),
    expectedDoors: ["revise/legacy"],
  },
  {
    verb: "revise-legacy", name: "success-unchanged-early-exit",
    seed: [init(), append("same text")],
    act: step(["revise", DIR, "$BLOCK:1", "same text"], "julian"),
    expectedDoors: [], // silent success exit, zero txns
  },
  {
    verb: "revise-legacy", name: "success-blast-radius",
    seed: [init(), append("original text")],
    act: step(["revise", DIR, "$BLOCK:1", "line one\n\nline two"], "julian"), // 1 block -> 2
    expectedDoors: ["revise/legacy"],
  },
  {
    verb: "revise-legacy", name: "refuse-object-placeholder",
    seed: [init(), image("diagram.png", "alt img", { "diagram.png": PNG_1X1_BASE64 })],
    act: step(["revise", DIR, "$BLOCK:1", "new text"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "revise-legacy", name: "refuse-table-markdown",
    seed: [init(), append("plain text")],
    // Freezes the "zettel append:"-worded text reached THROUGH the revise door.
    act: step(["revise", DIR, "$BLOCK:1", "| a | b |\n|---|---|"], "julian"),
    expectedDoors: [],
  },
];

// ---- remove (5) ----------------------------------------------------------------------------------
// choke point: the liveness stale-guard inside `commit` (deleteRange itself validates nothing).
// N txns, one per handle, written IN-LOOP -- not whole-write across handles (board row 79).

const REMOVE: readonly Scenario[] = [
  {
    verb: "remove", name: "success-single",
    seed: [init(), append("text to remove")],
    act: remove("$BLOCK:1"),
    expectedDoors: ["remove"],
  },
  {
    verb: "remove", name: "success-multi",
    seed: [init(), append("first"), append("second")],
    act: step(["remove", DIR, "$BLOCK:1", "$BLOCK:2"], "julian"),
    // ONE door, not two: row 79 made `remove` whole-write, so N handles mint one transaction
    // instead of one per handle. This census was `["remove", "remove"]` and is the second gate
    // that caught the shape change independently of the golden bytes — changed deliberately,
    // with the receipt, never to make a red go away.
    expectedDoors: ["remove"],
  },
  {
    verb: "remove", name: "refuse-duplicate-handle",
    seed: [init(), append("text")],
    act: step(["remove", DIR, "$BLOCK:1", "$BLOCK:1"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "remove", name: "refuse-no-such-handle",
    seed: [init()],
    act: remove("9999.bogusAgentHandle"),
    expectedDoors: [],
  },
  {
    verb: "remove", name: "refuse-liveness-blocked",
    // Per the PLAN's own license (docs/superpowers/plans/2026-08-19-structured-writes-slice-two.md,
    // the remove corpus bullet: "if constructing this stamp takes more than two seed steps, the
    // recorder's capture of whatever refusal DOES fire is still the golden -- the scenario
    // freezes reality, not the plan's guess"; NOT spec §3, which never licenses this): julian
    // removes the block, stamping its positions; cc/agent's act then names the SAME (now-dead)
    // handle via $MINTED:1, captured BEFORE julian's own remove ran, so cc/agent's attempt is
    // against a handle its own fresh read would no longer show. The name is aspirational, not
    // descriptive of what actually fires here: this single-process seed can only make the
    // handle genuinely gone, so the frozen refusal is `requireBodyBlock`'s plain no-such-handle
    // throw (index.ts) -- NOT `commit`'s `blockedDeletes` liveness guard, whose
    // `blockedDeleteRefusal` text ("liveness stamp held by ... which outranks this seat") is
    // exercised nowhere in this file. That text's only gate is
    // builder-is-the-only-refuser.test.ts's `remove` row, matched by its own regex against the
    // seat-"zzz"-outranks-"julian" watermark trick (a real concurrent-stamp construction this
    // sequential CliStep model cannot build) -- see mark-verb.test.ts's fork recipe for what
    // TRUE concurrent construction would need, out of scope for reproducing here.
    seed: [init(), append("text"), remove("$BLOCK:1")],
    act: step(["remove", DIR, "$MINTED:1"], "cc/agent"),
    expectedDoors: [],
  },
];

// ---- reply (6) -------------------------------------------------------------------------------
// choke point: validateReplyBlocks + blockKindMarks. N beats, all built (and refusable) before
// any write. Cross-cutting arm: success-one-beat carries -m (the parent's gate-8 spread pin).

const OPEN_THREAD: readonly CliStep[] = [init(), append("block one"), comment("$BLOCK:1", "opening comment")];

const REPLY: readonly Scenario[] = [
  {
    verb: "reply", name: "success-one-beat",
    seed: OPEN_THREAD,
    act: step(["reply", "-m", "logged via -m", DIR, "$THREAD:0", "single beat text"], "julian"),
    expectedDoors: ["reply"],
  },
  {
    verb: "reply", name: "success-three-beats",
    seed: OPEN_THREAD,
    act: reply("$THREAD:0", "beat one\n---\nbeat two\n---\nbeat three"),
    expectedDoors: ["reply", "reply", "reply"],
  },
  {
    verb: "reply", name: "success-via-reply-handle",
    seed: OPEN_THREAD,
    act: reply("$REPLY:0", "reply via reply handle"),
    expectedDoors: ["reply"],
  },
  {
    verb: "reply", name: "success-mention",
    seed: OPEN_THREAD, // julian is already "in doc" (init/append/comment), so @julian mints
    act: reply("$THREAD:0", "Agreed — @julian, does that land?", DIR, "cc/agent"),
    expectedDoors: ["reply"],
  },
  {
    verb: "reply", name: "refuse-only-separators",
    seed: OPEN_THREAD,
    act: reply("$THREAD:0", "---"),
    expectedDoors: [],
  },
  {
    verb: "reply", name: "refuse-wrong-grain-block",
    seed: [init(), append("block one")],
    act: reply("$BLOCK:1", "text"),
    expectedDoors: [],
  },
];

// ---- answer (5) ------------------------------------------------------------------------------
// choke point: same as reply. The wake-file exemption: resolveHandle then wakeContextFromFile.

const ANSWER: readonly Scenario[] = [
  {
    verb: "answer", name: "success-thread-handle",
    seed: OPEN_THREAD,
    act: step(["answer", DIR, "$THREAD:0", "answer text"], "julian"),
    expectedDoors: ["answer"],
  },
  {
    verb: "answer", name: "success-reply-handle",
    seed: OPEN_THREAD,
    act: step(["answer", DIR, "$REPLY:0", "answer text"], "julian"),
    expectedDoors: ["answer"],
  },
  {
    verb: "answer", name: "success-wake-file",
    // julian mints a mention to cc/agent -- cc/agent must already be "in doc" (it has written a
    // plain reply first) for the @mention to mint without a --server roster. The mention step's
    // OWN new txn file is the wake file the act answers, by FILENAME (deterministic,
    // julian.<range>.json), via $SEEDFILE:3.
    seed: [
      init(), append("block one"), comment("$BLOCK:1", "opening comment"),
      reply("$THREAD:0", "hello there", DIR, "cc/agent"),
      reply("$THREAD:0", "@cc/agent following up", DIR, "julian"),
    ],
    act: step(["answer", DIR, "$SEEDFILE:4", "answering the wake"], "cc/agent"),
    expectedDoors: ["answer"],
  },
  {
    verb: "answer", name: "refuse-unresolvable",
    seed: [init()],
    act: step(["answer", DIR, "totally-bogus-target", "text"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "answer", name: "refuse-builder-kind",
    seed: OPEN_THREAD,
    // A fourth-level heading -> validateReplyBlocks' "reply:"-worded refusal, through the answer
    // door. H1-H3 became reply kinds in 0.108.0 (docs/reply-headings-images.md); H4 did not.
    act: step(["answer", DIR, "$THREAD:0", "#### heading beat"], "julian"),
    expectedDoors: [],
  },
];

// ---- resolve (4) ----------------------------------------------------------------------------
// choke point: none -- buildResolve is an unconditional one-op mint; addressing choke =
// requireHandle. A reply handle is a courtesy (widens to its thread), announced in the receipt.

const RESOLVE: readonly Scenario[] = [
  {
    verb: "resolve", name: "success-thread",
    seed: OPEN_THREAD,
    act: step(["resolve", DIR, "$THREAD:0"], "julian"),
    expectedDoors: ["resolve"],
  },
  {
    verb: "resolve", name: "success-via-reply",
    seed: OPEN_THREAD,
    act: step(["resolve", DIR, "$REPLY:0"], "julian"),
    expectedDoors: ["resolve"],
  },
  {
    verb: "resolve", name: "refuse-wrong-grain-block",
    seed: [init(), append("block one")],
    act: step(["resolve", DIR, "$BLOCK:1"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "resolve", name: "refuse-no-such-handle",
    seed: [init()],
    act: step(["resolve", DIR, "9999.bogusAgentHandle"], "julian"),
    expectedDoors: [],
  },
];

// ---- react (6) -------------------------------------------------------------------------------
// choke point: none in buildReact (unconditional); addressing choke = requireHandle x2 + the
// cross-thread refusal (door-side, per spec §3's addressing ruling).

const TWO_THREADS: readonly CliStep[] = [
  init(), append("block one"), append("block two"),
  comment("$BLOCK:1", "opening A"), comment("$BLOCK:2", "opening B"),
];

const REACT: readonly Scenario[] = [
  {
    verb: "react", name: "success-on-thread",
    seed: OPEN_THREAD,
    act: react("$THREAD:0", "👍"),
    expectedDoors: ["react"],
  },
  {
    verb: "react", name: "success-on-reply",
    seed: OPEN_THREAD,
    act: react("$REPLY:0", "👍"),
    expectedDoors: ["react"],
  },
  {
    verb: "react", name: "success-unreact",
    seed: [...OPEN_THREAD, react("$THREAD:0", "👍")],
    act: step(["react", DIR, "$THREAD:0", "👍", "--off"], "julian"),
    expectedDoors: ["react"],
  },
  {
    verb: "react", name: "refuse-misplaced-emoji",
    seed: OPEN_THREAD,
    // Three-arg form (handle, "emoji") where the "emoji" slot is actually a live handle.
    act: step(["react", DIR, "$THREAD:0", "$BLOCK:1"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "react", name: "refuse-four-arg-thread-first",
    seed: OPEN_THREAD,
    // Four-arg form whose FIRST handle is a reply, not a thread.
    act: step(["react", DIR, "$REPLY:0", "$THREAD:0", "👍"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "react", name: "refuse-cross-thread",
    seed: TWO_THREADS,
    // thread A first, but the target is thread B's reply.
    act: step(["react", DIR, "$THREAD:0", "$REPLY:1", "👍"], "julian"),
    expectedDoors: [],
  },
];

// ---- retract (5) -----------------------------------------------------------------------------
// choke point: replyBlockRange's loud not-found + requireIsland/retireIsland; liveness guard in
// commit. grain-governs rule (reply never widens). No warnSurvivors despite splice-deletes.

const RETRACT: readonly Scenario[] = [
  {
    verb: "retract", name: "success-reply-one-arg",
    seed: OPEN_THREAD,
    act: step(["retract", DIR, "$REPLY:0"], "julian"),
    expectedDoors: ["retract"],
  },
  {
    verb: "retract", name: "success-thread-one-arg",
    seed: OPEN_THREAD,
    act: step(["retract", DIR, "$THREAD:0"], "julian"),
    expectedDoors: ["retract"],
  },
  {
    verb: "retract", name: "success-two-arg",
    seed: OPEN_THREAD,
    act: step(["retract", DIR, "$THREAD:0", "$REPLY:0"], "julian"),
    expectedDoors: ["retract"],
  },
  {
    verb: "retract", name: "refuse-cross-thread",
    seed: TWO_THREADS,
    act: step(["retract", DIR, "$THREAD:0", "$REPLY:1"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "retract", name: "refuse-block-sibling",
    seed: [init(), append("block one")],
    // Freezes the "Try 'zettel remove …'" SIBLING cell (handles.ts).
    act: step(["retract", DIR, "$BLOCK:1"], "julian"),
    expectedDoors: [],
  },
];

// ---- mark (8) --------------------------------------------------------------------------------
// choke point: none in replaceMarkerMark/unsetMarkerMark (Class B bless); the structural
// denylist and the unset refusals stay at the door (spec §3's explicit ruling).

const MARK: readonly Scenario[] = [
  {
    verb: "mark", name: "success-set-fresh",
    seed: [init(), append("block one")],
    act: markSet("$BLOCK:1", "checked"),
    expectedDoors: ["mark"],
  },
  {
    verb: "mark", name: "success-set-retires-prior",
    seed: [init(), append("block one"), markSet("$BLOCK:1", "checked")],
    act: markSet("$BLOCK:1", "checked=false"),
    expectedDoors: ["mark"],
  },
  {
    verb: "mark", name: "success-unset",
    seed: [init(), append("block one"), markSet("$BLOCK:1", "checked")],
    act: step(["mark", DIR, "$BLOCK:1", "--unset", "checked"], "julian"),
    expectedDoors: ["mark"],
  },
  {
    verb: "mark", name: "refuse-set-structural",
    seed: [init(), append("block one")],
    act: markSet("$BLOCK:1", "blockType=paragraph"),
    expectedDoors: [],
  },
  {
    verb: "mark", name: "refuse-set-no-name",
    seed: [init(), append("block one")],
    act: step(["mark", DIR, "$BLOCK:1", "--set", ""], "julian"),
    expectedDoors: [],
  },
  {
    verb: "mark", name: "refuse-unset-no-claim",
    seed: [init(), append("block one")],
    act: step(["mark", DIR, "$BLOCK:1", "--unset", "checked"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "mark", name: "refuse-unset-ambiguous",
    // FIX ROUND 1: real ambiguity, via fork-and-merge (ForkMergeStep, see its doc comment
    // above). An initial claim is set BEFORE the fork so both branches retire the SAME
    // original op (from their own independent view) rather than racing an empty state; the
    // two branches then each ADD their own live claim, under distinct seats ("aaa"/"zzz",
    // matching test/mark-verb.test.ts's own fixture literally) so their filenames cannot
    // collide on merge. Neither branch ever sees the other's write, so after the merge BOTH
    // adds are live and neither retirement reaches the other -- exactly the
    // `named.length > 1` shape `--unset checked` (by NAME, not by handle) must refuse against:
    // "names more than one live claim on ... Pass one of those handles."
    seed: [
      init(), append("block one"), markSet("$BLOCK:1", "checked=true"),
      {
        kind: "fork-merge", dir: DIR,
        branches: [
          [markSet("$BLOCK:1", "checked=false", DIR, "aaa")],
          [markSet("$BLOCK:1", "checked=true", DIR, "zzz")],
        ],
      },
    ],
    act: step(["mark", DIR, "$BLOCK:1", "--unset", "checked"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "mark", name: "refuse-both-flags",
    seed: [init(), append("block one")],
    act: step(["mark", DIR, "$BLOCK:1", "--set", "checked", "--unset", "checked"], "julian"),
    expectedDoors: [],
  },
];

// ---- rule (4) --------------------------------------------------------------------------------
// Task 3 Step 1 mini-census (cmdRule -- index.ts ~1624-1639; Client.rule -- client-core.ts:1110;
// buildQuestionRuling -- packages/marginalia/src/comments.ts:271-324; question-rule.test.ts):
//
//   * door value: "rule", a literal threaded cmdRule -> Client.rule("rule") -> commit("rule").
//     No door forking (unlike append's markdown/blocks split) -- one call site, one door string.
//   * txn count: exactly ONE file per successful rule. `buildQuestionRuling` composes all three
//     acts (chosen on the option, status=decided on the question, a comment thread + mentioning
//     reply summoning the asker) into a SINGLE `tx()` (comments.ts:321), and `cmdRule` calls
//     `writeTxn` once (index.ts:1637) -- confirmed empirically (one new txn file per rule) and
//     independently asserted by question-rule.test.ts's own "writes ONE transaction" test.
//   * refusals, door vs builder:
//       - requireBodyBlock (DOOR, index.ts:92, door="rule") -- the ordinary "no such handle" /
//         wrong-grain refusals every other verb's addressing choke shares.
//       - requireQuestionParent (DOOR, index.ts:122) -- two further refusals, both door-side,
//         before any allocator touch: "is not an option of a question — it has no two-hop
//         parent chain ..." (either of the two hops -- option's parent, that list's own parent
//         -- is missing or resolves to nothing), and "'s effective parent ... does not carry a
//         live kind=question mark ..." (both hops resolve to a real block, but that block's own
//         `kind=question` claim is absent or was retired).
//       - buildQuestionRuling itself (BUILDER, comments.ts:280/285/293) -- "not in the same
//         document slot" (question/option paths diverge -- a cell-question cross-slot case),
//         "was removed from this record" / "was never seen in this record" (isDeleted / dead
//         offset on a caller-supplied target that passed the door's own liveness check moments
//         earlier but died before the builder re-resolved it). Reaching these needs either a
//         table-cell path or genuine cross-replica staleness between the door's read and the
//         builder's own re-resolution -- out of scope for this harness's sequential CliStep
//         model (question-rule.test.ts's own "refused rule leaves txns byte-for-byte" case for a
//         REMOVED option never reaches this layer either -- requireBodyBlock's grain-generic
//         "no such handle" refusal fires first, from the dead handle, before requireQuestionParent
//         or the builder ever run).
//   * receipt template (success): "ruled <option-handle> → <question-handle> decided, summoned
//     <asker> in thread <thread-handle>" + actingSuffix().
//   * flags: none beyond the `-m <message>` every write verb shares; `rest[0]` (the option
//     handle) is required or `usage()` fires (index.ts:1893).
const RULE: readonly Scenario[] = [
  {
    verb: "rule", name: "success-basic",
    seed: [
      init(),
      step(["append", "--blocks", "-", DIR], "julian", { input: QUESTION_BLOCKS }),
      markSet("$BLOCK:2", "kind=question"),
    ],
    act: step(["rule", DIR, "$BLOCK:4"], "julian"),
    expectedDoors: ["rule"],
  },
  {
    verb: "rule", name: "refuse-no-structure",
    // init's own birth block: no declared parent at all -- the first of the two hops has
    // nothing to walk. Mirrors question-rule.test.ts's "rule refuses a plain paragraph" case.
    seed: [init()],
    act: step(["rule", DIR, "$BLOCK:0"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "rule", name: "refuse-kind-retired",
    // Both hops resolve -- the option's parent chain genuinely leads to `question` -- but the
    // kind=question claim that made it a question is gone (set, then unset). Exercises the
    // SECOND requireQuestionParent refusal, not the structural one above.
    seed: [
      init(),
      step(["append", "--blocks", "-", DIR], "julian", { input: QUESTION_BLOCKS }),
      markSet("$BLOCK:2", "kind=question"),
      step(["mark", DIR, "$BLOCK:2", "--unset", "kind"], "julian"),
    ],
    act: step(["rule", DIR, "$BLOCK:4"], "julian"),
    expectedDoors: [],
  },
  {
    verb: "rule", name: "refuse-no-such-handle",
    seed: [init()],
    act: step(["rule", DIR, "9999.bogusAgentHandle"], "julian"),
    expectedDoors: [],
  },
];

export const SCENARIOS: readonly Scenario[] = [
  ...IMAGE, ...INIT, ...COMMENT, ...REVISE_LEGACY, ...REMOVE,
  ...REPLY, ...ANSWER, ...RESOLVE, ...REACT, ...RETRACT, ...MARK,
  ...RULE,
];
