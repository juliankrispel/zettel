import { test } from "node:test";
import assert from "node:assert/strict";
import { doc, marker, pid, text, serialize, materialize } from "@zettel/model";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "@zettel/collaboration";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings, renderBody, renderBodyJson, renderThread } from "../src/reading.ts";

registerCommentIsland();
const base = () => serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox")));

test("read: a pending proposal renders as CriticMarkup in `rendered`, plain in `text`, and lists its handle in JSON (spec §4)", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown pug", undefined, "suggest/mcp");
  const rows = bodyReadings(bot.doc);
  assert.equal(rows[0]!.rendered, "the {--quick--}{++slow++} brown {--fox--}{++pug++}");
  assert.equal(rows[0]!.text, materialize(bot.doc).slice(1)); // what --old quotes against: the sequence
  assert.deepEqual(rows[0]!.proposals, [s.handle]);
  assert.match(renderBodyJson(rows), new RegExp(`"proposals":\\["${s.handle.replace(/[.\\/]/g, "\\$&")}"\\]`));
  assert.match(renderBody(rows), /\{--quick--\}\{\+\+slow\+\+\}/);

  const open = readThreads(bot.doc).find((t) => t.handle === s.handle)!;
  assert.match(renderThread(open), /\n  proposes: \{--quick--\}\{\+\+slow\+\+\} … \{--fox--\}\{\+\+pug\+\+\} · open$/m);

  const julian = new Client("julian", b, [s.file]);
  julian.acceptProposal(s.handle, "accept/mcp");
  const after = bodyReadings(julian.doc);
  assert.equal(after[0]!.rendered, "the slow brown pug");
  assert.equal(after[0]!.proposals, undefined);
  assert.doesNotMatch(renderBodyJson(after), /proposals/);
  const decided = readThreads(julian.doc).find((t) => t.handle === s.handle)!;
  assert.match(renderThread(decided), /\n  proposes: accepted by julian$/m);
});

test("read: distant hunks (a pure delete far from a pure insert) keep the ` … ` gap, not the same-hunk join (finding A)", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  // "the quick brown fox" -> "the brown fox indeed": a pure delete of "quick " at the front and
  // a pure insert of " indeed" at the tail. The two hunks are NOT adjacent in the record, so the
  // old text-join rule (joining on the stringified "--} … {++" boundary) wrongly fused them into
  // one replacement; the positional rule must keep the gap.
  const s = bot.suggest(1, 20, "the brown fox indeed", undefined, "suggest/mcp");
  const open = readThreads(bot.doc).find((t) => t.handle === s.handle)!;
  assert.match(renderThread(open), /\n  proposes: \{--quick --\} … \{\+\+ indeed\+\+\} · open$/m);
});

test("read: a decision whose text was since removed says so (spec §3.6)", () => {
  const b = base();
  const bot = new Client("cc/bot", b);
  const s = bot.suggest(1, 20, "the slow brown fox", undefined, "suggest/mcp");
  const julian = new Client("julian", b, [s.file]);
  julian.acceptProposal(s.handle, "accept/mcp");
  const at = materialize(julian.doc).indexOf("slow");
  julian.deleteRange(at, 4, "test/edit");
  const t = readThreads(julian.doc).find((x) => x.handle === s.handle)!;
  assert.equal(t.proposal!.survives, false);
  assert.match(renderThread(t), /proposes: accepted by julian · text since removed$/m);
});
