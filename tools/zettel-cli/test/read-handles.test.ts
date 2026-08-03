import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

// THE DOOR GATE. `zettel comment <dir> <block-handle> <text>` is the only way to OPEN a thread
// from the CLI, and until this slice no verb printed a block handle — so the argument it requires
// could not be obtained from the product at all. The front page told the reader to "open threads
// in the editor"; the shipped editor (tools/newsprint) has no comment surface, so that instruction
// named a door that does not exist. The milestone's own acceptance walk — init, edit, mention one
// agent in a thread, converge — was therefore unreachable without hand-decoding txn JSON.
//
// What is gated here is not the SHAPE of the output. A shape assertion ("lines start with
// \d+\.[A-Za-z0-9_-]+") passes for a handle that is well-formed and wrong, which is exactly the
// defect that shipped in help.ts once (`julian.12` — the two components INVERTED, well-formed
// enough to look copyable). So every handle the command prints is EXECUTED: fed back to
// `zettel comment` verbatim, with the thread it creates read back out of the record. And the gate
// is parameterised over whatever the command prints, so a format change cannot silently pass it —
// it either still yields handles that comment accepts, or it goes red.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const SEAT = "julian";

// XDG_CONFIG_HOME inside the fixture: `zettel init` writes the chosen seat to per-user config, and
// a test that writes into the developer's real ~/.config is a test that changes the machine.
const ROOT = mkdtempSync(join(tmpdir(), "zettel-read-handles-"));
const ENV = { ...process.env, ZETTEL_AGENT: SEAT, XDG_CONFIG_HOME: join(ROOT, "config"), ZETTEL_NO_BROWSER: "1" };

const zettel = (args: string[], env: NodeJS.ProcessEnv = ENV): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: ROOT, env, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const capture = (args: string[], env: NodeJS.ProcessEnv = ENV): { status: number | null; stdout: string; stderr: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], { cwd: ROOT, env, encoding: "utf8" });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "" };
};

const txnCount = (dir: string): number =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((f) => String(f).endsWith(".json")).length;

// A handle is `<counter>.<base64url(agent)>` (ADR 014 / serializePositionId). READ OUT OF THE
// OUTPUT rather than derived from the record: what is on trial is whether a reader can lift a
// token off the screen and paste it, so the gate must lift it off the screen the same way.
const HANDLE = /^(\d+\.[A-Za-z0-9_-]+)(?:\s|$)/;

interface Row { readonly handle: string | null; readonly rest: string }
const rowsOf = (out: string): Row[] =>
  out.split("\n").filter((l) => l.length > 0).map((line) => {
    const m = HANDLE.exec(line);
    return m ? { handle: m[1]!, rest: line.slice(m[1]!.length).trim() } : { handle: null, rest: line.trim() };
  });

// ---- the fixture -----------------------------------------------------------
//
// init leaves ONE deliberately-empty birth block (init.ts: the doc must be mountable as an empty
// paragraph), then two appends add blocks that have text. So this record holds both cases the
// output has to distinguish, which is what every `init`'d record holds.
const RECORD = join(ROOT, "thesis.zettel");
const FRESH = join(ROOT, "fresh.zettel");
const built = (() => {
  zettel(["init", RECORD]);
  zettel(["append", RECORD, "The argument begins **here**."]);
  zettel(["append", RECORD, "And it continues in a second block."]);
  zettel(["init", FRESH]);
  return true;
})();
assert.ok(built);

// ---- gate 1: every printed handle is one `comment` accepts ------------------

test("every non-empty handle 'read --handles' prints opens a thread on the block shown beside it", () => {
  const rows = rowsOf(zettel(["read", RECORD, "--handles"]));
  const withHandles = rows.filter((r) => r.handle !== null && r.rest.length > 0);
  assert.ok(
    withHandles.length >= 2,
    `--handles printed no usable handle for a record with two appended blocks — the door is still shut:\n${rows.map((r) => JSON.stringify(r)).join("\n")}`,
  );

  for (const row of withHandles) {
    // Pasted VERBATIM. No stripping of brackets, no lowercasing, no re-encoding: if the reader
    // has to transform what they see, the output is not a handle, it is a description of one.
    const out = zettel(["comment", RECORD, row.handle!, `re: ${row.rest}`]);
    const thread = out.match(/thread (\S+)/)?.[1];
    assert.ok(thread, `comment accepted ${row.handle} but printed no thread handle: ${out}`);

    // Exit 0 is not proof. The thread must be IN the record, anchored to the block whose text sat
    // on that row — which is the half a shape assertion can never see: a well-formed handle for
    // the WRONG block passes every regex and anchors the conversation to the wrong prose.
    const comments = zettel(["read", RECORD, "--comments"]);
    assert.ok(
      comments.includes(`“${row.rest}”  thread=${thread}`),
      `the thread opened from ${row.handle} is not anchored to the text printed beside it (${JSON.stringify(row.rest)}):\n${comments}`,
    );
  }
});

// ---- gate 2: the empty block ------------------------------------------------
//
// A freshly-init'd record's only block is empty, and `comment` REFUSES an empty block — correct
// behaviour, and the first thing a stranger meets. The handle itself is still a real block marker:
// read prints it, and the write verb owns the refusal.

test("a block with no text still prints its marker handle", () => {
  const r = capture(["read", FRESH, "--handles"]);
  assert.equal(r.status, 0, `read --handles failed on a fresh record: ${r.stderr}`);
  const rows = rowsOf(r.stdout);
  assert.equal(rows.length, 1);
  assert.match(rows[0]!.handle ?? "", /^\d+\.[A-Za-z0-9_-]+$/);
  assert.equal(rows[0]!.rest, "");
  assert.equal(r.stderr, "");
});

test("comment refuses the empty block handle that read --handles prints", () => {
  const rows = rowsOf(capture(["read", FRESH, "--handles"]).stdout);
  const handle = rows[0]!.handle;
  assert.ok(handle, `fresh record should print its empty block handle:\n${rows.map((r) => r.rest).join("\n")}`);

  const r = capture(["comment", FRESH, handle, "anything"]);
  assert.notEqual(r.status, 0, "comment must still refuse an empty block");
  assert.match(r.stderr, /cannot comment an empty block/);
});

// ---- gate 3: read stays a read ----------------------------------------------

test("--handles needs no identity and writes nothing", () => {
  const before = txnCount(RECORD);
  const env: NodeJS.ProcessEnv = { ...process.env, XDG_CONFIG_HOME: join(ROOT, "no-config") };
  delete env["ZETTEL_AGENT"];
  // From a cwd with no .git above it, so nothing can be derived either — a read that quietly
  // required an identity would be a read only some sessions can perform.
  const nowhere = mkdtempSync(join(tmpdir(), "zettel-nowhere-"));
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "read", RECORD, "--handles"], {
    cwd: nowhere, env, encoding: "utf8",
  });
  assert.equal(r.status, 0, `an unnamed session must be able to read handles:\n${r.stderr}`);
  assert.ok(rowsOf(r.stdout ?? "").some((x) => x.handle !== null), `handles must print without an identity:\n${r.stdout}`);
  assert.equal(txnCount(RECORD), before, "read must not write");
});

// ---- gate 4: it composes with the column read already had -------------------

test("--handles and --authors stack, and --authors alone still prints no handle", () => {
  const both = zettel(["read", RECORD, "--handles", "--authors"]).split("\n").filter((l) => l);
  assert.ok(both.some((l) => HANDLE.test(l) && l.includes(`[${SEAT}]`)), `--handles --authors must show both columns:\n${both.join("\n")}`);

  const authorsOnly = zettel(["read", RECORD, "--authors"]);
  for (const line of authorsOnly.split("\n").filter((l) => l)) {
    assert.ok(!HANDLE.test(line), `--authors alone must keep its existing shape:\n${authorsOnly}`);
    assert.match(line, /^\[/, `--authors prefixes each line with [agent]:\n${authorsOnly}`);
  }
});
