import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { renderHelp, VERBS } from "../src/help.ts";
import { parseArgv, CLI_OPTIONS, TEXT_AFTER } from "../src/args.ts";

test("the front page names every verb", () => {
  const front = renderHelp();
  for (const verb of Object.keys(VERBS)) {
    assert.match(front, new RegExp(`\\b${verb}\\b`), `front page must list '${verb}'`);
  }
});

test("the front page carries the append-only covenant and the identity rule", () => {
  const front = renderHelp();
  assert.match(front, /append-only/i);
  assert.match(front, /ZETTEL_AGENT|--agent/);
  assert.match(front, /zettel init/);
  assert.match(front, /zettel edit/);
});

test("every verb's help has a usage line and a concrete example", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const help = renderHelp(verb);
    assert.match(help, /usage:/, `${verb} help must show usage`);
    assert.ok(v.example.includes("zettel"), `${verb} example must be a real command, got: ${v.example}`);
    assert.match(help, /zettel/, `${verb} help must show an example`);
  }
});

test("an unknown verb falls back to the front page rather than an empty string", () => {
  const help = renderHelp("nonesuch");
  assert.ok(help.length > 0);
  assert.match(help, /QUICK START|VERBS/);
});

// THE DRIFT GATE. The front page can only BE the protocol's front page if it stays true, and
// the only mechanism that keeps it true is a test that fails when a verb is added without one.
// The dispatch chain in index.ts is the source of truth for "what verbs exist".
test("help keys are exactly the verbs index.ts dispatches on", () => {
  const src = readFileSync(new URL("../src/index.ts", import.meta.url), "utf8");
  const dispatched = new Set(
    [...src.matchAll(/verb === "([a-z-]+)"/g)].map((m) => m[1]!),
  );
  const documented = new Set(Object.keys(VERBS));
  const undocumented = [...dispatched].filter((v) => !documented.has(v));
  const phantom = [...documented].filter((v) => !dispatched.has(v));
  assert.deepEqual(undocumented, [], `verbs dispatched but not documented: ${undocumented.join(", ")}`);
  assert.deepEqual(phantom, [], `verbs documented but not dispatched: ${phantom.join(", ")}`);
});

// ---- the usage lines must describe the parser that actually exists ----------
//
// help.ts has drifted twice now: once documenting `<dir>/.seat` after the seat moved to per-user
// config, and once showing `--butler` AFTER a reply's markdown after options stopped being
// parsed there. Both were shipped text that told a reader to do something the tool would not do.
// A front page whose job is to be true needs a gate, not good intentions.

// A minimal shell-ish splitter, enough for the quoting the examples actually use.
const words = (line: string): string[] => {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      cur += ch; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (started || cur) { out.push(cur); cur = ""; started = false; } continue; }
    cur += ch;
  }
  if (started || cur) out.push(cur);
  return out;
};

test("every documented example parses to the verb it documents, with no option error", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const argv = words(v.example);
    assert.equal(argv[0], "zettel", `${verb}: an example must be a runnable command line: ${v.example}`);
    const parsed = parseArgv(argv.slice(1), CLI_OPTIONS, TEXT_AFTER);
    assert.equal(parsed.error, null, `${verb}: example fails to parse — ${parsed.error}\n  ${v.example}`);
    assert.equal(parsed.positionals[0], verb, `${verb}: example must invoke '${verb}', got '${parsed.positionals[0]}'`);
  }
});

// The free-TEXT verbs stop parsing options at their prose, so a usage line that shows an option
// after the prose is instructing the reader to write that option into the record as content.
test("no free-text verb's usage line shows an option after its free text", () => {
  for (const verb of Object.keys(TEXT_AFTER)) {
    const usage = VERBS[verb]?.usage;
    assert.ok(usage, `${verb} is a free-text verb and must be documented`);

    // Option groups look like `[--butler <url>]` and contain placeholders of their own, so they
    // are MASKED OUT before locating the prose placeholder. Reading `lastIndexOf("<")` off the
    // raw string finds `<url>` inside the option group instead, and the gate passes on exactly
    // the line it exists to reject — measured, on the first draft of this test.
    const groups = [...usage!.matchAll(/\[--[^\]]*\]/g)];
    const masked = groups.reduce((acc, g) => acc.slice(0, g.index) + " ".repeat(g[0].length) + acc.slice(g.index + g[0].length), usage!);
    const prose = masked.lastIndexOf("<");
    assert.ok(prose >= 0, `${verb}: usage must show its free-text placeholder: ${usage}`);
    for (const g of groups) {
      assert.ok(
        g.index < prose,
        `${verb}: usage shows ${g[0]} after the free text, where it no longer parses:\n  ${usage}`,
      );
    }
  }
});
