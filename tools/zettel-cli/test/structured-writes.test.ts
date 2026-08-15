import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { addMark, authorship, doc, inlineObject, island, marker, materialize, pid, serialize, text, tx } from "@zettel/model";
import { Client } from "../../collab-proto/src/client-core.ts";
import { txnFromJson } from "../../collab-proto/src/txn-io.ts";
import { readDir, writeTxn } from "../src/doc-io.ts";
import { bodyReadings } from "../src/reading.ts";
import { appendPlacement, currentReading, quotedTarget, resolveReading, spanToken, tokenTarget } from "../src/structured-writes.ts";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const env = (root: string, seat = "agent/editor"): NodeJS.ProcessEnv => ({
  ...process.env,
  XDG_CONFIG_HOME: join(root, "config"),
  ZETTEL_AGENT: seat,
  ZETTEL_NO_BROWSER: "1",
});

const run = (root: string, args: string[], seat?: string): string => execFileSync(
  "node", ["--import", TSX_LOADER, CLI_ENTRY, ...args],
  { cwd: root, env: env(root, seat), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] },
);

const capture = (root: string, args: string[], seat?: string) => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root, env: env(root, seat), encoding: "utf8",
  });
  return { status: result.status, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

const txnNames = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[])
    .map(String)
    .filter((name) => name.endsWith(".json"))
    .sort();

const rows = (root: string, dir: string): Array<Record<string, string>> =>
  run(root, ["read", dir, "--handles", "--json"])
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, string>);

const rowFor = (root: string, dir: string, text: string): Record<string, string> => {
  const row = rows(root, dir).find((candidate) => candidate["text"] === text);
  assert.ok(row, `missing JSON reading for ${JSON.stringify(text)}`);
  return row!;
};

const fixture = (text: string): { root: string; dir: string; row: Record<string, string> } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-structured-writes-"));
  const dir = join(root, "record.zettel");
  run(root, ["init", dir], "julian");
  run(root, ["append", dir, text], "julian");
  return { root, dir, row: rowFor(root, dir, text) };
};

test("JSON block readings carry one frozen reading token", () => {
  const { root, dir } = fixture("alpha");
  try {
    run(root, ["append", dir, "beta"], "julian");
    const all = rows(root, dir);
    const readings = new Set(all.map((row) => row["reading"]));
    assert.equal(readings.size, 1);
    assert.match([...readings][0]!, /^r1:\d+:[a-f0-9]{64}$/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("surgical revise mints only the changed character and preserves neighbouring attribution", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    const before = txnNames(dir).length;
    const out = run(root, [
      "revise", "-m", "correct the casing", "--reading", row["reading"]!, "--old", "beta", "--new", "bEta",
      dir, row["handle"]!,
    ]);
    assert.match(out, /^revised span s1\./);
    assert.match(out, /replaced bytes follow:\nbeta$/);
    assert.equal(txnNames(dir).length, before + 1);

    const { baseJson, txns } = readDir(dir);
    const editFile = txns.find((file) => file.name.startsWith("agent/editor."));
    assert.ok(editFile);
    const env = txnFromJson(editFile!.json);
    assert.equal(env.meta.message, "correct the casing");
    assert.equal(env.ops.length, 1);
    const op = env.ops[0];
    assert.equal(op?.op, "splice");
    if (op?.op !== "splice") throw new Error("expected splice");
    assert.equal(op.deleteIds.length, 1);
    assert.equal(op.insert?.content[0]?.kind, "text");
    assert.equal(op.insert?.content[0]?.kind === "text" ? op.insert.content[0].text : "", "E");

    const doc = new Client("reader", baseJson, txns).doc;
    const text = materialize(doc);
    assert.match(text, /alpha bEta gamma/);
    const alphaAt = text.indexOf("alpha");
    const editAt = text.indexOf("E");
    assert.deepEqual(authorship(doc, alphaAt, alphaAt + 5), [{ from: alphaAt, to: alphaAt + 5, agent: "julian" }]);
    assert.deepEqual(authorship(doc, editAt, editAt + 1), [{ from: editAt, to: editAt + 1, agent: "agent/editor" }]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("surgical revise reports comment anchors damaged by the revision", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    const comment = run(root, ["comment", dir, row["handle"]!, "keep this context"], "julian");
    const thread = /thread (\d+\.[A-Za-z0-9_-]+)/.exec(comment)?.[1];
    assert.ok(thread !== undefined, `comment receipt must name its thread:\n${comment}`);

    const out = run(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ]);

    assert.match(out, /anchor impact: removed text 1 thread was anchored to/);
    assert.match(out, new RegExp(`thread=${thread}`));
    assert.match(out, /"alpha beta gamma".*partially removed/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a stale named edit merges with concurrent text, while --require-fresh names the peer and refuses", () => {
  for (const requireFresh of [false, true]) {
    const { root, dir, row } = fixture("alpha beta omega");
    try {
      const { baseJson, txns } = readDir(dir);
      const peer = new Client("peer/writer", baseJson, txns);
      const block = bodyReadings(peer.doc).find((candidate) => candidate.handle === row["handle"])!;
      writeTxn(dir, peer.insertText(block.from + "alpha be".length, "X", "test", 10));
      const before = txnNames(dir).length;
      const args = [
        "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
        ...(requireFresh ? ["--require-fresh"] : []), dir, row["handle"]!,
      ];
      if (requireFresh) {
        const result = capture(root, args);
        assert.notEqual(result.status, 0);
        assert.match(result.stderr, /touched since .* by peer\/writer/);
        assert.equal(txnNames(dir).length, before);
      } else {
        run(root, args);
        const reading = run(root, ["read", dir]);
        assert.match(reading, /BETA/);
        assert.match(reading, /X/);
        assert.equal(txnNames(dir).length, before + 1);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("a partial-overlap merge reports the bytes live at write time", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    run(root, [
      "revise", "--reading", row["reading"]!, "--old", "bet", "--new", "B",
      dir, row["handle"]!,
    ], "peer/writer");
    assert.match(run(root, ["read", dir]), /alpha Ba gamma/);

    const out = run(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ]);
    assert.match(out, /replaced bytes follow:\nBa$/);
    assert.match(run(root, ["read", dir]), /alpha BETAB gamma/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--require-fresh sees overlapping mark-only work", () => {
  const { root, dir, row } = fixture("alpha beta omega");
  try {
    const { baseJson, txns } = readDir(dir);
    const peer = new Client("peer/writer", baseJson, txns);
    const block = bodyReadings(peer.doc).find((candidate) => candidate.handle === row["handle"])!;
    writeTxn(dir, peer.edit((current, alloc) => tx(
      { origin: "format", agent: "peer/writer" },
      addMark(current, block.from + 6, block.from + 10, "bold", alloc.alloc(1)[0]!, true),
    ), "test", 10));

    const before = txnNames(dir).length;
    const result = capture(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA", "--require-fresh",
      dir, row["handle"]!,
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /touched since .* by peer\/writer/);
    assert.equal(txnNames(dir).length, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("duplicate refusal mints usable spans and a retry changes only the chosen occurrence", () => {
  const { root, dir, row } = fixture("one beta two beta three");
  try {
    const before = txnNames(dir).length;
    const refused = capture(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /occurs 2 times/);
    const spans = [...refused.stderr.matchAll(/span=(s1\.[A-Za-z0-9_-]+)/g)].map((match) => match[1]!);
    assert.equal(spans.length, 2);
    assert.equal(txnNames(dir).length, before, "a refusal must write nothing");

    run(root, ["revise", "--at", spans[1]!, "--new", "BETA", dir]);
    assert.match(run(root, ["read", dir]), /one beta two BETA three/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("repeating the identical named request reports already applied and writes nothing", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    const args = [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ];
    run(root, args);
    const afterFirst = txnNames(dir).length;
    const second = run(root, args);
    assert.match(second, /^already applied span /);
    assert.equal(txnNames(dir).length, afterFirst);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("--require-fresh refuses even when a peer already landed the identical edit", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    const baseArgs = [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ];
    run(root, baseArgs, "peer/writer");
    const before = txnNames(dir).length;
    const result = capture(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA", "--require-fresh",
      dir, row["handle"]!,
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /touched since .* by peer\/writer/);
    assert.equal(txnNames(dir).length, before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a stale revise refuses when its entire named span was deleted", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    run(root, ["remove", dir, row["handle"]!], "peer/writer");
    const before = txnNames(dir).length;
    const result = capture(root, [
      "revise", "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
      dir, row["handle"]!,
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /named span .* no longer live|fully deleted/);
    assert.equal(txnNames(dir).length, before);
    assert.doesNotMatch(run(root, ["read", dir]), /BETA/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("surgical flags after the revise handle refuse instead of becoming replacement prose", () => {
  const { root, dir, row } = fixture("alpha beta gamma");
  try {
    const before = txnNames(dir).length;
    const result = capture(root, [
      "revise", dir, row["handle"]!, "--reading", row["reading"]!, "--old", "beta", "--new", "BETA",
    ]);
    assert.notEqual(result.status, 0);
    assert.match(result.stderr, /options must precede .*dir|move .* before/);
    assert.equal(txnNames(dir).length, before);
    assert.match(run(root, ["read", dir]), /alpha beta gamma/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("append placement respects headings, --before, and complete container subtrees", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-structured-placement-"));
  const dir = join(root, "record.zettel");
  try {
    run(root, ["init", dir], "julian");
    run(root, ["append", dir, "# Title\n\n- parent\n  - child\n\nAfter"], "julian");
    const beforeRows = rows(root, dir);
    const title = beforeRows.find((row) => row["text"] === "Title");
    const list = beforeRows.find((row) => row["blockType"] === "list" && row["text"] === "");
    const after = beforeRows.find((row) => row["text"] === "After");
    assert.ok(title, `missing title:\n${JSON.stringify(beforeRows, null, 2)}`);
    assert.ok(list, `missing list container:\n${JSON.stringify(beforeRows, null, 2)}`);
    assert.ok(after, `missing trailing paragraph:\n${JSON.stringify(beforeRows, null, 2)}`);

    run(root, ["append", "--after", title!["handle"]!, dir, "Opening"], "agent/editor");
    run(root, ["append", "--after", list!["handle"]!, dir, "Inserted"], "agent/editor");
    run(root, ["append", "--before", after!["handle"]!, dir, "Before after"], "agent/editor");
    const afterRows = rows(root, dir);
    const labels = afterRows.map((row) => row["text"]);
    assert.equal(labels.indexOf("Opening"), labels.indexOf("Title") + 1, labels.join(" | "));
    assert.ok(labels.indexOf("Inserted") > labels.indexOf("child"), labels.join(" | "));
    assert.equal(labels.indexOf("Before after"), labels.indexOf("After") - 1, labels.join(" | "));

    const { baseJson, txns } = readDir(dir);
    const readings = bodyReadings(new Client("reader", baseJson, txns).doc);
    const target = readings.find((candidate) => candidate.handle === list!["handle"])!;
    const inserted = readings.find((candidate) => candidate.text === "Inserted")!;
    assert.deepEqual(inserted.parent, target.parent, "placement must mint a sibling, not a child");

    const beforeRefusal = txnNames(dir).length;
    const refused = capture(root, [
      "append", "--before", title!["handle"]!, "--after", after!["handle"]!, dir, "Ambiguous",
    ]);
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /mutually exclusive/);
    assert.equal(txnNames(dir).length, beforeRefusal);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("append placement beside a list item refuses incompatible sibling content", () => {
  for (const placement of ["--before", "--after"]) {
    const root = mkdtempSync(join(tmpdir(), "zettel-structured-list-placement-"));
    const dir = join(root, "record.zettel");
    try {
      run(root, ["init", dir], "julian");
      run(root, ["append", dir, "- one\n- two\n\nTail"], "julian");
      const one = rowFor(root, dir, "one");
      const before = txnNames(dir).length;
      const result = capture(root, ["append", placement, one["handle"]!, dir, "MIDDLE"]);
      assert.notEqual(result.status, 0, `${placement} silently accepted invalid parentage`);
      assert.match(result.stderr, /cannot contain|not a valid sibling/);
      assert.equal(txnNames(dir).length, before);
      assert.doesNotMatch(run(root, ["read", dir]), /MIDDLE/);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("append placement unwraps compatible markdown into list-item siblings", () => {
  const cases = [
    { placement: "--before", initial: "- one\n- two\n\nTail", inserted: "- MIDDLE", container: "list",
      expected: ["MIDDLE", "one", "two"] },
    { placement: "--after", initial: "- one\n- two\n\nTail", inserted: "- MIDDLE", container: "list",
      expected: ["one", "MIDDLE", "two"] },
    { placement: "--after", initial: "1. one\n2. two\n\nTail", inserted: "1. MIDDLE", container: "ordered-list",
      expected: ["one", "MIDDLE", "two"] },
  ] as const;
  for (const { placement, initial, inserted: insertedMarkdown, container, expected } of cases) {
    const root = mkdtempSync(join(tmpdir(), "zettel-structured-list-sibling-"));
    const dir = join(root, "record.zettel");
    try {
      run(root, ["init", dir], "julian");
      run(root, ["append", dir, initial], "julian");
      const one = rowFor(root, dir, "one");
      run(root, ["append", placement, one["handle"]!, dir, insertedMarkdown]);

      const after = rows(root, dir);
      const items = after.filter((row) => row["blockType"] === "list-item");
      assert.deepEqual(items.map((row) => row["text"]), expected);

      const { baseJson, txns } = readDir(dir);
      const readings = bodyReadings(new Client("reader", baseJson, txns).doc);
      const target = readings.find((candidate) => candidate.handle === one["handle"])!;
      const inserted = readings.find((candidate) => candidate.text === "MIDDLE")!;
      assert.deepEqual(inserted.parent, target.parent, "the inserted item must share the target list");
      assert.equal(readings.filter((candidate) => candidate.blockType === container).length, 1,
        "placing one item must not nest or split the list container");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  }
});

test("structured writes refuse identity-less display placeholders and shadow parentage", () => {
  const objectDoc = doc(
    marker(pid("writer", 0), "paragraph"),
    text(pid("writer", 1), "before "),
    inlineObject(pid("writer", 8), "specimen"),
    text(pid("writer", 9), " after"),
  );
  const objectReading = currentReading(serialize(objectDoc), [], objectDoc);
  const objectBlock = bodyReadings(objectDoc)[0]!;
  assert.equal(objectBlock.textOnly, false);
  // The placeholder has no writable interior -- but it never made the prose around it
  // unwritable, and this assertion used to claim it did.
  assert.throws(
    () => quotedTarget(objectReading, objectBlock, "before \uFFFC after"),
    /spans an inline object or island/,
  );
  assert.equal(quotedTarget(objectReading, objectBlock, "after").oldText, "after");

  const deadList = pid("writer", 90);
  const shadowDoc = doc(
    marker(pid("writer", 100), "list-item", {}, deadList), text(pid("writer", 101), "stranded"),
    { ...marker(deadList, "ordered-list"), deleted: true },
  );
  const stranded = bodyReadings(shadowDoc)[0]!;
  assert.throws(
    // `dir` is only ever interpolated into a refusal message; this in-memory fixture doc has no
    // real directory, and the shadow-parentage refusal below fires before any door needs one.
    () => appendPlacement(shadowDoc, "unused", null, stranded.handle),
    /reading-only shadow/,
  );
});

test("frozen replay suppresses duplicate loader warnings", () => {
  const baseDoc = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "safe"));
  const hostile = {
    name: "hostile.0.json",
    json: JSON.stringify({
      tv: 0,
      agent: "hostile",
      range: "0",
      seq: 1,
      meta: { agent: "hostile", origin: "delete" },
      ops: [{ op: "splice", deleteIds: [{ agent: "seed", counter: 1 }] }],
    }),
  };
  const reading = currentReading(serialize(baseDoc), [hostile], baseDoc);
  const warnings: string[] = [];
  const original = console.warn;
  console.warn = (...args: unknown[]) => { warnings.push(args.map(String).join(" ")); };
  try {
    assert.doesNotThrow(() => resolveReading(serialize(baseDoc), [hostile], reading.token));
  } finally {
    console.warn = original;
  }
  assert.deepEqual(warnings, []);
});

test("-m stamps one-line claimed intent on CLI write transactions", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-structured-message-"));
  const dir = join(root, "record.zettel");
  try {
    run(root, ["init", "-m", "birth the record", dir], "julian");
    let ledger = readDir(dir).txns;
    assert.equal(txnFromJson(ledger[0]!.json).meta.message, "birth the record");

    const before = new Set(ledger.map((file) => file.name));
    run(root, ["append", "-m", "add the thesis", dir, "The thesis"], "julian");
    ledger = readDir(dir).txns;
    const appended = ledger.find((file) => !before.has(file.name))!;
    assert.equal(txnFromJson(appended.json).meta.message, "add the thesis");

    const row = rowFor(root, dir, "The thesis");
    const beforeComment = new Set(ledger.map((file) => file.name));
    run(root, ["comment", "-m", "ask for evidence", dir, row["handle"]!, "Evidence?"], "julian");
    const commentFiles = readDir(dir).txns.filter((file) => !beforeComment.has(file.name));
    assert.equal(commentFiles.length, 2);
    for (const file of commentFiles) assert.equal(txnFromJson(file.json).meta.message, "ask for evidence");

    const count = txnNames(dir).length;
    const refused = capture(root, ["append", "-m", "two\nlines", dir, "never lands"], "julian");
    assert.notEqual(refused.status, 0);
    assert.match(refused.stderr, /message is one line/);
    assert.equal(txnNames(dir).length, count);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("-m reaches every remaining record-writing CLI verb", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-structured-message-verbs-"));
  const dir = join(root, "record.zettel");
  const image = join(root, "pixel.png");
  const assertStamped = (message: string, args: string[]): string => {
    const before = new Set(readDir(dir).txns.map((file) => file.name));
    const out = run(root, [args[0]!, "-m", message, ...args.slice(1)], "agent/editor");
    const written = readDir(dir).txns.filter((file) => !before.has(file.name));
    assert.ok(written.length > 0, `${args[0]} wrote no transaction`);
    for (const file of written) {
      assert.equal(txnFromJson(file.json).meta.message, message, `${args[0]} did not stamp ${file.name}`);
    }
    return out;
  };

  try {
    run(root, ["init", dir], "julian");
    run(root, ["append", dir, "Original"], "julian");
    let row = rowFor(root, dir, "Original");

    assertStamped("replace the draft", ["revise", dir, row["handle"]!, "Revised"]);
    row = rowFor(root, dir, "Revised");

    run(root, ["append", dir, "Disposable"], "julian");
    const disposable = rowFor(root, dir, "Disposable");
    assertStamped("remove the placeholder", ["remove", dir, disposable["handle"]!]);

    writeFileSync(image, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    assertStamped("attach the diagram", ["image", dir, image, "diagram"]);

    const commentOut = run(root, ["comment", dir, row["handle"]!, "Question?"], "julian");
    const thread = commentOut.match(/thread (\S+)/)?.[1];
    assert.ok(thread, `comment did not print a thread handle: ${commentOut}`);

    assertStamped("answer the question", ["reply", dir, thread!, "First answer"]);
    assertStamped("acknowledge the assignment", ["answer", dir, thread!, "Working on it"]);
    assertStamped("endorse the thread", ["react", dir, thread!, thread!, "👍"]);
    assertStamped("close the discussion", ["resolve", dir, thread!]);
    assertStamped("withdraw the discussion", ["retract", dir, thread!]);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// ── EDITING PAST A PLACEHOLDER ────────────────────────────────────────────────────────────────
//
// An island DISPLAYS as a two-code-unit emoji and OCCUPIES one record position. Every one of
// these cases exists because those two numbers differ: quote text after an island and the naive
// `block.from + matchIndex` lands one position too far right, which is silent corruption rather
// than a refusal. The block itself was never the problem, and refusing it left both revise doors
// naming each other and neither one working.

test("a quoted edit before an island writes the positions it named", () => {
  const d = doc(
    marker(pid("w", 0), "paragraph"),
    text(pid("w", 1), "alpha bravo "),
    island(pid("w", 20), "comment-thread"),
    text(pid("w", 21), " charlie delta"),
  );
  const block = bodyReadings(d)[0]!;
  assert.equal(block.textOnly, false, "fixture must actually carry an island");
  const target = quotedTarget(currentReading(serialize(d), [], d), block, "bravo");
  assert.equal(materialize(d).slice(target.from, target.to), "bravo");
});

test("a quoted edit AFTER an island is not shifted by the placeholder's display width", () => {
  const d = doc(
    marker(pid("w", 0), "paragraph"),
    text(pid("w", 1), "alpha bravo "),
    island(pid("w", 20), "comment-thread"),
    text(pid("w", 21), " charlie delta"),
  );
  const block = bodyReadings(d)[0]!;
  // The whole point, stated as an inequality: display index != record offset once an island
  // is behind you. If these were equal the assertion below could pass for the wrong reason.
  assert.equal(block.text.indexOf("charlie"), 15);
  const target = quotedTarget(currentReading(serialize(d), [], d), block, "charlie");
  assert.equal(target.from - block.from, 14, "one position of drift per island crossed");
  assert.equal(materialize(d).slice(target.from, target.to), "charlie");
});

test("an edit that would swallow a placeholder refuses, naming the thread it would take with it", () => {
  const d = doc(
    marker(pid("w", 0), "paragraph"),
    text(pid("w", 1), "alpha "),
    island(pid("w", 20), "comment-thread"),
    text(pid("w", 21), " omega"),
  );
  const block = bodyReadings(d)[0]!;
  const reading = currentReading(serialize(d), [], d);
  for (const quoted of ["alpha \u{1F5E8} omega", "\u{1F5E8}", "a \u{1F5E8} o"]) {
    assert.throws(
      () => quotedTarget(reading, block, quoted),
      /spans an inline object or island[\s\S]*thread hanging off it/,
      `quoting ${JSON.stringify(quoted)} must refuse`,
    );
  }
  // ...and the refusal is about the SPAN, not the block: prose either side still resolves.
  assert.doesNotThrow(() => quotedTarget(reading, block, "alpha"));
  assert.doesNotThrow(() => quotedTarget(reading, block, "omega"));
});

test("a span token covering a placeholder refuses at the same rule as --old", () => {
  const d = doc(
    marker(pid("w", 0), "paragraph"),
    text(pid("w", 1), "alpha "),
    inlineObject(pid("w", 20), "specimen"),
    text(pid("w", 21), " omega"),
  );
  const baseJson = serialize(d);
  const block = bodyReadings(d)[0]!;
  const reading = currentReading(baseJson, [], d);
  const across = spanToken(reading.token, d, block.from, block.to);
  assert.throws(
    () => tokenTarget(baseJson, [], across, null),
    /spans an inline object or island/,
  );
  const safe = quotedTarget(reading, block, "omega").span;
  assert.equal(tokenTarget(baseJson, [], safe, null).oldText, "omega");
});
