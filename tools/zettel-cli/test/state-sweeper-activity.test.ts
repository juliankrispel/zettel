// Task 2 of the change-awareness slice-1 plan: the sweep that already loads each record also
// reports WHAT MOVED in it, so the shelf can project marks without a second read.
//
// The activity summary is viewer-independent -- it says who wrote what, never who has seen it --
// so it rides beside the conversation rather than inside it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { createStateSweeper } from "../src/state-sweeper.ts";
import { append, blockHandles, comment, filesAddedBy, reply, runCli } from "./helpers/record-steps.ts";

const scratch = (): string => mkdtempSync(join(tmpdir(), "zettel-activity-"));

test("the sweep reports each record's activity, with replies left out", async () => {
  const root = scratch();
  const dir = join(root, "a.zettel");
  runCli(["init", dir], "julian");
  append(dir, "julian", "# Open questions");
  const bodyFiles = filesAddedBy(dir, () => append(dir, "alex", "The update installed."));
  const thread = comment(dir, "alex", blockHandles(dir)[1]!, "does the download work?");
  const replyFiles = filesAddedBy(dir, () => reply(dir, "nik", thread, "yes, it installed fine"));

  const sweeper = createStateSweeper();
  try {
    const answer = await sweeper.activityFor([dir]);
    const activity = answer.get(dir);

    assert.ok(activity !== undefined && activity !== null, "every path asked about comes back");
    assert.equal(activity.createdBy, "julian");
    assert.equal(activity.truncated, false);
    const counted = new Set(activity.edits.map((edit) => edit.file));
    for (const file of bodyFiles) assert.equal(counted.has(file), true, `${file} is a body edit`);
    for (const file of replyFiles) assert.equal(counted.has(file), false, `${file} is a reply`);
    assert.ok(activity.edits.every((edit) => typeof edit.seat === "string"), "each edit names its seat");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("a record that will not load has no activity, and says so with null rather than an empty one", async () => {
  const root = scratch();
  const good = join(root, "good.zettel");
  runCli(["init", good], "julian");
  append(good, "alex", "a line");
  const bad = join(root, "bad.zettel");
  runCli(["init", bad], "julian");
  // Break it the way state-sweeper.test.ts breaks a record: bytes that are not a base.
  const { writeFileSync } = await import("node:fs");
  writeFileSync(join(bad, "base.json"), "{ this is not json");

  const sweeper = createStateSweeper();
  try {
    const answer = await sweeper.activityFor([good, bad]);

    assert.equal(answer.size, 2, "every path asked about comes back");
    assert.equal(answer.get(bad) ?? null, null, "an unreadable record is null, never a zeroed summary");
    assert.ok((answer.get(good)?.edits.length ?? 0) > 0, "the readable one still answers");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test("asking for conversations first does not make activity replay again", async () => {
  const root = scratch();
  const dir = join(root, "a.zettel");
  runCli(["init", dir], "julian");
  append(dir, "alex", "a line");

  const sweeper = createStateSweeper();
  try {
    await sweeper.conversationsFor([dir], "julian");
    const afterConversation = sweeper.replays();

    await sweeper.activityFor([dir]);

    assert.equal(sweeper.replays(), afterConversation, "the conversation's replay already computed it");
  } finally {
    sweeper.close();
    rmSync(root, { recursive: true, force: true });
  }
});
