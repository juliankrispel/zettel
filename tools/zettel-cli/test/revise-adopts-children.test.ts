import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { attributesAt, type Doc, type PositionId } from "@zettel/model";
import { readDir } from "../src/doc-io.ts";
import { loadDoc } from "../../collab-proto/src/doc-dir.ts";

// THE ROADMAP GESTURE, reproduced end to end.
//
// `zettel revise <ordered-list-handle> "..."` replaced a container marker without
// reparenting its items. In the live roadmap record that tombstoned
// `julian-krispel:3888` and stranded seven list-items, which projection then promoted to
// root — where no list-item may live — and newsprint rendered as bare <li>s running under
// the margin rail.
//
// ADR 025's shadow containers make that damage READ correctly, and they stay as the safety
// net for records already damaged by old writes. This gate is about the other half: an
// edit that strands children silently was the original sin, so `revise` must ADOPT them,
// loudly. The assertion is on the RECORD, not the reading — zero orphans in the doc
// itself, so the shadow net is never called upon in the first place.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const zettel = (root: string, args: string[], seat = "julian"): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root,
    env: { ...process.env, XDG_CONFIG_HOME: join(root, "config"), ZETTEL_NO_BROWSER: "1", ZETTEL_AGENT: seat },
    encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

const HANDLE = /^(\d+\.[A-Za-z0-9_-]+)(?:\s+(.*))?$/;

// A container marker owns no text, so it prints as a bare handle with no text beside it —
// which is exactly the handle the roadmap gesture was aimed at.
const handleForCounter = (out: string, counter: string): string => {
  for (const line of out.split("\n")) {
    const m = HANDLE.exec(line.trim());
    if (m && m[1]!.startsWith(`${counter}.`)) return m[1]!;
  }
  throw new Error(`no handle printed for marker counter ${counter}:\n${out}`);
};
const handleBeside = (out: string, match: (text: string) => boolean): string => {
  for (const line of out.split("\n")) {
    const m = HANDLE.exec(line);
    if (m && match(m[2]!)) return m[1]!;
  }
  throw new Error(`no handle printed for that predicate:\n${out}`);
};

const key = (p: PositionId) => `${p.agent}:${p.counter}`;

// The EFFECTIVE parent of a marker at live offset `off`: a `parent` mark overrides the
// run's own field. This distinction is load-bearing here — `indent` re-homes a block by
// writing a mark and never touches the run, so a detector that reads `run.parent` reports
// strands that do not exist. (It did, on the first run of this very gate.)
const effectiveParent = (d: Doc, off: number, own: PositionId | undefined): PositionId | undefined => {
  const attr = attributesAt(d, off)["parent"];
  return attr === "root" ? undefined : (attr as PositionId | undefined) ?? own;
};

// Walk live markers in document order, yielding each with its effective parent.
const walkMarkers = (dir: string): { id: string; blockType: string; parent: string | undefined }[] => {
  const { baseJson, txns } = readDir(dir);
  const d = loadDoc(baseJson, txns, () => {}, () => {});
  const out: { id: string; blockType: string; parent: string | undefined }[] = [];
  let off = 0;
  for (const r of d.store.runs()) {
    if (r.deleted === true) continue;
    if (r.kind !== "marker") { off += r.kind === "text" ? r.text.length : 1; continue; }
    const p = effectiveParent(d, off, r.parent);
    out.push({ id: key(r.id), blockType: r.markerType, parent: p === undefined ? undefined : key(p) });
    off += 1;
  }
  return out;
};

// Every live marker whose effective parent names a position that is NOT a live marker.
// This is the record-level definition of the defect: a stranded child. It reads the doc
// directly rather than the projection, so a shadow container cannot mask it.
const orphans = (dir: string): { id: string; blockType: string; parent: string }[] => {
  const markers = walkMarkers(dir);
  const live = new Set(markers.map((m) => m.id));
  return markers
    .filter((m) => m.parent !== undefined && !live.has(m.parent))
    .map((m) => ({ id: m.id, blockType: m.blockType, parent: m.parent! }));
};

const liveMarkers = walkMarkers;

const seedList = (root: string, dir: string): void => {
  zettel(root, ["init", dir]);
  zettel(root, ["append", dir, [
    "1. M2.5 close-out",
    "2. Perf honesty",
    "3. The Margin",
    "4. Live co-typing",
    "5. E2EE demo",
    "6. First outside collaborators",
  ].join("\n")]);
};

test("revising an ordered-list container adopts its items — zero orphans in the record", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-adopt-"));
  const dir = join(root, "record.zettel");
  try {
    seedList(root, dir);

    const before = liveMarkers(dir);
    const container = before.find((m) => m.blockType === "ordered-list")!;
    assert.equal(before.filter((m) => m.blockType === "list-item" && m.parent === container.id).length, 6,
      "fixture check: six items hang off the ordered-list");
    assert.deepEqual(orphans(dir), [], "fixture check: the record starts clean");

    // The gesture: revise the CONTAINER handle itself. A handle is `<counter>.<b64agent>`,
    // so the container's handle is the one whose counter is its marker's. No fallback —
    // a silent fallback here would revise an ITEM and quietly test nothing.
    const counter = container.id.split(":")[1]!;
    const listHandle = handleForCounter(zettel(root, ["read", dir, "--handles"]), counter);

    const out = zettel(root, ["revise", dir, listHandle, "- rewritten as a bullet list"]);

    // THE GATE: the record itself carries no stranded children.
    assert.deepEqual(orphans(dir), [], `revise stranded children:\n${JSON.stringify(orphans(dir), null, 2)}`);

    // And the items genuinely survived, re-homed under a real live container.
    const after = liveMarkers(dir);
    const items = after.filter((m) => m.blockType === "list-item");
    assert.ok(items.length >= 6, `expected the six original items to survive, saw ${items.length}`);
    for (const it of items) {
      assert.notEqual(it.parent, undefined, `item ${it.id} lost its parent entirely`);
      const host = after.find((m) => m.id === it.parent);
      assert.ok(host, `item ${it.id} points at a dead parent ${it.parent}`);
      assert.ok(host.blockType === "list" || host.blockType === "ordered-list",
        `item ${it.id} was re-homed under a ${host.blockType}, which may not contain a list-item`);
    }

    // ...and the CLI SAID so, per the blast-radius convention.
    assert.match(out, /adopted 6 children into the new list/,
      `revise must announce the adoption; got:\n${out}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("revising a plain block with no children says nothing about adoption", () => {
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-noadopt-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, "just a paragraph"]);
    const handle = handleBeside(zettel(root, ["read", dir, "--handles"]), (t) => t === "just a paragraph");
    const out = zettel(root, ["revise", dir, handle, "# now a heading"]);
    assert.deepEqual(orphans(dir), []);
    assert.doesNotMatch(out, /adopted/, `nothing was adopted, so nothing should be announced:\n${out}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("when the replacement cannot hold them, children go to their nearest valid ancestor", () => {
  // A list nested inside a list-item. Revising the INNER list into a paragraph leaves its
  // items homeless — a paragraph may not contain a list-item — so they climb: the outer
  // list-item cannot hold a list-item either, but the outer LIST can. That is an explicit
  // write to a real place, not a strand left for read repair to paper over.
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-ancestor-"));
  const dir = join(root, "record.zettel");
  try {
    zettel(root, ["init", dir]);
    zettel(root, ["append", dir, ["- outer item", "  - inner one", "  - inner two"].join("\n")]);

    const before = liveMarkers(dir);
    const outerList = before.find((m) => m.blockType === "list" && m.parent === undefined)!;
    const innerList = before.find((m) => m.blockType === "list" && m.parent !== undefined)!;
    const innerItems = before.filter((m) => m.blockType === "list-item" && m.parent === innerList.id);
    assert.equal(innerItems.length, 2, "fixture check: two items in the nested list");

    const out = zettel(root, ["revise", dir, handleForCounter(zettel(root, ["read", dir, "--handles"]), innerList.id.split(":")[1]!), "just prose now"]);

    assert.deepEqual(orphans(dir), [], "the nested items were stranded rather than re-homed");
    const after = liveMarkers(dir);
    for (const it of innerItems) {
      const now = after.find((m) => m.id === it.id)!;
      assert.equal(now.parent, outerList.id,
        `item ${it.id} should have climbed to the outer list, landed on ${now.parent}`);
    }
    assert.match(out, /adopted 2 children into the new list/, out);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test("a top-level container with no valid ancestor re-homes its children to root, explicitly", () => {
  // The terminus of the climb. There is no ancestor that can hold a list-item, so they are
  // written to root -- a real, legal position -- rather than left pointing at a tombstone,
  // which is not a position at all. Root cannot CONTAIN a list-item, so ADR 025's shadow
  // container is what makes this read correctly: belt and braces, each doing its own job.
  const root = mkdtempSync(join(tmpdir(), "zettel-revise-root-"));
  const dir = join(root, "record.zettel");
  try {
    seedList(root, dir);
    const container = liveMarkers(dir).find((m) => m.blockType === "ordered-list")!;
    const handle = handleForCounter(zettel(root, ["read", dir, "--handles"]), container.id.split(":")[1]!);

    zettel(root, ["revise", dir, handle, "just prose now"]);

    assert.deepEqual(orphans(dir), [], "no child may point at a tombstone");
    const after = liveMarkers(dir);
    for (const it of after.filter((m) => m.blockType === "list-item")) {
      assert.equal(it.parent, undefined, `item ${it.id} should sit at root, saw parent ${it.parent}`);
    }
    // ...and the READING repairs what the record cannot express.
    const reading = zettel(root, ["read", dir, "--markdown"]);
    assert.match(reading, /- M2\.5 close-out/, `the items must still read as a list:\n${reading}`);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
