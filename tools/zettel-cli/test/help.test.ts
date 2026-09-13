import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { renderHelp, VERBS, FRONT_PAGE, EXAMPLE_PLACEHOLDERS } from "../src/help.ts";
import { parseArgv, CLI_OPTIONS, TEXT_AFTER, MESSAGE_VERBS } from "../src/args.ts";
import { shellWords as words } from "./shell-words.ts";

const examplesOf = (v: { readonly example: string; readonly additionalExamples?: readonly string[] }): readonly string[] =>
  [v.example, ...(v.additionalExamples ?? [])];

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

// PROPERTIES, not wording. The first draft of this gate matched each line's prose verbatim,
// which pins the sentence rather than the promise: it would go red on a pure rewording and stay
// green if the gloss were moved somewhere no reader looks. What has to hold is that the faithful
// reader is discoverable, that every word QUICK START uses on a stranger is defined somewhere on
// the same page, and that the block stays a two-column table.
test("the front page discovers Markdown reading and glosses its first-contact vocabulary", () => {
  const quickStart = FRONT_PAGE.split(/\n\s*\n/).find((paragraph) => paragraph.startsWith("QUICK START"));
  assert.ok(quickStart, "the front page must have a QUICK START block");

  assert.match(
    FRONT_PAGE,
    /--markdown/,
    "the faithful Markdown reader must be discoverable without opening 'read --help'",
  );

  // Glossed BELOW QUICK START, not inside it: a definition long enough to be useful does not fit
  // in a table cell, and the front page already keeps its definitions in labeled paragraphs
  // (Words, Identity, Intent, Handles).
  const body = FRONT_PAGE.slice(FRONT_PAGE.indexOf(quickStart!) + quickStart!.length);
  for (const word of ["record", "butler", "doorbell", "seat"]) {
    assert.match(
      body,
      new RegExp(`\\b${word}\\b`, "i"),
      `QUICK START uses '${word}' on a stranger, so the front page must define it below`,
    );
  }

  // The regression this gate exists to stop: a gloss written INTO the table pushed one row to 125
  // columns, so it hard-wrapped in an 80-column terminal and destroyed the column alignment that
  // makes the block readable at all.
  for (const line of quickStart!.split("\n")) {
    assert.ok(
      line.length <= 80,
      `QUICK START must survive an 80-column terminal; this line is ${line.length}:\n${line}`,
    );
  }
});

test("append help states the complete Markdown grammar and its explicit refusals", () => {
  const prose = VERBS["append"]!.prose;
  assert.match(
    prose,
    /Markdown blocks: paragraphs, h1\/h2\/h3 headings, blockquotes, fenced code blocks, images, and bullet and ordered lists with one level of nesting\./,
  );
  assert.match(
    prose,
    /Inline marks: bold, italic, underline \(`<u>…<\/u>`\), strikethrough \(`~~…~~`\), links, and `code`\./,
  );
  assert.match(prose, /Tables and list nesting deeper than one level are not supported\./);
});

test("image help exposes placement, its option boundary, and the reusable asset receipt", () => {
  const image = VERBS["image"]!;
  assert.match(image.usage, /--before <block-handle>/);
  assert.match(image.usage, /--after <block-handle>/);
  assert.match(image.prose, /put placement options before <dir>/);
  assert.match(image.prose, /receipt prints the reusable asset path/);
});

test("human lifecycle help keeps the turnkey and generic adapter doors unambiguous", () => {
  const attend = VERBS["attend"]!.prose;
  assert.match(attend, /turnkey Codex host/);
  assert.match(attend, /ready BEFORE opening a resident watch and claiming/);
  assert.match(attend, /wake never starts or\s+restarts a process/);
  assert.match(attend, /runtime death and\s+Ctrl-C both release the seat immediately, never park it/);

  const watch = VERBS["watch"]!.prose;
  assert.match(watch, /generic host-adapter door/);
  assert.match(watch, /manual, Claude, or future\s+agent harnesses/);
  assert.match(watch, /not a lifecycle choice for a model turn/);
  assert.match(watch, /Starts nothing/);
});

test("revise help states the comment-anchor consequence without making prose immutable", () => {
  const prose = VERBS["revise"]!.prose;
  assert.match(prose, /Comment anchors never make prose\s+immutable/);
  assert.match(prose, /success receipt names.*affected thread/s);
  assert.match(prose, /partially removed or removed/);
});

test("every verb's help has a usage line and a concrete example", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const help = renderHelp(verb);
    assert.match(help, /usage:/, `${verb} help must show usage`);
    assert.ok(v.example.includes("zettel"), `${verb} example must be a real command, got: ${v.example}`);
    assert.match(help, /zettel/, `${verb} help must show an example`);
  }
});

// Closes the class of bug where a verb's usage line advertises -m/--message but main()'s
// verb-acceptance set doesn't know it (or vice versa) -- `zettel post -m <message>` was
// advertised in help.ts and refused at dispatch because a local Set inside main() had 13 of
// the 14 message-taking verbs. MESSAGE_VERBS is the one list both sides now read from.
test("MESSAGE_VERBS agrees with every verb's advertised -m/--message usage, both directions", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const advertised = /-m <message>|--message/.test(v.usage);
    assert.equal(
      MESSAGE_VERBS.has(verb), advertised,
      `'${verb}': usage ${advertised ? "advertises" : "does not advertise"} -m/--message ` +
      `(${v.usage}) but MESSAGE_VERBS ${MESSAGE_VERBS.has(verb) ? "includes" : "omits"} it`,
    );
  }
});

test("an unknown verb falls back to the front page rather than an empty string", () => {
  const help = renderHelp("nonesuch");
  assert.ok(help.length > 0);
  assert.match(help, /QUICK START|VERBS/);
});

// `VERBS` is a plain object, so every Object.prototype key is a truthy "verb" under a bare index.
// Measured: `zettel toString <dir>` printed `usage: undefined` / `Example: undefined` — the front
// page failing at the exact moment it is reached, which is someone mistyping a verb. Not exotic:
// `constructor`, `toString` and `valueOf` are all words, and the fallback is what a stranger gets.
test("an inherited Object.prototype key is not a verb", () => {
  for (const key of ["toString", "constructor", "valueOf", "hasOwnProperty", "__proto__"]) {
    const help = renderHelp(key);
    assert.match(help, /QUICK START/, `renderHelp('${key}') must fall back to the front page, got:\n${help}`);
    assert.doesNotMatch(help, /undefined/, `renderHelp('${key}') rendered a prototype member as a verb:\n${help}`);
  }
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

test("every documented example parses to the verb it documents, with no option error", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    for (const example of examplesOf(v)) {
      const argv = words(example);
      assert.equal(argv[0], "zettel", `${verb}: an example must be a runnable command line: ${example}`);
      const parsed = parseArgv(argv.slice(1), CLI_OPTIONS, TEXT_AFTER);
      assert.equal(parsed.error, null, `${verb}: example fails to parse — ${parsed.error}\n  ${example}`);
      assert.equal(parsed.positionals[0], verb, `${verb}: example must invoke '${verb}', got '${parsed.positionals[0]}'`);
    }
  }
});

// The free-TEXT verbs stop parsing options at their prose, so a usage line that shows an option
// after the prose is instructing the reader to write that option into the record as content.
test("no free-text verb's usage line shows an option after its free text", () => {
  for (const verb of Object.keys(TEXT_AFTER)) {
    const usage = VERBS[verb]?.usage;
    assert.ok(usage, `${verb} is a free-text verb and must be documented`);

    // Option groups look like `[--server <origin>]` and contain placeholders of their own, so they
    // are MASKED OUT before locating the prose placeholder. Reading `lastIndexOf("<")` off the
    // raw string finds `<origin>` inside the option group instead, and the gate passes on exactly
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

// ---- the usage line, EXECUTED through the parser ----------------------------
//
// The gate above is syntactic: it checks WHERE an option group sits relative to the free text.
// This one runs the usage line as a command. Every option is placed exactly where the line shows
// it, and the assertion is that the parser puts it in `options`/`flags` — not in `positionals`,
// which is what "documented at a position where it no longer parses" actually looks like from the
// caller's side. Drift 2 and 3 of this file's history were both this shape, and both were caught
// by a human reading rather than by a gate. Parameterised over VERBS: a new verb's usage line is
// covered the day it is written.
const USAGE_TOKENS = /\[--[^\]]*\]|\[[^\]]*\]|<[^>]*>|\S+/g;

const usageArgv = (usage: string): { argv: string[]; expect: Map<string, string | true>; positionals: number } => {
  const argv: string[] = [];
  const expect = new Map<string, string | true>();
  let positionals = 0;
  const tokens = [...usage.matchAll(USAGE_TOKENS)].map(([tok]) => tok);
  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i]!;
    if (tok.startsWith("[--")) {
      const inner = tok.slice(1, -1).split(/\s+/);
      const name = inner[0]!.replace(/^--/, "");
      argv.push(`--${name}`);
      if (CLI_OPTIONS.value.includes(name)) {
        // `--port N` and `--server <origin>` both take a value; the shape of the slot in the usage
        // line does not matter, only that the parser consumes ONE token after the flag.
        const v = name.endsWith("port") ? "0" : `V-${name}`;
        argv.push(v);
        expect.set(name, v);
      } else {
        assert.ok(CLI_OPTIONS.boolean.includes(name), `usage names --${name}, which the parser does not accept: ${usage}`);
        expect.set(name, true);
      }
      continue;
    }
    if (tok.startsWith("--")) {
      const name = tok.replace(/^--/, "");
      argv.push(`--${name}`);
      if (CLI_OPTIONS.value.includes(name)) {
        const next = tokens[i + 1];
        assert.ok(next?.startsWith("<"), `--${name} takes a value, but usage has no value slot: ${usage}`);
        const v = name.endsWith("port") ? "0" : `V-${name}`;
        argv.push(v);
        expect.set(name, v);
        i++;
      } else {
        assert.ok(CLI_OPTIONS.boolean.includes(name), `usage names --${name}, which the parser does not accept: ${usage}`);
        expect.set(name, true);
      }
      continue;
    }
    // `<dir>`, `<thread-handle>`, `[reply]`, `[name]` — an argument slot, required or optional.
    if (tok.startsWith("<") || tok.startsWith("[")) { argv.push(`P${positionals}`); positionals++; continue; }
    argv.push(tok); // the literal `zettel` and the verb
  }
  return { argv, expect, positionals };
};

test("every usage line parses as written: options land as options, wherever the line shows them", () => {
  for (const [verb, v] of Object.entries(VERBS)) {
    const { argv, expect, positionals } = usageArgv(v.usage);
    assert.equal(argv[0], "zettel", `${verb}: a usage line must start with the binary: ${v.usage}`);
    const parsed = parseArgv(argv.slice(1), CLI_OPTIONS, TEXT_AFTER);
    assert.equal(parsed.error, null, `${verb}: usage line does not parse — ${parsed.error}\n  ${v.usage}`);
    for (const [name, want] of expect) {
      if (want === true) assert.ok(parsed.flags.has(name), `${verb}: --${name} is documented where the parser does not honour it:\n  ${v.usage}`);
      else assert.equal(parsed.options[name], want, `${verb}: --${name} is documented where the parser does not honour it:\n  ${v.usage}`);
    }
    // 1 for the verb itself. A leaked option shows up here as an extra positional, which is
    // exactly the damage: `--butler` written into the record as content.
    assert.equal(
      parsed.positionals.length, positionals + 1,
      `${verb}: an option leaked into the argument list — got ${JSON.stringify(parsed.positionals)}\n  ${v.usage}`,
    );
    assert.equal(parsed.positionals[0], verb);
  }
});

// ---- prose truth, mechanically ---------------------------------------------
//
// The gates above cover usage lines and examples. Every drift this file records was in PROSE, so
// these close the classes of prose claim that CAN be checked against the shipped code: a flag the
// parser does not accept, an environment variable nothing reads, a placeholder the gate cannot
// substitute, a quick-start line that disagrees with its own verb's usage. What remains open is
// stated in the report: claims about SEMANTICS ("Ctrl+C stops both") are not derivable from a
// grep, and only an executed example pins those.

const HELP_TEXT = [FRONT_PAGE, ...Object.values(VERBS).flatMap((v) => [v.usage, ...examplesOf(v), v.prose])].join("\n");

const SRC_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const srcFiles = (d: string): string[] =>
  readdirSync(d, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory() ? srcFiles(join(d, e.name)) : e.name.endsWith(".ts") ? [join(d, e.name)] : []);
const SRC = srcFiles(SRC_DIR).map((f) => readFileSync(f, "utf8")).join("\n");

test("every flag named anywhere in help is one the parser accepts", () => {
  const named = new Set([...HELP_TEXT.matchAll(/--[a-z][a-z0-9-]*/g)].map((m) => m[0]!.slice(2)));
  const known = new Set([...CLI_OPTIONS.value, ...CLI_OPTIONS.boolean]);
  for (const n of named) {
    assert.ok(known.has(n), `help documents --${n}, which the parser does not accept (CLI_OPTIONS in args.ts)`);
  }
});

test("every environment variable named in help is one the source actually reads", () => {
  const named = new Set([...HELP_TEXT.matchAll(/\b[A-Z][A-Z0-9]*_[A-Z0-9_]+\b/g)].map((m) => m[0]!));
  for (const v of named) {
    assert.ok(
      SRC.includes(`process.env["${v}"]`) || SRC.includes(`process.env.${v}`),
      `help names ${v}, which nothing under src/ reads — the same class as the '.seat' file help kept describing after the tool stopped writing it`,
    );
  }
});

test("every placeholder used in an example is in the vocabulary the gate substitutes", () => {
  const vocab = new Set<string>(EXAMPLE_PLACEHOLDERS);
  for (const [verb, v] of Object.entries(VERBS)) {
    for (const example of examplesOf(v)) {
      for (const [tok] of example.matchAll(/\b[A-Z][A-Z0-9-]{2,}\b/g)) {
        assert.ok(
          vocab.has(tok),
          `${verb}: example uses placeholder ${tok}, which is not in EXAMPLE_PLACEHOLDERS — help-examples.test.ts has no real value to substitute for it, so the example would never be executed`,
        );
      }
      // The record directory is the one other substituted token, and it is a fixed spelling for the
      // same reason: the gate replaces it with a real record.
      //
      // RECORDLESS VERBS ARE A CATEGORY, not a growing list of exceptions. `bootstrap` writes
      // instructions into a repository, `roots` names the folders documents live in, and `serve`
      // serves ALL of them (its whole point is that it is not per-document); none takes a record,
      // so requiring the spelling would force a fake one the gate would then have to special-case
      // anyway. Naming the set here makes the next addition a decision rather than an `!==`
      // someone slips in.
      // `staff` joins them for the same reason: staff work on this MACHINE, across every record
      // they are granted, so naming one record in the example would misdescribe the verb.
      const RECORDLESS = new Set(["bootstrap", "roots", "serve", "relay", "sessions", "staff"]);
      if (!RECORDLESS.has(verb) && example !== "zettel seat --global julian-krispel") {
        assert.ok(
          example.includes("thesis.zettel"),
          `${verb}: an example must name the record 'thesis.zettel' — that spelling is the gate's substitution point: ${example}`,
        );
      }
    }
  }
  // The other direction: a placeholder nobody uses is dead vocabulary the gate silently carries.
  for (const p of vocab) {
    assert.ok(
      Object.values(VERBS).some((v) => examplesOf(v).some((example) => example.includes(p))),
      `${p} is in EXAMPLE_PLACEHOLDERS but no example uses it`,
    );
  }
});

test("the front page explains every placeholder its examples use", () => {
  for (const p of EXAMPLE_PLACEHOLDERS) {
    assert.ok(FRONT_PAGE.includes(p), `the front page must say what ${p} is — a placeholder with no explanation is a dead end`);
  }
});

// QUICK START is a second, shorter statement of usage lines, and a second statement is a second
// thing to forget.
test("every QUICK START line agrees with that verb's own usage line", () => {
  const block = FRONT_PAGE.split(/\n\s*\n/).find((p) => p.startsWith("QUICK START"));
  assert.ok(block, "the front page must have a QUICK START block");
  const lines = block!.split("\n").slice(1);
  assert.ok(lines.length > 0, "QUICK START must list something");
  for (const line of lines) {
    const [command] = line.trim().split(/\s{2,}/);
    const verb = command!.split(/\s+/)[1]!;
    const v = VERBS[verb];
    assert.ok(v, `QUICK START names '${verb}', which is not a verb`);
    // The required prefix: the usage line with its optional groups removed.
    const required = v!.usage.replace(/\s*\[[^\]]*\]/g, "").trim();
    assert.equal(command!.trim(), required, `QUICK START disagrees with 'zettel ${verb} --help':\n  quick start: ${command}\n  usage:       ${v!.usage}`);
  }
});

// The Arguments paragraph states the option/text boundary, which is a fact about TEXT_AFTER. A
// free-text verb added without updating it leaves the front page describing a rule with a hole.
test("the front page's argument rule names exactly the free-text verbs", () => {
  const para = FRONT_PAGE.split(/\n\s*\n/).find((p) => p.startsWith("Arguments:"));
  assert.ok(para, "the front page must state the argument rule");
  const named = new Set([...para!.matchAll(/'([a-z]+)'/g)].map((m) => m[1]!));
  assert.deepEqual([...named].sort(), Object.keys(TEXT_AFTER).sort(),
    "the Arguments paragraph must name exactly the verbs that take free text (TEXT_AFTER in args.ts)");
});
