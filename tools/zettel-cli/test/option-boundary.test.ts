import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { serializePositionId } from "@zettel/model";
import { CLI_OPTIONS } from "../src/args.ts";

// THE CLASS: a write verb that exits 0 without writing, or writes something the caller did not
// type. An agent trusts exit codes, so a silent no-op teaches it FALSE SUCCESS — the worst
// available outcome for an append-only record, where the only repair is noticing.
//
// Two instances were measured in this repo, both from one mistake — scanning for options in a
// region the caller had filled with data:
//
//   zettel append <rec> "-h"
//     → printed a help page, exited 0, wrote nothing
//   zettel append <rec> the value was --butler http://x.invalid:1 in the middle
//     → wrote "the value was in the middle"
//
// This CLI's content is very often prose ABOUT command lines, so a flag-looking word inside it
// is the common case here, not the exotic one. These are the gates for the class, not for either
// instance.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const SEAT = "cc/boundary-test";

const home = (): string => mkdtempSync(join(tmpdir(), "zettel-boundary-"));

const env = (cwd: string): NodeJS.ProcessEnv => ({
  ...process.env,
  ZETTEL_AGENT: "",
  XDG_CONFIG_HOME: join(cwd, "xdg"), // never the developer's real config
});

const cli = (args: string[], cwd: string): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, encoding: "utf8", env: env(cwd), stdio: ["ignore", "pipe", "pipe"],
  });

/** Exit code AND streams — the pairing with the record is what the class is about. */
const runCli = (args: string[], cwd: string): { code: number; out: string; err: string } => {
  const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd, encoding: "utf8", env: env(cwd), stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: r.status ?? -1, out: r.stdout ?? "", err: r.stderr ?? "" };
};

const txnCount = (rec: string): number =>
  (readdirSync(join(rec, "txns"), { recursive: true }) as string[]).filter((f) => String(f).endsWith(".json")).length;

const seeded = (): { h: string; rec: string } => {
  const h = home();
  const rec = join(h, "r.zettel");
  cli(["--agent", SEAT, "init", rec], h);
  return { h, rec };
};

/** The record's reading, as lines, so a claim of "verbatim" is checked against the DOCUMENT. */
const lines = (rec: string, h: string): string[] => cli(["read", rec], h).split("\n");

// ---- GATE 1: `--`, and where it is (and is not) a sentinel ----------------
//
// `--` ends option parsing WHILE OPTION PARSING IS STILL HAPPENING, and nowhere else. Anywhere
// inside a verb's free text it is ordinary content, because that region is not option-scanned at
// all — there is nothing there for a sentinel to end.
//
// This is not pedantry about POSIX. `--` is ordinary prose in exactly this tool's content: a
// document about a command line, an em-dash typed as `--`, a quoted line of shell. Swallowing it
// is the round-4 class again — content silently altered, exit 0, caller told it succeeded.
//
// AMENDMENT, recorded because it changes a gate an earlier round specified: round 4 asserted
// that `zettel append <dir> -- "prose"` writes `prose` without the `--`. That no longer holds,
// and cannot: by the time that `--` is read, option parsing has already stopped at <dir>, so the
// token is inside the data region and belongs to the caller. The sentinel keeps its real job —
// protecting a POSITIONAL that starts with a dash — which is what the control below pins.

test("`--` in the OPTION region ends option parsing and is consumed", () => {
  const h = home();
  try {
    // The sentinel's actual purpose: a record directory whose name starts with a dash is
    // otherwise unreachable, because the parser would read it as an option and refuse.
    const weird = "-weird.zettel";
    cli(["--agent", SEAT, "init", "--", weird], h);
    cli(["--agent", SEAT, "append", "--", weird, "reached through the sentinel"], h);

    const got = cli(["read", "--", weird], h).split("\n");
    assert.ok(got.includes("reached through the sentinel"),
      `the text must arrive with no -- of its own, got:\n${got.join("\n")}`);
    assert.ok(!got.some((l) => l.includes("--")), `the sentinel must be consumed: ${got.join(" | ")}`);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("without the sentinel, a dash-leading positional is refused — and the error names the escape", () => {
  const h = home();
  try {
    const r = runCli(["--agent", SEAT, "init", "-weird.zettel"], h);
    assert.notEqual(r.code, 0);
    // The MESSAGE line, not the whole of stderr: the usage page printed after it is full of
    // `--`, so matching against everything would pass without the escape ever being mentioned.
    const message = r.err.split("\n").find((l) => l.startsWith("zettel:")) ?? "";
    assert.match(message, /unknown option -weird\.zettel/);
    assert.match(message, /put -- before it/, "the refusal must point at the escape, or it is a dead end");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// The three cases measured against 0598ada, where the sentinel was honoured inside the data
// region too and silently ate a `--` the caller had typed as content.
for (const [name, words, want] of [
  ["mid-prose, before a quoted phrase", ["use", "--", "before your text"], "use -- before your text"],
  ["between two ordinary words", ["hello", "--", "world"], "hello -- world"],
  ["as the entire text", ["--"], "--"],
] as [string, string[], string][]) {
  test(`\`--\` ${name} is CONTENT: it reaches the record verbatim`, () => {
    const { h, rec } = seeded();
    try {
      const out = cli(["--agent", SEAT, "append", rec, ...words], h);
      assert.match(out, /^appended /m, `must write, got: ${out}`);
      assert.ok(lines(rec, h).includes(want),
        `wanted ${JSON.stringify(want)}, got:\n${lines(rec, h).join("\n")}`);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
}

// Round 4's original case, re-aimed by the amendment above: the prose still arrives verbatim,
// and the `--` the caller typed is part of it.
test("a whole line of flag spellings behind a caller-typed `--` arrives verbatim", () => {
  const { h, rec } = seeded();
  const want = "-- -h and --help are flags";
  try {
    cli(["--agent", SEAT, "append", rec, "--", "-h and --help are flags"], h);
    assert.ok(lines(rec, h).includes(want), `wanted ${JSON.stringify(want)}, got:\n${lines(rec, h).join("\n")}`);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- GATE 2: every option name, as prose, survives -------------------------
//
// Parameterised over the REAL option list (CLI_OPTIONS, the same object index.ts dispatches on)
// rather than a hand-picked name or two. A newly added option is covered by this gate the moment
// it is declared — it cannot quietly escape by nobody remembering to extend an array here.

const VALUE_OPTS = CLI_OPTIONS.value;
const BOOLEAN_OPTS = CLI_OPTIONS.boolean;

assert.ok(VALUE_OPTS.length > 0 && BOOLEAN_OPTS.length > 0, "the fixture must read a non-empty option list");

for (const name of VALUE_OPTS) {
  // Word-split, and followed by a plausible VALUE — the shape that used to eat two tokens.
  test(`prose containing --${name} and a following word survives into the record verbatim`, () => {
    const { h, rec } = seeded();
    const words = ["the", "value", "was", `--${name}`, "http://x.invalid:1", "in", "the", "middle"];
    try {
      cli(["--agent", SEAT, "append", rec, ...words], h);
      const want = words.join(" ");
      assert.ok(lines(rec, h).includes(want), `wanted ${JSON.stringify(want)}, got:\n${lines(rec, h).join("\n")}`);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
}

for (const name of BOOLEAN_OPTS) {
  test(`prose containing --${name} survives into the record verbatim`, () => {
    const { h, rec } = seeded();
    const words = ["pass", `--${name}`, "when", "you", "mean", "it"];
    try {
      cli(["--agent", SEAT, "append", rec, ...words], h);
      const want = words.join(" ");
      assert.ok(lines(rec, h).includes(want), `wanted ${JSON.stringify(want)}, got:\n${lines(rec, h).join("\n")}`);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
}

// Round 1's cases, re-checked against the new mechanism: a whole line that IS the help spelling.
for (const line of ["-h", "--help"]) {
  test(`append still writes the literal text ${JSON.stringify(line)}`, () => {
    const { h, rec } = seeded();
    try {
      const out = cli(["--agent", SEAT, "append", rec, line], h);
      assert.match(out, /^appended /m, `must write, got: ${out}`);
      assert.ok(lines(rec, h).includes(line), `wanted ${JSON.stringify(line)}, got:\n${lines(rec, h).join("\n")}`);
    } finally {
      rmSync(h, { recursive: true, force: true });
    }
  });
}

// ---- GATE 3: the POSITIVE control ------------------------------------------
//
// Narrowing where options are legal must not stop options from being options. Without this,
// "fix it" and "delete option parsing" pass the same tests.

test("options still work where options are legal", () => {
  const h = home();
  const rec = join(h, "r.zettel");
  try {
    cli(["--agent", SEAT, "init", rec], h);
    cli(["--agent", SEAT, "append", rec, "the argument begins here"], h);

    // Trailing booleans on a fixed-arity verb: no free-text region, so options stay legal to the end.
    assert.match(cli(["read", rec, "--authors"], h), /\[cc\/boundary-test\]/);
    assert.match(cli(["read", rec, "--comments"], h), /--- comments ---/);
    assert.match(cli(["read", rec, "--comments", "--show-deleted"], h), /--- comments ---/);

    // A value option BEFORE the verb, and between the verb and the dir: both are option position.
    assert.match(cli(["--agent", "cc/before-verb", "append", rec, "one"], h), /as cc\/before-verb/);
    assert.match(cli(["append", "--agent", "cc/mid", rec, "two"], h), /as cc\/mid/);
    assert.match(cli(["append", `--agent=cc/eq`, rec, "three"], h), /as cc\/eq/);

    // The documented form for a free-text verb: options precede the text.
    const handle = findHandle(rec);
    const commented = cli(["--agent", SEAT, "comment", rec, handle, "is this right?"], h);
    const thread = commented.match(/thread (\S+)/)?.[1];
    assert.ok(thread, `expected a thread handle in: ${commented}`);
    assert.match(cli(["--agent", SEAT, "reply", rec, thread!, "agreed"], h), /replied to/);

    // summon takes no free text, so --as stays an option wherever it sits.
    const summoned = cli(["--agent", SEAT, "summon", rec, thread!, "--as", "cc/named-guest"], h);
    assert.match(summoned, /^ZETTEL_AGENT=cc\/named-guest /);
    assert.doesNotMatch(summoned, /--as/, "the --as option must not survive into the pointer as data");

    // react's --off, trailing.
    assert.match(cli(["--agent", SEAT, "react", rec, thread!, thread!, "👍"], h), /^reacted 👍/m);
    assert.match(cli(["--agent", SEAT, "react", rec, thread!, thread!, "👍", "--off"], h), /^unreacted 👍/m);
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

test("an unknown option is refused, not silently dropped", () => {
  const { h, rec } = seeded();
  try {
    const before = txnCount(rec);
    const r = runCli(["--agent", SEAT, "--butlr", "http://x.invalid:1", "append", rec, "hello"], h);
    assert.notEqual(r.code, 0, "a misspelled option must not succeed");
    assert.match(r.err, /unknown option --butlr/);
    assert.equal(txnCount(rec), before, "and it must not write");
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// ---- GATE 4: exit code and record contents, together -----------------------
//
// THE CLASS ITSELF. An exit-code-only assertion would miss it, and a contents-only assertion
// would too: the defect is precisely the DISAGREEMENT between them.

test("no write verb ever exits 0 without writing, or writes after a non-zero exit", () => {
  const { h, rec } = seeded();
  try {
    const cases: { name: string; args: string[] }[] = [
      { name: "append -h", args: ["append", rec, "-h"] },
      { name: "append --help", args: ["append", rec, "--help"] },
      { name: "append -- <prose>", args: ["append", rec, "--", "-h and --help"] },
      { name: "append prose with --butler", args: ["append", rec, "a", "--butler", "b", "c"] },
      { name: "append ordinary", args: ["append", rec, "an ordinary line"] },
      { name: "append with no text at all", args: ["append", rec] },
      { name: "append with only whitespace", args: ["append", rec, "   "] },
      { name: "append to a nonexistent record", args: ["append", join(h, "nope.zettel"), "x"] },
      { name: "append with an unknown option", args: ["--nope", "append", rec, "x"] },
    ];

    for (const c of cases) {
      const before = txnCount(rec);
      const r = runCli(["--agent", SEAT, ...c.args], h);
      const after = txnCount(rec);
      const wrote = after > before;

      assert.equal(
        r.code === 0, wrote,
        `${c.name}: exit ${r.code} but ${wrote ? "DID" : "did NOT"} write ` +
        `(${before} → ${after} txns).\nstdout: ${r.out}\nstderr: ${r.err}`,
      );
      // A success must also SAY it wrote, and a failure must say why on stderr.
      if (r.code === 0) assert.match(r.out, /^appended /m, `${c.name}: a silent success is the defect`);
      else assert.notEqual(r.err.trim(), "", `${c.name}: a failure must explain itself`);
    }
  } finally {
    rmSync(h, { recursive: true, force: true });
  }
});

// A block handle with TEXT in it (not init's deliberately-empty birth marker), read back out of
// the record's own txn files.
function findHandle(rec: string): string {
  const dir = join(rec, "txns");
  const walk = (d: string): string[] =>
    readdirSync(d, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? walk(join(d, e.name)) : e.name.endsWith(".json") ? [join(d, e.name)] : []);
  let best: string | undefined;
  for (const f of walk(dir)) {
    const envelope = JSON.parse(readFileSync(f, "utf8"));
    for (const op of envelope.ops ?? []) {
      const content = op?.insert?.content ?? [];
      for (let i = 0; i < content.length; i++) {
        const run = content[i];
        if (run?.kind !== "marker" || !run?.id) continue;
        const next = content[i + 1];
        if (next && next.kind !== "marker") best = serializePositionId(run.id);
      }
    }
  }
  if (!best) throw new Error(`no block with text found in ${rec}`);
  return best;
}
