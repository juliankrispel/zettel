import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { negotiateSeat } from "../src/seat.ts";
import { writeTxn } from "../src/doc-io.ts";

// EVERY DOOR, AND WHAT EACH ONE DOES WITH A NAME OUTSIDE THE GRAMMAR.
//
// The prompt normalizes and CONFIRMS. Everything else REFUSES, non-zero, printing the rule and
// the suggestion — because a silently-normalized seat in a non-interactive context is a name
// the caller did not choose, signing every transaction they ever write.

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

// Fixtures live in /tmp, which has no `.git` above it, so `deriveAgent` genuinely returns null
// and the chain under test is the one asserted. XDG_CONFIG_HOME points INSIDE the fixture, so
// no test can read or write the developer's real ~/.config/zettel.
const fixture = (): string => mkdtempSync(join(tmpdir(), "zettel-doors-"));

interface Run { status: number | null; stdout: string; stderr: string; both: string }

const cli = (args: string[], cwd: string, env: NodeJS.ProcessEnv = {}): Run => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(cwd, "xdg"), ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { status: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? "", both: `${r.stdout ?? ""}${r.stderr ?? ""}` };
};

// Every file under a directory, relative — the shape a "nothing escaped" assertion needs.
const treeOf = (dir: string): string[] => {
  const out: string[] = [];
  const walk = (d: string, prefix: string): void => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const rel = prefix ? `${prefix}/${e.name}` : e.name;
      if (e.isDirectory()) walk(join(d, e.name), rel);
      else out.push(rel);
    }
  };
  walk(dir, "");
  return out.sort();
};

// ---- GATE 2: --agent "Julian Krispel" refuses, with the suggestion ---------

test("--agent 'Julian Krispel' refuses with the grammar and the suggestion, and writes nothing", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    const r = cli(["init", rec, "--agent", "Julian Krispel"], d);
    assert.notEqual(r.status, 0, `must exit non-zero:\n${r.both}`);
    assert.match(r.stderr, /Julian Krispel/, `must quote what was rejected:\n${r.both}`);
    assert.match(r.stderr, /--agent/, `must name the door it came through:\n${r.both}`);
    assert.match(r.stderr, /one or two lowercase segments/, `must print the rule:\n${r.both}`);
    assert.match(r.stderr, /julian-krispel/, `must offer the normalized name:\n${r.both}`);
    // NEVER SILENTLY TRANSFORM: the suggestion is printed, not applied.
    assert.equal(existsSync(join(rec, "base.json")), false, "a refused seat must not birth a record");
    // ...and the name it suggested is one that actually works, so the refusal is actionable.
    const ok = cli(["init", rec, "--agent", "julian-krispel"], d);
    assert.equal(ok.status, 0, ok.both);
    assert.ok(treeOf(join(rec, "txns")).some((f) => f.startsWith("julian-krispel.")), treeOf(join(rec, "txns")).join(","));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("every write verb inherits the refusal, not just init", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
    const before = treeOf(rec);
    // `--agent` goes BEFORE the verb: append/comment/reply are free-TEXT verbs, so a trailing
    // `--agent` is content by design (args.ts's TEXT_AFTER), not an option.
    for (const args of [
      ["append", rec, "a line"],
      ["comment", rec, "julian:0", "a note"],
      ["reply", rec, "t1", "a reply"],
      ["resolve", rec, "t1"],
      ["react", rec, "t1", "t1:0", "👍"],
      ["retract", rec, "t1"],
      ["watch", rec],
    ]) {
      const r = cli(["--agent", "Julian Krispel", ...args], d);
      assert.notEqual(r.status, 0, `${args[0]} must refuse:\n${r.both}`);
      assert.match(r.stderr, /julian-krispel/, `${args[0]} must suggest:\n${r.both}`);
    }
    assert.deepEqual(treeOf(rec), before, "not one byte may have been written by a refused verb");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("watch requires a butler URL so the watched seat is mentionable", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
    const before = treeOf(rec);

    const r = cli(["--agent", "cc/codex", "watch", rec], d);
    assert.notEqual(r.status, 0, `watch without --butler must refuse:\n${r.both}`);
    assert.match(r.stderr, /requires --butler <url>/, r.both);
    assert.match(r.stderr, /cannot offer @cc\/codex as a mention target/, r.both);
    assert.deepEqual(treeOf(rec), before, "watch refusal must not write into the record");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// ---- GATE 3: ZETTEL_AGENT="../../evil" refuses, nothing outside the record --

test("ZETTEL_AGENT='../../evil' refuses and writes zero bytes outside the record dir", () => {
  const d = fixture();
  try {
    const rec = join(d, "nest", "r.zettel");
    mkdirSync(dirname(rec), { recursive: true });
    // A record that already exists, so the traversal has a live txns/ directory to escape from.
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);

    const outsideBefore = treeOf(d).filter((f) => !f.startsWith("nest/r.zettel/"));
    const insideBefore = treeOf(rec);

    for (const evil of ["../../evil", "..", "../escape", "/tmp/absolute"]) {
      const r = cli(["append", rec, "a line"], d, { ZETTEL_AGENT: evil });
      assert.notEqual(r.status, 0, `${evil} must refuse:\n${r.both}`);
      assert.match(r.stderr, /ZETTEL_AGENT/, `must name the door:\n${r.both}`);
      assert.match(r.stderr, /one or two lowercase segments/, `must print the rule:\n${r.both}`);
    }

    assert.deepEqual(treeOf(rec), insideBefore, "the record itself must be untouched");
    assert.deepEqual(
      treeOf(d).filter((f) => !f.startsWith("nest/r.zettel/")),
      outsideBefore,
      "ZERO BYTES may appear outside the record directory",
    );
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// The publish gate, asserted at the choke point itself rather than only through the CLI: a
// write verb added tomorrow that forgets every door check still cannot escape the directory.
test("writeTxn itself refuses a traversing name", () => {
  const d = fixture();
  try {
    mkdirSync(join(d, "rec", "txns"), { recursive: true });
    for (const name of ["../../evil.0-1.json", "../evil.0.json", "/abs.0.json", "Julian Krispel.0.json"]) {
      assert.throws(
        () => writeTxn(join(d, "rec"), { name, json: "{}" }),
        /refusing to write/,
        `writeTxn must refuse ${JSON.stringify(name)}`,
      );
    }
    assert.deepEqual(treeOf(join(d, "rec")), [], "nothing may have landed anywhere");
    assert.equal(existsSync(join(d, "evil.0-1.json")), false);
    assert.equal(existsSync(join(d, "rec", "evil.0.json")), false);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// ---- GATE 4: a hand-edited seats.json entry refuses rather than mints ------

test("a hand-edited bad seats.json entry refuses rather than mints", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
    const before = treeOf(rec);

    // The fourth door: nobody typed this today. A person edited the file months ago, or a
    // script wrote it, and it is read back as an identity with no refusal in between.
    const seatsFile = join(d, "xdg", "zettel", "seats.json");
    const store = JSON.parse(readFileSync(seatsFile, "utf8")) as Record<string, { seat: string; chosen: string }>;
    for (const k of Object.keys(store)) store[k] = { seat: "Julian Krispel", chosen: "2026-07-30" };
    writeFileSync(seatsFile, JSON.stringify(store, null, 2));

    const r = cli(["append", rec, "a line the record must never hear"], d);
    assert.notEqual(r.status, 0, `a bad stored seat must refuse:\n${r.both}`);
    assert.match(r.stderr, /seats\.json/, `must name the FILE, so it can be opened and fixed:\n${r.both}`);
    assert.match(r.stderr, /julian-krispel/, `must offer the name:\n${r.both}`);
    assert.deepEqual(treeOf(rec), before, "a refused stored seat must not have minted");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("`zettel seat <dir> <name>` refuses before storing, so nothing has to be un-stored", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
    const r = cli(["seat", rec, "Julian_Krispel"], d);
    assert.notEqual(r.status, 0, r.both);
    assert.match(r.stderr, /julian-krispel/, r.both);
    const store = JSON.parse(readFileSync(join(d, "xdg", "zettel", "seats.json"), "utf8")) as Record<string, { seat: string }>;
    for (const v of Object.values(store)) assert.equal(v.seat, "julian", "the stored seat must be unchanged");
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("`zettel summon --as` refuses a name it would otherwise hand to a future session", () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
    // The name is refused BEFORE the document is loaded, so the test needs no live thread —
    // an unusable seat is the caller's own error and wants no record to diagnose.
    const r = cli(["summon", rec, "t1", "--as", "Quiet Otter"], d);
    assert.notEqual(r.status, 0, r.both);
    assert.match(r.stderr, /--as/, r.both);
    assert.match(r.stderr, /quiet-otter/, r.both);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// ---- GATE 5: a legacy-seat record still loads, renders, and attributes -----

const LEGACY_SEAT = "Legacy_Agent/Session_1";

/**
 * Build a record the ordinary way, then RENAME its txn files to a seat outside the grammar and
 * rewrite the agent inside them — the shape a record written before the grammar existed has on
 * disk. Nothing here is a supported operation; it is a forged past, which is the point.
 */
const legacyRecord = (d: string): string => {
  const rec = join(d, "legacy.zettel");
  assert.equal(cli(["init", rec, "--agent", "julian"], d).status, 0);
  assert.equal(cli(["append", rec, "a line from before the grammar"], d).status, 0);
  const txns = join(rec, "txns");
  mkdirSync(join(txns, "Legacy_Agent"), { recursive: true });
  for (const f of readdirSync(txns).filter((f2) => f2.endsWith(".json"))) {
    const body = readFileSync(join(txns, f), "utf8").split('"julian"').join(`"${LEGACY_SEAT}"`);
    const range = /\.(\d+(?:-\d+)?)\.json$/.exec(f)![1]!;
    writeFileSync(join(txns, "Legacy_Agent", `Session_1.${range}.json`), body);
    rmSync(join(txns, f));
  }
  return rec;
};

// A PIN, not a new behaviour: this passed before the grammar existed and must go on passing
// forever. Validity is interpretation at read time, and we do not invalidate history — so if
// this ever goes red, the grammar has leaked onto a read path.
test("a legacy-seat record still loads, renders and attributes", () => {
  const d = fixture();
  try {
    const rec = legacyRecord(d);

    const read = cli(["read", rec], d);
    assert.equal(read.status, 0, `a legacy record must still LOAD:\n${read.both}`);
    assert.match(read.stdout, /a line from before the grammar/, `must still RENDER:\n${read.both}`);

    const authors = cli(["read", rec, "--authors"], d);
    assert.equal(authors.status, 0, authors.both);
    assert.match(authors.stdout, /Legacy_Agent\/Session_1/, `must still ATTRIBUTE:\n${authors.both}`);

    const stat = cli(["stat", rec], d);
    assert.equal(stat.status, 0, `stat must still work on a legacy record:\n${stat.both}`);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("...but MINTING into that record under the legacy seat is refused", () => {
  const d = fixture();
  try {
    const rec = legacyRecord(d);
    const before = treeOf(rec);
    const mint = cli(["append", rec, "a new line"], d, { ZETTEL_AGENT: LEGACY_SEAT });
    assert.notEqual(mint.status, 0, `minting under a legacy seat must refuse:\n${mint.both}`);
    assert.deepEqual(treeOf(rec), before, "the refusal must have written nothing");
    // ...and the record is entirely unharmed by the attempt: still readable, still attributed.
    assert.equal(cli(["read", rec], d).status, 0);
    assert.match(cli(["read", rec, "--authors"], d).stdout, /Legacy_Agent\/Session_1/);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

// ---- GATE 1, the CLI half: the prompt normalizes and CONFIRMS --------------

test("the prompt offers the normalized seat and takes yes for an answer", async () => {
  const asked: string[] = [];
  const said: string[] = [];
  const answers = ["Julian Krispel", ""]; // "" = the [Y/n] default
  const seat = await negotiateSeat(
    { ask: (q) => { asked.push(q); return Promise.resolve(answers.shift() ?? ""); }, say: (l) => said.push(l) },
    null,
  );
  assert.equal(seat, "julian-krispel");
  assert.match(asked[1]!, /julian-krispel/, "the person must SEE the name before it is permanent");
  assert.match(asked[1]!, /\[Y\/n\]/, "and be asked, not told");
  assert.ok(said.join("\n").includes("one or two lowercase segments"), "the rule is shown, so the next answer can be right");
});

test("the prompt asks nothing when the name already fits, and re-asks when the answer is no", async () => {
  const asked: string[] = [];
  const clean = await negotiateSeat({ ask: (q) => { asked.push(q); return Promise.resolve("julian"); }, say: () => {} }, null);
  assert.equal(clean, "julian");
  assert.equal(asked.length, 1, "confirming an unchanged name is noise, and noise stops being read");

  const answers = ["Julian Krispel", "n", "jk"];
  const after = await negotiateSeat({ ask: () => Promise.resolve(answers.shift() ?? ""), say: () => {} }, null);
  assert.equal(after, "jk", "declining the proposal must return to the name question, not accept it anyway");
});

// The prompt is TTY-ONLY by design, so the unit tests above drive `negotiateSeat` directly.
// This one drives the REAL `zettel init` through a REAL terminal — `script(1)` allocates a pty
// and forwards our stdin into it — because the whole slice exists for what a stranger sees at
// that prompt, and a prompt tested only through its injected seam is a prompt nobody has run.
//
// macOS-only: `script` takes `-q <file> <cmd...>` on BSD and `-qec "<cmd>" <file>` on
// util-linux, and a portable wrapper here would be more machinery than the gate is worth. On
// any other platform this skips and the injected-seam tests above carry the behaviour.
//
// THE SKIP IS LOUD ON PURPOSE. A gate that quietly does not run is how a Linux CI keeps a green
// suite while losing the strongest form of gate 1 — so the reason is spelled out in the skip
// message AND shouted on stderr, naming what is lost and what still covers it.
const PTY_SKIP = process.platform !== "darwin"
  ? `NOT RUN on ${process.platform}: this drives the real prompt through a pty, and script(1) ` +
    `takes '-q <file> <cmd...>' on BSD but '-qec "<cmd>" <file>' on util-linux. What is lost: ` +
    `the real terminal. What still covers it: the negotiateSeat tests above, which exercise the ` +
    `same normalize-and-confirm loop through injected I/O on every platform.`
  : false;
if (PTY_SKIP !== false) console.error(`\n!! seat-doors: the pty prompt gate is being SKIPPED — ${PTY_SKIP}\n`);

test("a stranger types 'Julian Krispel' at the real prompt and gets a working record", { skip: PTY_SKIP }, () => {
  const d = fixture();
  try {
    const rec = join(d, "r.zettel");
    // Delays let readline paint each question before the next answer arrives; the second
    // answer is a bare newline, i.e. the [Y/n] default.
    const feed = `{ sleep 0.4; printf 'Julian Krispel\\n'; sleep 0.6; printf '\\n'; sleep 0.6; }`;
    const cmd = `${feed} | script -q /dev/null node --import ${JSON.stringify(TSX_LOADER)} ${JSON.stringify(CLI_ENTRY)} init ${JSON.stringify(rec)}`;
    const r = spawnSync("/bin/sh", ["-c", cmd], {
      cwd: d,
      encoding: "utf8",
      env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(d, "xdg") },
    });
    const both = `${r.stdout ?? ""}${r.stderr ?? ""}`;
    assert.match(both, /Write as "julian-krispel"\?/, `the prompt must OFFER the name:\n${both}`);
    assert.match(both, /seat {8}: julian-krispel/, `and then write as it:\n${both}`);

    // The record exists, is attributed to the confirmed seat, and its txn file is one the
    // record server will accept — which is the whole point.
    const files = treeOf(join(rec, "txns"));
    assert.deepEqual(files, ["julian-krispel.0.json"], files.join(","));
    assert.match(cli(["read", rec, "--authors"], d).stdout, /julian-krispel/);
    // ...and the confirmed name was stored, so the next verb needs no flag.
    assert.equal(cli(["append", rec, "a line"], d).stdout.includes("as julian-krispel"), true);
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

test("the prompt's default is a name the prompt itself would accept", async () => {
  // `git config user.name` is a HUMAN name; the offered default must already be a seat.
  const seat = await negotiateSeat({ ask: () => Promise.resolve(""), say: () => {} }, "julian-krispel");
  assert.equal(seat, "julian-krispel");
});
