// tools/homepage/web/masthead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

test("masthead markup: undo/redo are glyphs, who span present", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html);
  const d = dom.window.document;
  assert.equal(d.getElementById("tUndo")!.textContent, "↶");
  assert.equal(d.getElementById("tRedo")!.textContent, "↷");
  assert.ok(d.querySelector("#runhead .who"), "identity span present for 'writing as'");
});
