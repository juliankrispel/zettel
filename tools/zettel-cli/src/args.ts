import { existsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";

// Blank-or-whitespace is treated as absent at every step of the resolution chain: `??` only
// falls through on null/undefined, so `--agent ""` or `ZETTEL_AGENT=` would otherwise flow
// through as a "valid" identity — one that then fails to round-trip through the txn-filename
// grammar (RANGE_TOKEN in doc-dir.ts, TXN_NAME in the butler) and leaves the session's counter
// stuck at 0 forever. Coercing blank to null here means the SAME refusal that guards a truly
// unset identity also guards a deliberately-or-accidentally emptied one.
const nonBlank = (s: string | null | undefined): string | null =>
  s !== null && s !== undefined && s.trim() !== "" ? s : null;

// Walk up from `from` to the nearest `.git`. A LINKED WORKTREE has `.git` as a FILE
// (`gitdir: …`); the PRIMARY CHECKOUT has it as a DIRECTORY. Only a worktree carries a
// session name worth an identity — the primary would yield `cc/zettel`, which names nothing,
// so it derives null and write verbs refuse.
//
// No suffix-stripping: `cc/<worktree-basename>` verbatim, whatever that basename is. This used
// to try to guess and trim the harness's session discriminator, and got it wrong twice — once
// eating an ordinary trailing word (`team-decade` -> `cc/team`), then again on a narrower guess
// (`team-facade2` -> `cc/team`, `release-202401` -> `cc/release`). Every further narrowing is
// just one more regex's opinion about what a human meant by a directory name, and the output
// here becomes permanent, unrepairable `meta.agent` attribution. An explicit `--agent` or
// `ZETTEL_AGENT` is a decision a PERSON made; a stripped derived name is a decision a REGEX
// made — only the former belongs in a record that can never be corrected, only annotated.
export const deriveAgent = (from: string): string | null => {
  let dir = from;
  for (;;) {
    const git = join(dir, ".git");
    if (existsSync(git)) {
      if (!statSync(git).isFile()) return null;
      return `cc/${basename(dir)}`;
    }
    const up = dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
};

// ⚠️ SCANS ALL OF ARGV. `parseArgv` below is what the CLI dispatches on; this survives only for
// `readAgent` and its tests. Global scanning is the defect `parseArgv` exists to fix: it cannot
// tell a `--butler` a caller TYPED AS PROSE from one they meant as an option, and this CLI's
// content is frequently prose about CLIs. Do not reach for it in a new code path.
//
// Pull `--name <value>` / `--name=<value>` OUT of argv, returning the value and an argv with both
// the flag and its value removed. Last occurrence wins; a trailing `--name` with nothing after it
// leaves the previous value alone rather than clobbering it with undefined.
//
// This exists as its own function because the alternative is what index.ts actually did for
// `--butler`: find the flag by index, read the next element, and leave BOTH in argv. `watch`
// survived that because it reads no positionals — but the moment a verb with positional arguments
// took an option, its value became a positional. Measured, not feared: `reply <dir> <thread>
// "just a note" --butler http://…` appended the URL to the reply text and it landed in the record.
// One extractor for every option means a second option cannot invent a second convention.
export const readOption = (
  argv: readonly string[],
  name: string,
): { value: string | null; rest: string[] } => {
  const bare = `--${name}`;
  const eq = `${bare}=`;
  const rest: string[] = [];
  let value: string | null = null;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === bare) { value = argv[++i] ?? value; continue; }
    if (a.startsWith(eq)) { value = a.slice(eq.length); continue; }
    rest.push(a);
  }
  return { value, rest };
};

// Extract the acting agent from argv without disturbing positional order. Resolution order:
// `--agent <id>` / `--agent=<id>`, then env `ZETTEL_AGENT`, then derivation from the session's
// worktree, then NULL — never a default, because an unnamed session must not land in a shared
// seat.
//
// ⚠️ NOT the chain production code uses. IF YOU ARE ADDING A WRITE VERB, YOU WANT
// `resolveSeat` IN `./seat.ts`, reached through `requireAgent(dir)` in `index.ts`.
//
// This function stops one link short: it has no `<dir>/.seat` step, because it never sees the
// record directory (that is a POSITIONAL argument, resolved later). A verb wired to `readAgent`
// would therefore refuse for a person whose seat is stored in the record — pre-`.seat`
// behaviour, silently reinstated for that one verb while every other verb kept working, which
// is exactly the shape of bug nobody reports because it looks like their own mistake.
//
// It survives as the flag+env+derivation FOLD: one string, no source attribution. `resolveSeat`
// returns `{ seat, source }` instead, because `zettel seat` has to print WHERE a name came from
// — a bare name leaves "why am I writing as THAT?" unanswerable, and in an append-only record
// noticing a wrong seat late is noticing too late. Kept exported and tested (args.test.ts,
// collab-proto/test/reactions.test.ts) for the fold's own sake.
export const readAgent = (
  argv: readonly string[],
  cwd: string = process.cwd(),
): { agent: string | null; rest: string[] } => {
  const { value, rest } = readOption(argv, "agent");
  return { agent: nonBlank(value) ?? nonBlank(process.env["ZETTEL_AGENT"]) ?? deriveAgent(cwd), rest };
};

// ---- the real parser -------------------------------------------------------
//
// THE CLASS: a write verb that exits 0 without writing, or writes something the caller did not
// type. An agent trusts exit codes, so a silent no-op teaches it false success — the worst
// available outcome for an append-only record, where the only repair is noticing.
//
// Two instances of it, both measured in this repo:
//   zettel append <rec> "-h"                    → printed help, exited 0, wrote nothing
//   zettel append <rec> the value was --butler http://x in the middle
//                                               → wrote "the value was in the middle"
//
// Both come from ONE mistake: scanning for options in a region the caller filled with data. The
// rule that removes the class, rather than either instance:
//
//   ┌ options are legal ─────────────────────┐┌─ data, always ─┐
//   zettel [--opt v]... <verb> [--opt v]... <dir> [fixed args...] <free text...>
//
// Option parsing STOPS at the first of:
//   * `--`, the explicit sentinel, consumed where it is honoured; or
//   * the start of a free-TEXT verb's prose (see `textAfter`).
//
// The sentinel is honoured only while parsing is still on. Past the text boundary a `--` is
// content like any other token -- it needs no escaping there, because nothing is scanned there.
//
// Past that point nothing is option-scanned, help-scanned or flag-filtered, and every token
// reaches the verb byte-identically. The invariant, stated once: NO TOKEN A CALLER CHOSE AS DATA
// IS EVER INTERPRETED AS AN OPTION.
//
// The cost, named honestly: options for the free-text verbs must PRECEDE the text.
// `zettel reply <dir> <thread> "text" --butler <url>` no longer reads that URL as an option — it
// is prose now, because nothing can distinguish it from prose. `zettel reply --butler <url>
// <dir> <thread> "text"` is the form, and help.ts documents it. That is not a workaround; it is
// the only honest reading of an argument the caller placed inside their own content.

export interface OptionSpec {
  /** `--name <v>` / `--name=<v>`. */
  readonly value: readonly string[];
  /** `--name`, presence only. */
  readonly boolean: readonly string[];
}

export interface ParsedArgv {
  /** Value options, by name without dashes. Last occurrence wins. */
  readonly options: Readonly<Record<string, string>>;
  /** Boolean flags seen in option position, by name without dashes. */
  readonly flags: ReadonlySet<string>;
  /** Verb, dir, fixed arguments and free text, in order, with no options among them. */
  readonly positionals: readonly string[];
  /** A usage error to report before anything runs; null when the parse is clean. */
  readonly error: string | null;
}

const ALIAS: Readonly<Record<string, string>> = { h: "help", m: "message" };

/**
 * @param textAfter verb → how many positionals (the verb itself counts as the first) may precede
 *   its free text. `append` is 2 (verb, dir); `comment`/`reply` are 3 (verb, dir, handle). A verb
 *   absent from this map takes no free text, so options stay legal through its whole argument
 *   list — which is why `read <dir> --comments` and `react ... --off` keep working.
 */
export const parseArgv = (
  argv: readonly string[],
  spec: OptionSpec,
  textAfter: Readonly<Record<string, number>> = {},
): ParsedArgv => {
  const options: Record<string, string> = {};
  const flags = new Set<string>();
  const positionals: string[] = [];
  let parsing = true;
  let error: string | null = null;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;

    // The sentinel ENDS option parsing, so it is only meaningful while option parsing is still
    // happening. Honouring it after parsing has already stopped at a text boundary would swallow
    // a `--` the caller typed as CONTENT -- and `--` is ordinary prose in exactly this tool's
    // content: a document about a command line, an em-dash typed as `--`, a quoted line of
    // shell. That was measured here: `zettel append <rec> hello -- world` wrote "hello world",
    // exit 0. The class this whole parser exists to remove, reintroduced by its own sentinel.
    //
    // Consequence, and it is the right one: inside a verb's free text `--` needs no escaping,
    // because that region is never option-scanned. The sentinel keeps its real job -- protecting
    // a POSITIONAL that starts with a dash, such as `zettel init -- -weird.zettel`.
    if (parsing && a === "--") { parsing = false; continue; }

    // A lone "-" is conventionally data (stdin), never an option.
    if (parsing && a.startsWith("-") && a !== "-") {
      const eq = a.indexOf("=");
      const raw = (eq === -1 ? a : a.slice(0, eq)).replace(/^--?/, "");
      const name = ALIAS[raw] ?? raw;
      if (spec.value.includes(name)) {
        const v = eq === -1 ? argv[++i] : a.slice(eq + 1);
        if (v === undefined) error ??= `--${name} needs a value`;
        else options[name] = v;
        continue;
      }
      if (spec.boolean.includes(name)) { flags.add(name); continue; }
      // Loud, not ignored. A silently-dropped `--butlr http://…` is a command that did something
      // other than what was asked while reporting success. The escape is named in the message,
      // because a refusal a caller cannot act on is a dead end rather than a guard.
      error ??= `unknown option ${a} (if it is an argument that starts with a dash, put -- before it)`;
      continue;
    }

    positionals.push(a);
    const verb = positionals[0];
    const stop = verb === undefined ? undefined : textAfter[verb];
    if (stop !== undefined && positionals.length >= stop) parsing = false;
  }

  return { options, flags, positionals, error };
};

/**
 * EVERY option this CLI knows, in one place, so nothing has to guess.
 *
 * Exported rather than inlined at the dispatch site because the gate in
 * test/option-boundary.test.ts parameterises over THIS list: a newly added option is
 * automatically covered by the "survives as prose" gate, instead of being covered only if
 * whoever added it remembered to extend a hand-written array of names.
 */
export const CLI_OPTIONS: OptionSpec = {
  value: [
    "agent", "server", "port", "butler-port", "block", "thread", "context", "since", "changes",
    "message", "before", "after", "reading", "old", "new", "at", "expect", "set", "unset", "resume",
    "blocks", "batch", "codex-thread", "max-turns", "state-dir", "config-dir", "runner", "account", "command", "seat",
  ],
  boolean: [
    "help", "authors", "handles", "comments", "unanswered", "show-deleted", "markdown", "marks", "off", "no-browser",
    "repo", "claude", "user", "check", "wake-on-agents", "next", "json", "global", "require-fresh",
    // `zettel serve --stop` / `--status`: finding and ending the one long-lived process. Declared
    // here rather than parsed inside the verb, because that is the whole point of this table --
    // one extractor for every option means a second option cannot invent a second convention.
    "stop", "status",
  ],
};

/**
 * Where each free-TEXT verb's prose begins, counted in positionals (the verb itself is the
 * first). A verb absent from this map takes no free text, so options stay legal through its
 * whole argument list -- which is why `read <dir> --comments`, `react ... --off`, and
 * `edit ... --no-browser` keep working unchanged.
 */
export const TEXT_AFTER: Readonly<Record<string, number>> = {
  append: 2,  // verb, dir
  post: 2,    // verb, dir -- no handle: the text is to the record itself
  image: 3,   // verb, dir, source file
  comment: 3, // verb, dir, block-handle
  revise: 3,  // verb, dir, block-handle
  reply: 3,   // verb, dir, thread-handle
  answer: 3,  // verb, dir, thread-handle/reply-handle/wake-file
};

/**
 * Verbs that accept `-m/--message` -- a one-line claimed intent stamped on the write's
 * txn(s). One list, so the gate in test/help.test.ts can hold it against every verb's
 * advertised usage line: a verb in this set must advertise `[-m <message>]`, and a verb
 * that advertises it must be in this set. `post` was missing here even though `help.ts`
 * advertised it and `cmdPost` already threaded `message` through -- that gap is why this
 * moved out of `main` and got a gate.
 */
export const MESSAGE_VERBS: ReadonlySet<string> = new Set([
  "init", "append", "image", "comment", "post", "revise", "remove", "reply", "answer", "resolve",
  "react", "retract", "mark", "rule", "archive", "unarchive",
]);
