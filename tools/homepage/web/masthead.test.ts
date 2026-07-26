// tools/homepage/web/masthead.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { readFileSync } from "node:fs";

test("masthead markup: undo/redo are glyphs, roster host present, flash register separate", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  const dom = new JSDOM(html);
  const d = dom.window.document;
  assert.equal(d.getElementById("tUndo")!.textContent, "↶");
  assert.equal(d.getElementById("tRedo")!.textContent, "↷");
  assert.ok(d.getElementById("seats"), "roster host present");
  const who = d.querySelector("#runhead .who")!;
  assert.equal(who.textContent, "", "the flash register is empty at rest — identity moved to the roster");
});

test("main.ts no longer writes a 'writing as' label into the flash register", () => {
  // The label lives in main.ts, not index.html — asserting its absence from the markup would
  // pass no matter what. Read the module that actually sets it.
  const main = readFileSync(new URL("./main.ts", import.meta.url), "utf8");
  assert.doesNotMatch(main, /writing as \$\{AGENT\}/, "identity moved to the roster");
  assert.match(main, /events\?as=\$\{encodeURIComponent\(AGENT\)\}/, "this tab names itself on the SSE channel");
});

test("masthead styles: self's mark is a hairline double-border, never a fill", () => {
  const html = readFileSync(new URL("./index.html", import.meta.url), "utf8");
  assert.match(html, /\.seat\.self\s*\{[^}]*box-shadow[^}]*inset/, "double-border via inset box-shadow");
  assert.doesNotMatch(html, /\.seat\.self\s*\{[^}]*background(-color)?:\s*(?!transparent)/, "never a fill");
});
