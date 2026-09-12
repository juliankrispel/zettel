import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, serialize } from "@zettel/model";
import { Client, loadDoc } from "@zettel/collaboration";
import { archivesIn } from "../src/archive.ts";
import { groupsIn } from "../src/arrangement.ts";
import { bodyReadings } from "../src/reading.ts";

const claim = (client: Client, archived: boolean, at: string, record = "notes.zettel") =>
  client.appendBlocks([{ kind: "code", spans: [], text: `shelf-archive ${JSON.stringify({ record, archived, at })}` }],
    undefined, undefined, archived ? "archive" : "unarchive", Date.parse(at));

test("archived, restored, archived again: document order wins and every claim remains", () => {
  const client = new Client("agent/archive", serialize(doc()));
  client.append("# Working\n\n[[notes]]", "append", 0);
  const groups = groupsIn(client.doc);
  const dates = ["2026-09-12T10:00:00.000Z", "2026-09-11T10:00:00.000Z", "2026-09-10T10:00:00.000Z"];
  assert.deepEqual(archivesIn(client.doc), []);
  for (const [i, archived] of [true, false, true].entries()) {
    claim(client, archived, dates[i]!);
    const [reading] = archivesIn(client.doc);
    assert.equal(reading!.record, "notes.zettel");
    assert.equal(reading!.archived, archived);
    assert.equal(reading!.at, dates[i]);
    assert.deepEqual(reading!.history.map((h) => [h.archived, h.at, h.author]),
      [true, false, true].slice(0, i + 1).map((state, j) => [state, dates[j], "agent/archive"]));
    assert.equal(bodyReadings(client.doc).filter((b) => b.blockType === "code").length, i + 1);
    assert.deepEqual(groupsIn(client.doc), groups);
  }
});

test("an archive composes with another host's unrelated mid-sync append in either delivery order", () => {
  const base = serialize(doc());
  const seed = new Client("seed", base).append("# Working\n\n[[notes]]", "append", 0);
  const local = new Client("agent/archive", base, [seed]);
  const remote = new Client("agent/sync", base, [seed]);
  const archive = claim(local, true, "2026-09-12T10:00:00.000Z");
  const unrelated = remote.append("A host was still writing this paragraph.", "append", 0);
  const a = loadDoc(base, [seed, archive, unrelated]);
  const b = loadDoc(base, [seed, unrelated, archive]);
  assert.equal(serialize(a), serialize(b));
  assert.deepEqual(archivesIn(a), archivesIn(local.doc));
  assert.ok(bodyReadings(a).some((block) => block.text === "A host was still writing this paragraph."));
  assert.deepEqual(groupsIn(a)[0]!.members, ["notes"]);
});

test("only tagged code blocks are claims; malformed claims refuse instead of reporting unarchived", () => {
  const client = new Client("agent/archive", serialize(doc()));
  client.append('shelf-archive {"record":"notes.zettel"}', "append", 0);
  client.appendBlocks([{ kind: "code", spans: [], text: "ordinary code" }], undefined, undefined, "append", 0);
  assert.deepEqual(archivesIn(client.doc), []);
  for (const record of ["../notes.zettel", "/notes.zettel", "notes", "a/../notes.zettel"]) {
    const invalid = new Client("agent/archive", serialize(doc()));
    claim(invalid, true, "2026-09-12T10:00:00.000Z", record);
    assert.throws(() => archivesIn(invalid.doc), /invalid shelf-archive claim at block=/);
  }
  for (const text of ["null", "{}", "{", '{"record":"notes.zettel","archived":"yes","at":"yesterday"}']) {
    const invalid = new Client("agent/archive", serialize(doc()));
    invalid.appendBlocks([{ kind: "code", spans: [], text: `shelf-archive ${text}` }], undefined, undefined, "append", 0);
    assert.throws(() => archivesIn(invalid.doc), /invalid shelf-archive claim at block=/);
  }
});
