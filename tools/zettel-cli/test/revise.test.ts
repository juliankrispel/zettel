import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { authorship, materialize } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { cmdInit } from "../src/init.ts";
import { readDir } from "../src/doc-io.ts";
import { txnFromJson } from "@zettel/collaboration";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const env = (root: string, seat?: string): NodeJS.ProcessEnv => {
  const out: NodeJS.ProcessEnv = {
    ...process.env,
    XDG_CONFIG_HOME: join(root, "config"),
    ZETTEL_NO_BROWSER: "1",
  };
  if (seat === undefined) delete out["ZETTEL_AGENT"];
  else out["ZETTEL_AGENT"] = seat;
  return out;
};

const zettel = (root: string, args: string[], seat = "julian"): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root, env: env(root, seat), encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const txnCount = (dir: string): number =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[]).filter((f) => f.endsWith(".json")).length;

const HANDLE = /^(\d+\.[A-Za-z0-9_-]+)\s+(.*)$/;
const handleBeside = (out: string, text: string): string => {
  for (const line of out.split("\n")) {
    const m = HANDLE.exec(line);
    if (m && m[2] === text) return m[1]!;
  }
  throw new Error(`no handle printed beside ${JSON.stringify(text)}:\n${out}`);
};

test("revise resolves a block handle, edits in place, and no-ops without writing", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-cli-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "alpha beta gamma"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "alpha beta gamma");
    const before = txnCount(dir);

    const out = zettel(root, ["revise", dir, handle, "alpha BETA gamma!"], "advisor/cli");
    assert.match(out, new RegExp(`revised ${handle} as advisor/cli`));
    assert.match(out, /replaced:\nalpha beta gamma\n?$/);
    assert.equal(txnCount(dir), before + 1, "a real revision writes exactly one txn");
    assert.match(zettel(root, ["read", dir]), /alpha BETA gamma!/);
    assert.equal(
      handleBeside(zettel(root, ["read", dir, "--handles"]), "alpha BETA gamma!"),
      handle,
      "the block marker handle must survive the text revision",
    );

    const noOp = zettel(root, ["revise", dir, handle, "alpha BETA gamma!"], "advisor/cli");
    assert.match(noOp, new RegExp(`unchanged ${handle} as advisor/cli`));
    assert.equal(txnCount(dir), before + 1, "an unchanged revision must not write a txn");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise reports comment anchors damaged by the revision", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-anchor-impact-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "alpha beta gamma"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "alpha beta gamma");
    const comment = zettel(root, ["comment", dir, handle, "keep this context"]);
    const thread = /thread (\d+\.[A-Za-z0-9_-]+)/.exec(comment)?.[1];
    assert.ok(thread !== undefined, `comment receipt must name its thread:\n${comment}`);

    const out = zettel(root, ["revise", dir, handle, "alpha BETA gamma"], "advisor/cli");

    assert.match(out, /anchor impact: removed text 1 thread was anchored to/);
    assert.match(out, new RegExp(`thread=${thread}`));
    assert.match(out, /"alpha beta gamma".*partially removed/);

    const second = zettel(root, ["revise", dir, handle, "alpha BETA GAMMA"], "advisor/cli");
    assert.match(second, /anchor impact: removed text 1 thread was anchored to/);
    assert.match(second, new RegExp(`thread=${thread}`));
    assert.match(second, /partially removed/, "further damage to an already-partial anchor must still be reported");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise parses multiline markdown into real blocks and reports blast radius", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-structural-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "one paragraph"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "one paragraph");
    const comment = zettel(root, ["comment", dir, handle, "keep this context"]);
    const thread = /thread (\d+\.[A-Za-z0-9_-]+)/.exec(comment)?.[1];
    assert.ok(thread !== undefined, `comment receipt must name its thread:\n${comment}`);
    const before = txnCount(dir);

    const out = zettel(root, ["revise", dir, handle, "- alpha\n- beta\n- gamma"], "advisor/cli");
    assert.match(out, new RegExp(`revised ${handle} as advisor/cli`));
    assert.match(out, /blast radius: replaced 1 block with 3 blocks/);
    assert.match(out, new RegExp(`thread=${thread}.*removed`));
    assert.match(out, /replaced:\none paragraph\n?$/);
    assert.equal(txnCount(dir), before + 1, "a structural revision writes one txn");

    const handles = zettel(root, ["read", dir, "--handles"]);
    assert.match(handles, /- alpha/);
    assert.match(handles, /- beta/);
    assert.match(handles, /- gamma/);
    assert.notEqual(handleBeside(handles, "- alpha"), handle, "structural replacement tombstones the old block marker");

    const afterStructural = txnCount(dir);
    const stale = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "revise", dir, handle, "wrong place"], {
      cwd: root, env: env(root, "advisor/cli"), encoding: "utf8",
    });
    assert.notEqual(stale.status, 0);
    // `requireBodyBlock` now diagnoses through the shared resolver (src/handles.ts), whose
    // not-found wording is "no BLOCK <handle> in this record" rather than the bespoke
    // "block handle not found" this test used to pin.
    assert.match(stale.stderr, /no BLOCK .* in this record/);
    assert.equal(txnCount(dir), afterStructural, "a dead handle must refuse before writing");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise parses inline markdown while preserving the block marker handle", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-inline-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "plain text"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "plain text");

    zettel(root, ["revise", dir, handle, "plain **bold** [link](https://x.test)"], "advisor/cli");

    const afterHandles = zettel(root, ["read", dir, "--handles"]);
    assert.equal(handleBeside(afterHandles, "plain bold link"), handle);
    assert.match(zettel(root, ["read", dir, "--markdown"]), /plain \*\*bold\*\* \[link\]\(https:\/\/x\.test\)/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise of one list item preserves sibling handles", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-list-siblings-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "1. one\n2. two\n3. three\n4. four\n5. five\n6. six\n7. seven"]);
    const beforeHandles = zettel(root, ["read", dir, "--handles"]);
    const siblings = ["1. one", "3. three", "4. four", "5. five", "6. six", "7. seven"]
      .map((label) => [label, handleBeside(beforeHandles, label)] as const);
    const item2 = handleBeside(beforeHandles, "2. two");

    zettel(root, ["revise", dir, item2, "TWO"], "advisor/cli");

    const afterHandles = zettel(root, ["read", dir, "--handles"]);
    assert.equal(handleBeside(afterHandles, "2. TWO"), item2, "the revised item keeps its own marker handle");
    for (const [label, handle] of siblings) {
      assert.equal(handleBeside(afterHandles, label), handle, `${label}'s handle must not move`);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revise refuses before writing when no identity is available", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-identity-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "hello"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "hello");
    const before = txnCount(dir);

    const r = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, "revise", dir, handle, "goodbye"], {
      cwd: root, env: env(root), encoding: "utf8",
    });
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /no agent identity/);
    assert.equal(txnCount(dir), before);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("replaceBlockText emits separate hunks so unchanged middle spans keep authorship", () => {
  const dir = join(mkdtempSync(join(tmpdir(), "zettel-revise-diff-")), "record.zettel");
  try {
    cmdInit(dir, "julian");
    const { baseJson, txns } = readDir(dir);
    const c = new Client("julian", baseJson, txns);
    c.append("alpha beta gamma", "test", 1);

    const start = 2; // birth marker, appended paragraph marker, then the paragraph text
    const file = c.replaceBlockText(start, "alpha beta gamma", "alpha BETA gamma!", "test", 2);
    const env = txnFromJson(file.json);

    assert.equal(materialize(c.doc).slice(start, start + "alpha BETA gamma!".length), "alpha BETA gamma!");
    assert.equal(env.ops.length, 2, "two separated edits should be two splices, not one broad middle replacement");
    const [first, second] = env.ops;
    if (first?.op !== "splice" || second?.op !== "splice") {
      throw new Error(`expected two splice ops, got ${env.ops.map((op) => op.op).join(", ")}`);
    }
    assert.equal(first.deleteIds.length, 4);
    assert.equal(first.insert?.content[0]?.kind, "text");
    assert.equal(first.insert?.content[0]?.text, "BETA");
    assert.equal(second.deleteIds.length, 0);
    assert.equal(second.insert?.content[0]?.kind, "text");
    assert.equal(second.insert?.content[0]?.text, "!");

    const gammaStart = start + "alpha BETA ".length;
    const gamma = authorship(c.doc, gammaStart, gammaStart + "gamma".length);
    assert.deepEqual(gamma, [{ from: gammaStart, to: gammaStart + "gamma".length, agent: "julian" }]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("revise refuses a pasted list marker as incompatible structure, without writing", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-pasted-marker-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "- It rises after meals."]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "- It rises after meals.");
    const before = txnCount(dir);
    assert.throws(() => zettel(root, ["revise", dir, handle, "  - Insulin release increases after meals."]), /list cannot contain list/);
    assert.equal(txnCount(dir), before);
    assert.equal(handleBeside(zettel(root, ["read", dir, "--handles"]), "- It rises after meals."), handle);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

for (const batch of [false, true]) {
  test(`revise ${batch ? "batch" : "flags"} refuses a pasted list marker without writing`, () => {
    const root = mkdtempSync(join(tmpdir(), "zettel-revise-text-marker-"));
    const dir = join(root, "record.zettel");
    try {
      zettel(root, ["init", dir]);
      zettel(root, ["append", dir, "- It rises after meals."]);
      const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), "- It rises after meals.");
      const reading = JSON.parse(zettel(root, ["read", dir, "--handles", "--json"]).split("\n")[0]!).reading as string;
      const before = txnCount(dir);
      const proposed = "  - Insulin release increases after meals.";
      const batchFile = join(root, "batch.json");
      if (batch) writeFileSync(batchFile, JSON.stringify([{ block: handle, old: "It rises after meals.", new: proposed }]));
      const args = batch
        ? ["revise", "--reading", reading, "--batch", batchFile, dir]
        : ["revise", "--reading", reading, "--old", "It rises after meals.", "--new", proposed, dir, handle];
      try {
        assert.throws(() => zettel(root, args), /list-item.*Pass the text only/);
      } finally {
        assert.equal(txnCount(dir), before);
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
}
