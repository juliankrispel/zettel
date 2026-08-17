import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const zettel = (seat: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8" });

const txns = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((f) => f.endsWith(".json")).sort();

// A question posed by cc/asker: a paragraph, then one list-item child, marked kind=question.
// `zettelIn` is `zettel` with stdin — the structured door reads its blocks from `-`.
const zettelIn = (seat: string, args: string[], input: string): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
    { env: { ...process.env, ZETTEL_AGENT: seat }, encoding: "utf8", input });

const seeded = (): { dir: string; question: string; option: string; other: string } => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-rule-")), "record.zettel");
  zettel("cc/asker", ["init", dir, "--agent", "cc/asker"]);
  // THE STRUCTURED DOOR, not markdown: `append` has no --parent, and the markdown door flattens
  // nesting. Labels let one transaction declare the whole tree — outer list, the question
  // list-item, the nested list, and the options parented to it.
  const blocks = JSON.stringify([
    // The label field is `id` (block-input.ts:11 — "local label, this write only, never stored"),
    // NOT `label`. A `label` key is silently ignored and the write refuses with
    // "names parent 'L', which is not defined above it". Verified on a real record.
    { kind: "list", id: "L" },
    { kind: "list-item", id: "Q", parent: "L", text: "Ship it now, or wait?" },
    { kind: "list", id: "OPTS", parent: "Q" },
    { kind: "list-item", parent: "OPTS", text: "Ship now" },
    { kind: "list-item", parent: "OPTS", text: "Wait a week" },
  ]);
  zettelIn("cc/asker", ["append", "--blocks", "-", dir], blocks);
  const rows = zettel("cc/asker", ["read", dir, "--handles", "--json"])
    .trim().split("\n").map((l) => JSON.parse(l));
  const handleOf = (needle: string): string => {
    const row = rows.find((r) => (r.text ?? "").includes(needle));
    if (!row) throw new Error(`no block whose text contains ${JSON.stringify(needle)}`);
    return row.handle;
  };
  const question = handleOf("Ship it now");
  zettel("cc/asker", ["mark", dir, question, "--set", "kind=question"]);
  return { dir, question, option: handleOf("Ship now"), other: handleOf("Wait a week") };
};

test("rule writes ONE transaction carrying chosen, decided, and a mention of the asker", () => {
  const s = seeded();
  try {
    const before = txns(s.dir).length;
    // `julian` RUNS rule; `cc/asker` MINTED the question. Keeping these two seats distinct is
    // what makes the mention assertion below meaningful — if `askerSeatOf` ever regressed to
    // "whoever ran rule", a same-seat fixture would let it pass unnoticed.
    const out = zettel("julian", ["rule", s.dir, s.option]);
    assert.equal(txns(s.dir).length, before + 1, "the tap must be exactly one transaction");

    const marks = zettel("julian", ["read", s.dir, "--block", s.option, "--marks"]);
    assert.match(marks, /chosen/);
    const qMarks = zettel("julian", ["read", s.dir, "--block", s.question, "--marks"]);
    assert.match(qMarks, /decided/);

    // THE SIBLING MUST NOT BE CHOSEN. `option` and `other` are both live-BLOCK, both
    // list-items, both options of the same question — nothing except the `chosen` mark itself
    // tells them apart, so a test that never reads the sibling's marks cannot distinguish
    // "ruled the right option" from "ruled AN option, any option, chosen mark landed at random".
    const siblingMarks = zettel("julian", ["read", s.dir, "--block", s.other, "--marks"]);
    assert.doesNotMatch(siblingMarks, /chosen/, "the sibling option must not carry `chosen`");

    // THE MENTION NAMES THE ASKER, NOT THE ACTOR. A wrong `askerSeatOf` (session state, the
    // record's owner, or the seat that ran `rule`) would still satisfy every assertion above —
    // this reads the actual thread `rule` opened and checks who its opening reply mentions.
    const threadMatch = / in thread (\S+)/.exec(out);
    assert.ok(threadMatch, `rule's receipt must print the thread it opened, got: ${out}`);
    const threadOut = zettel("julian", ["read", s.dir, "--thread", threadMatch[1]!]);
    assert.match(threadOut, /@cc\/asker/, "the reply must mention the asker (cc/asker), not whoever ran rule");
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

// FIX ROUND 1, FINDING 1: `zettel rule` twice, over the SAME question's two options, must
// reach a single-winner state -- the identical hole `buildQuestionRuling` (packages/marginalia)
// had, fixed at that ONE builder both this CLI path and the browser tap mint through. Before
// the fix, `option`'s `chosen` claim survived a SECOND `rule` on `other`: both options read
// chosen, two threads, the asker summoned twice.
test("ruling a different option retires the first: the CLI path reaches a single-winner state, like the builder", () => {
  const s = seeded();
  try {
    zettel("julian", ["rule", s.dir, s.option]);
    const firstMarks = zettel("julian", ["read", s.dir, "--block", s.option, "--marks"]);
    assert.match(firstMarks, /chosen/, "fixture: the first rule actually chose `option`");

    zettel("julian", ["rule", s.dir, s.other]);

    const optionMarks = zettel("julian", ["read", s.dir, "--block", s.option, "--marks"]);
    const otherMarks = zettel("julian", ["read", s.dir, "--block", s.other, "--marks"]);
    assert.doesNotMatch(optionMarks, /chosen/, "the FIRST option must no longer carry a live chosen claim");
    assert.match(otherMarks, /chosen/, "the SECOND option must now carry chosen");

    const qMarks = zettel("julian", ["read", s.dir, "--block", s.question, "--marks"]);
    assert.match(qMarks, /decided/);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

test("a refused rule leaves the txns directory byte-for-byte as it was", () => {
  const s = seeded();
  try {
    zettel("julian", ["remove", s.dir, s.option]);
    const before = txns(s.dir);
    assert.throws(() => zettel("julian", ["rule", s.dir, s.option]));
    assert.deepEqual(txns(s.dir), before);
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

// ---- requireQuestionParent's own business logic ------------------------------------------------
//
// The two tests above exercise a LIVE option of a LIVE question (the happy path) and a REMOVED
// option (which never reaches requireQuestionParent at all — requireBodyBlock's grain-generic
// "no BLOCK in this record" refusal fires first, from a dead handle). Neither one runs the
// two-hop resolution or the `kind=question` check against a block that IS live but is NOT an
// option of a question — the whole of this task's new business logic. Each case below is a
// distinct way `requireQuestionParent` can refuse a LIVE block, and MUTATION-PROVEN: deleting
// the `attributesAt(...) !== "question"` line in index.ts reds the third one (see task-3-report.md).

test("rule refuses a plain paragraph — it has no parent at all, let alone a question", () => {
  const s = seeded();
  try {
    // `init`'s own birth block: a root-level paragraph with no declared parent (`option.parent`
    // resolves to `undefined`), so the FIRST hop has nothing to walk.
    const rows = zettel("julian", ["read", s.dir, "--handles", "--json"]).trim().split("\n").map((l) => JSON.parse(l));
    const birth = rows.find((r: { text?: string }) => (r.text ?? "") === "");
    assert.ok(birth, "fixture: init must leave an empty birth block");
    assert.throws(
      () => zettel("julian", ["rule", s.dir, birth.handle]),
      /is not an option of a question — it has no two-hop parent chain/,
    );
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

test("rule refuses a top-level list-item — its list has no parent of its own, so the second hop has nothing to walk", () => {
  const s = seeded();
  try {
    // An ORDINARY bullet at the record's root: `option.parent` resolves to the wrapping list
    // (the first hop succeeds), but that list is itself top-level — its own `.parent` is
    // `undefined`, so the SECOND hop is what refuses here, not the first.
    zettel("julian", ["append", s.dir, "- Just a bullet, not a question option."]);
    const rows = zettel("julian", ["read", s.dir, "--handles", "--json"]).trim().split("\n").map((l) => JSON.parse(l));
    const bullet = rows.find((r: { text?: string }) => (r.text ?? "").includes("Just a bullet"));
    assert.ok(bullet, "fixture: the appended bullet must be findable");
    assert.throws(
      () => zettel("julian", ["rule", s.dir, bullet.handle]),
      /is not an option of a question — it has no two-hop parent chain/,
    );
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});

test("rule refuses an option whose question's kind=question mark was retired", () => {
  const s = seeded();
  try {
    // BOTH HOPS RESOLVE — `option`'s parent chain genuinely leads to `question` — but the
    // `kind=question` claim that made it a question in the first place is gone. This is the
    // ONE case that exercises `attributesAt(doc, question.markerOffset)["kind"] !== "question"`
    // on its own: deleting that check (leaving only the two structural hops) makes this rule
    // call SUCCEED where it must refuse, which is exactly what the mutation proof in
    // task-3-report.md demonstrates.
    zettel("julian", ["mark", s.dir, s.question, "--unset", "kind"]);
    assert.throws(
      () => zettel("julian", ["rule", s.dir, s.option]),
      /does not carry a live kind=question mark/,
    );
  } finally { rmSync(dirname(s.dir), { recursive: true, force: true }); }
});
