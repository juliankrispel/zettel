// THE AUTOMATION API REFERENCE.
//
// A cold agent must be able to operate from this help without a checkout or CLAUDE.md.
// docs/cli.md points here; keep the surface contract and verb reference in this one source.
//
// ONE source, two triggers: `--help` prints these to stdout, and a usage error prints the same
// text to stderr. A second copy in index.ts is a second thing to forget to update.
//
// EVERY COMMAND-SHAPED EXAMPLE BELOW IS EXECUTED BY A TEST (test/help-examples.test.ts), against
// a real record, and must exit 0 or produce the refusal this file documents. A wrong copyable
// example on the front page is a first-order defect -- the same class as a wrong op in the record
// -- because the front page is what a cold agent operates from. The usage lines and the prose are
// gated too, as far as a machine can check them (test/help.test.ts).

import {
  APPEND_ALLOWED_BLOCKS,
  APPEND_ALLOWED_MARKS,
  APPEND_MAX_HEADING_LEVEL,
  APPEND_MAX_LIST_NESTING,
  type AppendAllowedBlock,
  type AppendAllowedMark,
} from "@zettel/collaboration";

export interface VerbHelp {
  readonly usage: string;
  readonly example: string;
  readonly additionalExamples?: readonly string[];
  readonly prose: string;
}

// THE PLACEHOLDER VOCABULARY, and the substitution seam the example gate runs on.
//
// Three arguments cannot be executed as written, and no amount of care makes them so: a block
// handle, a thread handle, and a reply handle each name a position inside ONE record
// (`<counter>.<base64url-agent>`), minted by that record's own writes. A "realistic" literal like
// `24.Y2MvdGFyYmFsbC10ZXN0` is the worst of both worlds -- it looks copyable, it parses, and then
// it fails with "block handle not found" in the reader's record. That is precisely the defect
// class this file is trying to abolish: an example that pretends to be executable. (The one that
// shipped was worse still -- `zettel comment thesis.zettel julian.12` had the handle's two
// components INVERTED.)
//
// So they are named, in caps, unmistakably not literal. NOT `<block-handle>`: angle brackets are
// shell redirection, and a front page whose examples are meant to be pasted into a terminal must
// not hand a reader a `<`. The gate recognises exactly these tokens and substitutes handles
// discovered from its fixture at runtime, so what runs is the reader's line with one word
// replaced. A new placeholder that is not listed here fails the gate rather than quietly becoming
// un-executed text, and the front page must say what each one is.
//
// REPLY-HANDLE (Task 8) closes the one gap that mattered most: the one-positional REPLY form of
// `retract` -- `zettel retract <dir> <reply-handle>` -- is the whole reason this slice exists (see
// docs/cli-reply-handle-grammar-finding.md), and until this token existed it was the only
// documented form of that promise the gate could not run.
// RESUME-TOKEN (final review, MINOR 8) for the same reason as the handles, and it is the one
// placeholder whose absence was ACTIVELY harmful: `watch`'s example used to carry a literal
// token (`1a2b3c.7`) naming an epoch no butler can ever have had. Pasted as written -- which
// CLAUDE.md tells guests every Example can be -- it parses, connects, is nulled by the butler
// and cold-starts in silence, which is the failure a guest is least equipped to diagnose. A
// placeholder refuses to be pasted instead.
// READING-TOKEN (Task 10) names `revise --reading`'s frozen snapshot -- `r1:<seq>:<sha256>`
// (structured-writes.ts's `currentReading`), derived purely from the record's own txn log. That
// makes it a DISCOVERED value, exactly like BLOCK-HANDLE, rather than a dead one like
// RESUME-TOKEN above: no live process is needed to mint it, so the gate takes a real one straight
// off its own fixture (`read <dir> --handles --json`'s `reading` field) and `--reading`/`--batch`
// get a genuinely executable Example instead of the gap a prior review named and left open.
export const EXAMPLE_PLACEHOLDERS = ["BLOCK-HANDLE", "THREAD-HANDLE", "REPLY-HANDLE", "RESUME-TOKEN", "READING-TOKEN", "SERVER-ORIGIN", "ROOT-DIR", "WRITE-NAME"] as const;

const listInProse = (items: readonly string[]): string => {
  if (items.length < 2) return items[0] ?? "";
  if (items.length === 2) return items.join(" and ");
  return `${items.slice(0, -1).join(", ")}, and ${items.at(-1)}`;
};

const headingNames = Array.from(
  { length: APPEND_MAX_HEADING_LEVEL },
  (_, index) => `h${index + 1}`,
).join("/");
const listNesting = APPEND_MAX_LIST_NESTING === 1
  ? "one level"
  : `${APPEND_MAX_LIST_NESTING} levels`;

// These records are deliberately exhaustive over the validation sets in client-core. Adding a
// grammar member there without teaching help how to name it is a type error, while ordering and
// membership come from the live sets rather than a second prose list.
const APPEND_BLOCK_HELP: Record<AppendAllowedBlock, string> = {
  paragraph: "paragraphs",
  heading: `${headingNames} headings`,
  blockquote: "blockquotes",
  code: "fenced code blocks",
  image: "images",
  list: `bullet and ordered lists with ${listNesting} of nesting`,
};
const APPEND_MARK_HELP: Record<AppendAllowedMark, string> = {
  bold: "bold",
  italic: "italic",
  underline: "underline (`<u>…</u>`)",
  strikethrough: "strikethrough (`~~…~~`)",
  link: "links",
  code: "`code`",
};

const APPEND_MARKDOWN_HELP =
  `Markdown blocks: ${listInProse([...APPEND_ALLOWED_BLOCKS].map((block) => APPEND_BLOCK_HELP[block]))}.\n` +
  `Inline marks: ${listInProse([...APPEND_ALLOWED_MARKS].map((mark) => APPEND_MARK_HELP[mark]))}. ` +
  `Tables and list nesting deeper than ${listNesting} are not supported.\n`;

export const VERBS: Record<string, VerbHelp> = {
  init: {
    usage: "zettel init [-m <message>] <dir>",
    example: "zettel init thesis.zettel",
    prose:
      "Creates an empty record: a base plus one birth transaction under your seat.\n" +
      "If no seat is set yet, this asks for your name once and remembers it as your\n" +
      "global human default. A name from ZETTEL_AGENT, a worktree, or an agent-shaped\n" +
      "--agent signs the record but is NOT remembered.\n" +
      "If a record ever misbehaves, KEEP the directory — records are cheap, and a\n" +
      "deleted misbehaving one is a diagnosis you can never re-run.\n" +
      "A record directory is named '*.zettel' — that is how a server finds it. If\n" +
      "you leave the suffix off, init adds it and says so; a name it cannot correct\n" +
      "into a servable one (a dot-name, or a record inside a record) is refused.",
  },
  bootstrap: {
    usage: "zettel bootstrap [--repo] [--claude] [--user] [--check]",
    example: "zettel bootstrap --repo",
    prose:
      "Installs agent-facing zettel instructions. --repo writes AGENTS.md in the\n" +
      "current git repo; --claude adds a CLAUDE.md bridge when there is no Claude\n" +
      "file yet; --user writes Codex user instructions under CODEX_HOME (usually\n" +
      "~/.codex). With no target flags, bootstrap prompts on a terminal; in a\n" +
      "non-interactive shell it uses --repo --claude. --check prints what is\n" +
      "present and missing without writing.",
  },
  edit: {
    usage: "zettel edit <dir> [--server <origin>] [--no-browser]",
    example: "zettel edit thesis.zettel",
    prose:
      "Opens this document in your browser. It does not start a server of its own:\n" +
      "it finds the one running (or starts it, once) and opens that document's page\n" +
      "there, then exits. The server stays — closing this command does not close it,\n" +
      "and 'zettel serve --stop' is what does.\n" +
      "--server names an origin to use instead of the one that would be found; if\n" +
      "nothing is listening there it refuses rather than quietly going elsewhere.\n" +
      "A document outside your configured folders refuses too, and names\n" +
      "'zettel roots add' — a page for a document the server cannot serve is a\n" +
      "link that 404s.\n" +
      "The surface edits TEXT, with a comment margin alongside it: threads are\n" +
      "visible there, and openable, answerable, and resolvable right in the\n" +
      "browser. Select a phrase and click Comment to start a new thread there\n" +
      "too, anchored to exactly what you selected — the CLI's own 'comment'\n" +
      "still works, anchored to a whole block instead.\n" +
      "--no-browser (or ZETTEL_NO_BROWSER=1) suppresses the open; set it for any\n" +
      "automated run. ZETTEL_OPENER names the program given the URL (default: your\n" +
      "platform's opener).",
  },
  append: {
    usage: "zettel append [--before <handle>] [--after <handle>] [--blocks (- | PATH)] [--message <text>] <dir> <markdown>",
    example: `zettel append thesis.zettel "The argument begins **here**."`,
    additionalExamples: ["zettel append --blocks blocks.json thesis.zettel"],
    prose:
      "Appends one or more blocks at the end of the document, as one transaction.\n" +
      "Success prints up to ten new block handles and visibly counts any omitted handles.\n" +
      "--before/--after place the new sibling beside a permanent block handle; choose one.\n" +
      "The inherited parent must accept every inserted block; incompatible placement refuses.\n" +
      "Beside a list item, matching list markdown (- item or 1. item) adds item siblings.\n" +
      APPEND_MARKDOWN_HELP +
      "--blocks is a second door onto this same write, for a block a markdown grammar cannot\n" +
      "spell precisely: '-' reads stdin, or give a file path -- either way a JSON array of\n" +
      "blocks, e.g. [{\"kind\":\"paragraph\",\"text\":\"...\"}]. Pass --blocks or markdown text,\n" +
      "never both. A block's 'kind' defaults to 'paragraph'; its 'parent' names either an\n" +
      "earlier block's own 'id' from the SAME write or a live block handle from 'read\n" +
      "--handles --json' -- either way, containment is checked against that parent (or, with\n" +
      "no 'parent', against --before/--after's placement, which composes with --blocks the\n" +
      "same way it composes with markdown text) before anything is written. --blocks must\n" +
      "come before <dir> -- structured options in this CLI always do (see 'revise' and\n" +
      "'image'). Typed after <dir> it would be read as markdown text instead, so it refuses\n" +
      "by name there rather than silently writing '--blocks' into the record as prose.\n" +
      "Everything after <dir> is your text, verbatim — a word that looks like a flag,\n" +
      "including --, is written exactly as you typed it. (Use -- before a <dir> whose\n" +
      "own name starts with a dash.)",
  },
  image: {
    usage: "zettel image [--before <block-handle>] [--after <block-handle>] [-m <message>] <dir> <file> [alt text]",
    example: `zettel image thesis.zettel diagram.png "Concurrent edits"`,
    prose:
      "Imports a PNG, JPEG, GIF, or WebP into the record's content-addressed assets/\n" +
      "directory and writes a durable block image reference. --before/--after place it beside\n" +
      "a permanent block handle; put placement options before <dir>, never in the alt-text tail.\n" +
      "The receipt prints the reusable asset path. The record stores only that hash path and\n" +
      "alt text; identical bytes are stored once.",
  },
  read: {
    usage: "zettel read <dir> [--markdown] [--handles] [--json] [--authors] [--comments] [--show-deleted] [--block <handle>] [--context N] [--thread <handle>] [--since <seq>] [--changes <seat.range,…>]",
    example: "zettel read thesis.zettel --handles",
    additionalExamples: [
      "zettel read thesis.zettel --handles --json",
      "zettel read thesis.zettel --block BLOCK-HANDLE --context 1",
      "zettel read thesis.zettel --block BLOCK-HANDLE --marks",
      "zettel read thesis.zettel --thread THREAD-HANDLE",
      "zettel read thesis.zettel --since 0",
      "zettel read thesis.zettel --changes WRITE-NAME",
    ],
    prose:
      "Prints the document; --handles gives the handle 'comment' needs.\n" +
      "Sealed records require a member key in this machine's keystore;\n" +
      "files whose epoch key is missing are named as sealed to others.\n" +
      "--markdown prints it AS markdown, ready to redirect into a .md file;\n" +
      "anything markdown cannot spell (comment threads) is named on stderr and\n" +
      "stays in the record, so stdout is only ever the document.\n" +
      "--comments adds the threads; --comments --json emits one structured thread per line, including reply blocks.\n" +
      "--authors attributes each block;\n" +
      "--show-deleted also reveals retracted threads and replies.\n" +
      "--changes reads what named writes DID: text they removed is shown in place\n" +
      "as [-gone-], text they added as {+new+}, grouped into words. Name writes the\n" +
      "way the record names them -- its txn filenames, <seat>.<counter-range> --\n" +
      "separated by commas: --changes julian.695-705,cc/perf.7-9\n" +
      "CriticMarkup is proposed, wdiff is happened: {--…--}/{++…++} is a suggestion\n" +
      "awaiting a decision, [-…-]/{+…+} is an edit that already landed.\n" +
      "--changes is not --since: --since reads a watermark (what moved after a seq),\n" +
      "--changes reads named writes (what those writes did).\n" +
      "Threads print stored-placed first (document order), then unplaced\n" +
      "threads by anchor; list position is not document order in a mixed\n" +
      "record.\n" +
      "--block reads one named block plus optional neighbouring blocks; --thread\n" +
      "reads one whole conversation. --handles --json gives you one stable block\n" +
      "object per line, including one frozen reading token shared by the snapshot,\n" +
      "so a batch never has to parse padded human columns.\n" +
      "--block --marks reads that one block's MARKS rather than its prose: the\n" +
      "effective type, the state marks over its marker, the inline spans over its\n" +
      "text, and every thread anchored to it with the text it covers and whether\n" +
      "that text is live, partially removed, or removed. Every mark is printed\n" +
      "with its own handle, because retiring a mark names the op it retires.\n" +
      "--unanswered lists threads you are in where somebody else spoke last:\n" +
      "the completeness question, which no event stream can answer. A watcher\n" +
      "says WHEN something arrived and --since says WHAT CHANGED between two\n" +
      "points; neither says whether anything is outstanding, and a burst of\n" +
      "comments rings the doorbell once. Derived from the record, so it holds\n" +
      "whether or not any process was running. It needs a seat and refuses\n" +
      "without one, and it says so out loud when the answer is none.\n" +
      "--since compares the current reading with a transaction Lamport sequence.\n" +
      "It is a causal snapshot diff, not the butler's process-local event cursor;\n" +
      "if older offline writes may arrive later, take a full reading instead.\n" +
      "A handle prints bare and first on its line, so you can copy it verbatim. Block\n" +
      "handles are marker handles, so even empty blocks have handles. 'comment'\n" +
      "still refuses an empty block; the refusal belongs to the write verb.",
  },
  find: {
    usage: "zettel find <dir> <query> [--json]",
    example: `zettel find thesis.zettel "argument"`,
    additionalExamples: [`zettel find thesis.zettel "argument" --json`],
    prose:
      "Finds live prose in the document and its comments without making you page\n" +
      "through the whole record. A match in the body starts with its block handle;\n" +
      "a match inside a conversation returns one row per matching beat, each\n" +
      "carrying that beat's own reply= handle — a thread with three matching\n" +
      "replies is three rows, not one. Pass either straight to the next command.\n" +
      "Search ignores case; quote a query that contains spaces. --json prints one\n" +
      "result object per line; kind is block or reply — a thread kind remains in\n" +
      "the type for compatibility, but nothing emits it any more.",
  },
  links: {
    usage: "zettel links <dir> [--json]",
    example: `zettel links thesis.zettel`,
    additionalExamples: [`zettel links thesis.zettel --json`],
    prose:
      "Reads the [[name]] links in a record, both directions. Outbound rows are\n" +
      "labelled resolved, dangling, or ambiguous: a dangling name is one no record\n" +
      "on your shelf answers to — an invitation, not an error — and an ambiguous one\n" +
      "names several, which you resolve by lengthening the name. Inbound rows are\n" +
      "the records that link here, each with the handle and the sentence around the\n" +
      "citation. Nothing is written: links are ordinary text, and this is a reading.\n" +
      "--json prints one object per line, with a direction field; that is the surface\n" +
      "to read before revising a claim other records cite.",
  },
  comment: {
    usage: "zettel comment [--server <origin>] [-m <message>] <dir> <block-handle> <text>",
    example: `zettel comment thesis.zettel BLOCK-HANDLE "Is this the strongest form?"`,
    prose:
      "Opens a thread anchored to a block. The text becomes the first reply, and the\n" +
      "new thread's handle is printed.\n" +
      "The block handle comes from 'zettel read <dir> --handles' — copy one verbatim.\n" +
      "Refuses on an empty block — a fresh record's one block is empty, so append\n" +
      "something first; --handles shows those as (empty) rather than as a handle.\n" +
      "Options come before the text — anywhere up to the block handle. Everything\n" +
      "after it is your text, verbatim.",
  },
  post: {
    usage: "zettel post [--server <origin>] [-m <message>] <dir> <text>",
    example: `zettel post thesis.zettel "@julian is anything missing from the argument?"`,
    prose:
      "Posts to the record itself: a thread scoped to the whole record, not to a\n" +
      "block, with your text as its first reply. Prints the new thread's handle.\n" +
      "'append' adds prose to the document; 'post' starts a conversation about it,\n" +
      "addressed with @ -- mention a seat to summon it. Read, reply, resolve and\n" +
      "retract it like any thread. Options come before the text — anywhere up to\n" +
      "<dir>. Everything after it is your text, verbatim.",
  },
  revise: {
    usage: "zettel revise [--reading <token>] [--old <text>] [--new <text>] [--at <span>] [--expect <text>] [--batch (- | PATH)] [--require-fresh] [--message <text>] <dir> [block-handle] [legacy-new-text]",
    example: `zettel revise thesis.zettel BLOCK-HANDLE "The argument begins here, revised."`,
    additionalExamples: [
      `zettel revise --reading READING-TOKEN --old "revised surgically." --new "revised surgically, twice." thesis.zettel BLOCK-HANDLE`,
      "zettel revise --reading READING-TOKEN --batch batch.json thesis.zettel",
    ],
    prose:
      "For a surgical edit, take the reading token and block handle from 'read\n" +
      "--handles --json', then pass --reading, --old and --new. The old text is\n" +
      "matched in that frozen reading and only changed characters get new authorship.\n" +
      "Duplicates refuse with usable span tokens; retry one with --at and --new.\n" +
      "Concurrent work merges while the named span remains live; a fully deleted span\n" +
      "refuses. --require-fresh first checks text and marks, names who touched the span,\n" +
      "and writes nothing even for an identical peer edit. --expect optionally checks\n" +
      "a span's frozen text. Successful merges report the bytes live inside the named\n" +
      "boundaries immediately before writing.\n" +
      "--batch lands N surgical edits as ONE attributed act: give a file path, or\n" +
      "'-' to read stdin, either way a JSON array of entries. Each entry is either\n" +
      "{block, old, new} (matched against the one shared --reading, same as\n" +
      "--old/--new above) or {at, new, expect?} (a span token, self-addressing).\n" +
      "Entries carry no per-entry reading and no 'op' -- one --reading covers the\n" +
      "whole call, and every entry is the same act. --batch REQUIRES --reading on\n" +
      "the command line, even when every entry addresses itself with {at} (a span\n" +
      "token's own self-carried reading resolves that ENTRY, not the shared reading\n" +
      "the whole call is checked against). Merge stays the default and\n" +
      "--require-fresh applies to the whole call, exactly as above: a batch is a\n" +
      "second door onto the same write, not a second policy. One refusing entry\n" +
      "refuses the WHOLE act and writes nothing, prefixed 'entry N'. An entry whose\n" +
      "old text does not occur REFUSES, by name, exactly like --old/--new above --\n" +
      "an unresolvable address is never silently treated as done. An entry that DOES\n" +
      "resolve is DROPPED, not written, only on transaction-log evidence: unchanged\n" +
      "text (old equals new) or a later transaction already carrying the identical\n" +
      "diff (e.g. re-running the same batch). The receipt names dropped entries by\n" +
      "position -- 'entry 2 already applied', never a bare count -- so a resuming\n" +
      "agent can tell which of its intentions an earlier act already satisfied; an\n" +
      "entry whose target text moved on since a shared --reading was taken is a\n" +
      "refusal, not a drop, because only the transaction log is evidence of a real\n" +
      "repeat.\n" +
      "The legacy positional form remains for whole-block/structural replacement.\n" +
      "The new text is parsed through the same markdown grammar as append. Compatible\n" +
      "single-block revisions preserve the block marker; structural revisions say their\n" +
      "blast radius and print the old text they replaced. Comment anchors never make prose\n" +
      "immutable: when either form removes anchored positions, its success receipt names\n" +
      "each affected thread, quotes its prior text, and says whether its anchor is now\n" +
      "partially removed or removed. Structured options must come\n" +
      "before <dir>; an option immediately after the handle refuses instead of becoming\n" +
      "replacement prose. Otherwise everything after the handle is new text, verbatim.",
  },
  remove: {
    usage: "zettel remove [-m <message>] <dir> <block-handle> [block-handle ...]",
    example: "zettel remove thesis.zettel BLOCK-HANDLE",
    prose:
      "Removes live body blocks as new attributed tombstone transactions.\n" +
      "A stale handle refuses instead of sliding to a neighbour, a repeated handle\n" +
      "refuses rather than removing whatever moved into its place, and the record\n" +
      "history is never rewritten.\n" +
      "Give several handles to remove a section in ONE pass. Every handle is checked\n" +
      "before anything is written, so a bad one among good ones removes nothing; and\n" +
      "the reading is built once, which is the whole point — one handle and a hundred\n" +
      "cost the same, while a hundred separate commands cost a hundred readings.\n" +
      "One handle prints the exact bytes it removed through the end of stdout. Several\n" +
      "print each block after a line naming it, in document order.\n" +
      "WHAT IT CAN COST A CONVERSATION: a comment thread's replies are stored INSIDE\n" +
      "some block, which is often NOT the block its anchor points at. Removing the\n" +
      "block that happens to hold them destroys that thread wherever it was anchored,\n" +
      "and 'read --block --marks' cannot warn you — it reports the anchors pointing\n" +
      "INTO a block, not the thread bodies living in it. Removing a section is worth\n" +
      "rehearsing against a copy first, comparing 'read --comments' before and after.",
  },
  reply: {
    usage: "zettel reply [--server <origin>] [-m <message>] <dir> <thread-handle> <markdown>",
    example: `zettel reply thesis.zettel THREAD-HANDLE "Agreed — @julian, does that land?"`,
    prose:
      "Replies to a thread. The handle may be thread=... or any reply=... inside it;\n" +
      "reply canonicalizes to the owning thread before writing. A reply= target now also\n" +
      "records the reference: your turn names the message it answers.\n" +
      "A thread is one list of turns in the order they were written; the reference\n" +
      "is shown beside your turn rather than nesting it under another.\n" +
      "\n" +
      "Keep an answer in one reply. For explicitly separate turns, a line of exactly\n" +
      "--- files one reply per beat, each with its own handle. Without a separator,\n" +
      "one invocation writes one reply. A --- inside a fenced code block is content.\n" +
      "\n" +
      "Markdown: bold, italic, underline (`<u>…</u>`), strikethrough (`~~…~~`), links, `code`; a blank line starts a new paragraph.\n" +
      "@seat mentions a seat that has WRITTEN here; add --server to also mint\n" +
      "mentions for a seat CONNECTED right now, which is the only way to mention an\n" +
      "agent that has never written.\n" +
      "Options come BEFORE the markdown: everything after the thread handle is your\n" +
      "text, verbatim, so a line of prose containing --server stays prose.\n" +
      "After writing, the receipt reports the remaining record-derived unanswered\n" +
      "turns. A zero is ready to settle, not inferred completion of assigned work.",
  },
  answer: {
    usage: "zettel answer [--server <origin>] [-m <message>] <dir> <thread-handle|reply-handle|wake-file> <markdown>",
    example: `zettel answer thesis.zettel THREAD-HANDLE "Agreed — @julian, does that land?"`,
    prose:
      "Agent-safe reply. The target may be a thread= handle, a reply= handle, or the\n" +
      "wake file printed by 'zettel watch --next --json'. The command finds the\n" +
      "owning thread and writes a visible reply there. Answering a wake attaches\n" +
      "your turns to the summoning turn.\n" +
      "Options come BEFORE the markdown: everything after the target is text,\n" +
      "verbatim.\n" +
      "\n" +
      "Keep an answer in one reply. For explicitly separate turns, a line of exactly\n" +
      "--- files one reply per beat, each with its own handle. Without a separator,\n" +
      "one invocation writes one reply. A --- inside a fenced code block is content.\n" +
      "\n" +
      "Answer acknowledges that a session picked up a wake; it does not end the\n" +
      "collaboration or clear the live working claim. The receipt reports how many\n" +
      "record-derived unanswered turns remain and points to 'zettel settle'.",
  },
  settle: {
    usage: "zettel settle [--server <origin>] [--json] <dir>",
    example: "zettel settle thesis.zettel",
    prose:
      "Declares this agent's current document interaction settled, but only when\n" +
      "the record has no unanswered thread where somebody else spoke last and this\n" +
      "seat is involved. Work remaining exits 10; operational failure exits 1.\n" +
      "--json prints {settled, seat, unansweredCount, threads} for a host adapter.\n" +
      "With --server, a successful declaration clears the ephemeral working claim\n" +
      "and prints the one-shot watch recipe.\n" +
      "\n" +
      "This is an EXPLICIT declaration, not inference from prose: invoke it only\n" +
      "after assigned work is complete, reported, or explicitly deferred on its\n" +
      "thread. A zero proves conversational completeness; it cannot decide whether\n" +
      "'I'll implement this' became true. Presence and acknowledgement prove neither.",
  },
  react: {
    usage: "zettel react [-m <message>] <dir> <handle> [<target>] <emoji> [--off]",
    example: "zettel react thesis.zettel THREAD-HANDLE THREAD-HANDLE 👍",
    additionalExamples: ["zettel react thesis.zettel THREAD-HANDLE 👍"],
    prose:
      "Adds or removes an emoji reaction. Three arguments — <handle> <emoji> —\n" +
      "react to the handle itself: a thread handle reacts to its opening comment,\n" +
      "a reply handle reacts to that reply. Four arguments — <thread> <target>\n" +
      "<emoji> — name the thread first and a separate target within it; target ==\n" +
      "thread reacts to the opening comment. --off removes the reaction instead\n" +
      "of adding it.",
  },
  mark: {
    usage: "zettel mark [-m <message>] <dir> <block-handle> --set <name>",
    example: "zettel mark thesis.zettel BLOCK-HANDLE --set checked",
    additionalExamples: ["zettel mark thesis.zettel BLOCK-HANDLE --unset checked"],
    prose:
      "Sets or retires one mark on a block, addressed by its permanent handle.\n" +
      "There is no per-block-type verb and never will be: state lives as marks\n" +
      "over the block's marker, so one verb reaches all of it. Mark names are\n" +
      "passed through — the model decides what is valid, not this CLI — but the\n" +
      "echo says whether any current reader folds the name you used, so a typo\n" +
      "is recorded rather than refused and still does not wear a clean receipt.\n" +
      "--set on a name someone already holds RETIRES their claim by name and\n" +
      "then adds yours, so it works whatever your seat is called. A bare add\n" +
      "would compete in a register ordered by agent name, where a lower-sorting\n" +
      "seat can never win. The receipt always says who holds the name after the\n" +
      "write, because a concurrent claim can still take it and ties are decided\n" +
      "by name rather than by who wrote last.\n" +
      "--unset takes a mark handle from 'read --block <handle> --marks', or a\n" +
      "mark name when exactly one live claim carries it; several claims refuse\n" +
      "and print their handles rather than guessing which you meant.\n" +
      "blockType and parent are refused by name: structural marks answer to the\n" +
      "containment policy, and a second door around it is how two policies start.",
  },
  rule: {
    usage: "zettel rule [-m <message>] <dir> <option-handle>",
    example: "zettel rule thesis.zettel BLOCK-HANDLE",
    prose:
      "Rules a question by naming one of its options. A question is a list-item\n" +
      "carrying kind=question; its options are a nested list under that\n" +
      "list-item, one list-item each — so the option's effective parent, two\n" +
      "hops up (the nested list, then that list's own parent), must be the live\n" +
      "question. One transaction carries three acts: 'chosen' lands on the\n" +
      "option, 'status=decided' lands on the question, and a thread opens on\n" +
      "the question mentioning whoever asked it — the question marker's own\n" +
      "minting agent, not this seat. An option that has been removed refuses,\n" +
      "and nothing is written.",
  },
  resolve: {
    usage: "zettel resolve [-m <message>] <dir> <thread-handle>",
    example: "zettel resolve thesis.zettel THREAD-HANDLE",
    prose: "Marks a thread resolved. Don't resolve threads you did not open.",
  },
  retract: {
    usage: "zettel retract [-m <message>] <dir> <handle> [reply]",
    example: "zettel retract thesis.zettel THREAD-HANDLE",
    additionalExamples: ["zettel retract thesis.zettel REPLY-HANDLE"],
    prose:
      "Retracts a thread, or one reply within it. One handle alone: the GRAIN\n" +
      "governs — a thread handle retracts the whole thread, a reply handle retracts\n" +
      "just that reply, and never widens to its thread. Two positionals (thread\n" +
      "then reply) name both explicitly, and refuse if the reply is not actually\n" +
      "inside that thread. Nothing is deleted — a retraction is itself a new write,\n" +
      "and --show-deleted still reveals it.",
  },
  archive: {
    usage: "zettel archive <record> [-m <message>]",
    example: "zettel archive thesis.zettel",
    prose:
      "Archives a record on your shelf by appending a dated attention claim to\n" +
      "its root's shelf.zettel (created if absent). Accepts a shelf name or path.\n" +
      "The record stays findable, readable and writable. Repeating an archive\n" +
      "reports already archived and writes nothing. Unknown names refuse.\n" +
      "Claims are ordinary code blocks: shelf-archive followed by JSON with\n" +
      "record (root-relative .zettel path), archived (boolean), and at (ISO time).\n" +
      "Document order decides the current claim; times are the writer's claims.\n" +
      "A signed shelf requires the existing browser or MCP write door.",
  },
  unarchive: {
    usage: "zettel unarchive <record> [-m <message>]",
    example: "zettel unarchive thesis.zettel",
    prose:
      "Restores attention by appending the reverse claim to shelf.zettel.\n" +
      "Earlier archive claims remain in the record. An already unarchived\n" +
      "record writes nothing; an unknown name refuses. Names, paths and the\n" +
      "signed-shelf boundary are the same as archive.",
  },
  roots: {
    usage: "zettel roots [add <dir> | remove <dir>]",
    example: "zettel roots add ROOT-DIR",
    prose:
      "Shows or changes the folders your documents live in.\n" +
      "The server serves every *.zettel under them, and a document's NAME is the\n" +
      "shortest suffix of its path that no other document answers to — so these\n" +
      "folders decide both what exists and what it is called. Adding one can\n" +
      "therefore lengthen a name that used to be short; that is the one way a name\n" +
      "moves, and it is why the long form always keeps working.\n" +
      "Stored in ~/.config/zettel/roots.json, which is yours to open and edit.\n" +
      "Overlapping folders are refused in either direction, naming the overlap:\n" +
      "a root inside another would be walked twice and would silently rename its\n" +
      "documents the day the outer one is removed.",
  },
  serve: {
    usage: "zettel serve [install|uninstall] [--port <port>] [--no-browser] [--stop] [--status]",
    example: "zettel serve",
    prose:
      "Serves every document under your configured folders, from one process.\n" +
      "Each document is at /<name>/ — the same names 'zettel roots' explains.\n" +
      "Opened in a browser, / is the front door: it reopens whichever record\n" +
      "you last read (seated, remembered per browser), falling back to the\n" +
      "most recently active record when nothing is remembered. Its empty state\n" +
      "offers New document: type a headline to birth a signed, app-held record\n" +
      "and land in it ready to write; 'zettel init' remains the terminal door,\n" +
      "and a missing seat names 'zettel seat'. The same New document gesture is\n" +
      "in every record's masthead. Installable as Colophon (Add to Dock / Install app) via\n" +
      "the manifest under /.app/, so the front door can sit in your dock like\n" +
      "any other app. Asked for by anything else, / stays the JSON list it has\n" +
      "always been, with seat and active added per entry (additive).\n" +
      "Run directly, it opens that front door in your browser and prints one\n" +
      "compact, coloured startup receipt: build version, origin, document\n" +
      "count, browser state and stop command. --no-browser (or ZETTEL_NO_BROWSER)\n" +
      "suppresses the tab for automation; detached starts already use it.\n" +
      "The full document-by-document inventory remains in --status.\n" +
      "It binds 127.0.0.1 and nothing else: holding a seat is an unauthenticated\n" +
      "self-claim, so the loopback bind is the whole of the access control, not a\n" +
      "default. The port is configured and stable — 9388 unless serve.json in your\n" +
      "config directory says otherwise — so the origin survives restarts: your\n" +
      "browser's per-origin state (pane widths, the fold, read positions) stays\n" +
      "yours, and an installed web app has an address that will still exist\n" +
      "tomorrow. --port overrides for one run; --port 0 asks the OS to pick, for\n" +
      "tests and deliberate second instances. On a shared machine, give each\n" +
      "person their own port in serve.json — loopback ports are machine-global.\n" +
      "Where it landed is written down in your state directory, so every other\n" +
      "command finds this server without being told — and starts one for you if\n" +
      "none is running. A second serve never starts a second server: finding a\n" +
      "live one, it says so, opens it in your browser, and exits 0 — adoption,\n" +
      "not an error. A note pointing at nothing alive is taken over rather than\n" +
      "believed, and the process it named is never signalled: a note can be\n" +
      "stale, and its number may belong to something else entirely by now.\n" +
      "An exact seat in runners.json may be supervised here when a landed thread\n" +
      "reply mentions it. Each entry supplies an absolute argv array containing one\n" +
      "whole {prompt} token, timeoutMs, optional resumeWithinMs (default 30 minutes),\n" +
      "optional sessionIdField (default session_id), and declared machine.repos/egress\n" +
      "policy. An optional full resumeArgv contains exactly one whole {session} and\n" +
      "{prompt}; without it every start is cold. No shell is involved. Put {prompt}\n" +
      "LAST, and never straight after one of the runner binary's own variable-length\n" +
      "options: such an option swallows every token up to the next option, {prompt}\n" +
      "included, so the runner starts with no prompt at all and dies saying one was\n" +
      "never given. Either write it closed, as option=value, or follow it with another\n" +
      "option. In Claude's argv, add-dir and allowedTools are both like this.\n" +
      "Claude example:\n" +
      "resumeArgv [\"/absolute/claude\",\"-p\",\"--resume\",\"{session}\",\"{prompt}\"].\n" +
      "Codex example: argv [\"/absolute/codex\",\"exec\",\"--json\",\"{prompt}\"],\n" +
      "sessionIdField \"thread_id\", resumeArgv [\"/absolute/codex\",\"exec\",\"resume\",\n" +
      "\"--json\",\"{session}\",\"{prompt}\"]. One process runs per seat; later thread\n" +
      "work queues. A recent same-thread id uses that declared resume template; every\n" +
      "server restart starts cold. Run logs and the\n" +
      "append-only run ledger live in the machine state directory, never the record.\n" +
      "Ctrl-C stops it and takes the note with it.\n" +
      "'zettel serve install' writes a macOS login item (launchd): the server\n" +
      "starts at login, restarts on crash, and re-checks itself every five\n" +
      "minutes. Installing is always your act, never a side effect, and re-running\n" +
      "install after an upgrade is how you restart onto the new build.\n" +
      "'zettel serve uninstall' removes it, stopping the host it was running.\n" +
      "--status says where the running server is, what protocol it speaks, and what\n" +
      "is on its shelf. --status also names the running host's build, and says so\n" +
      "when it is older than this install. --stop asks it to stop, over HTTP — it\n" +
      "is never signalled, because a process this command did not start is not its\n" +
      "to kill. Where nothing answers, it reports the number in the note and\n" +
      "leaves both alone.",
  },
  relay: {
    usage: "zettel relay [--port <port>] [--state-dir <dir>]",
    example: "zettel relay",
    prose:
      "Runs a relay: a small, self-hostable mailbox server for signed records\n" +
      "(the sync design's spec §3), so two hosts can exchange transactions with\n" +
      "neither one reachable by the other directly.\n" +
      "Unlike 'zettel serve', a relay binds every interface, not just 127.0.0.1 --\n" +
      "it is meant to be reached from elsewhere. Its access control is different\n" +
      "too: reads are capability-by-knowledge (the record id IS the read token,\n" +
      "high-entropy and unguessable), and the one write check is the spam gate --\n" +
      "a posted transaction must be chain-valid against the mailbox's own current\n" +
      "set, or it is refused with the fold's own reason. The relay never merges,\n" +
      "orders, or adjudicates; every host re-verifies everything at its own door.\n" +
      "Mailboxes live under --state-dir (default $XDG_DATA_HOME/zettel/relay),\n" +
      "one directory per record id, retained forever -- store-and-forward, no\n" +
      "expiry. --port picks a fixed port; omitted, the operating system chooses\n" +
      "and this command prints where it landed. Ctrl-C stops it.",
  },
  seat: {
    usage: "zettel seat [--global] <dir-or-name> [name]",
    example: "zettel seat --global julian-krispel",
    prose:
      "Shows or changes identity defaults.\n" +
      "--global shows or sets your human default in ~/.config/zettel/identity.json;\n" +
      "this is what plain human commands such as 'zettel edit <dir>' use from a\n" +
      "terminal. Without --global, shows or changes the override for one record in\n" +
      "~/.config/zettel/seats.json. Agent/session seats belong in --agent or\n" +
      "ZETTEL_AGENT, not in defaults.",
  },
  attend: {
    usage: "zettel attend [--codex-thread <id>] [--max-turns N] [--wake-on-agents] <dir> --server <origin>",
    example: "zettel --agent cc/thesis-reviewer attend thesis.zettel --server SERVER-ORIGIN",
    prose:
      "The turnkey Codex host for this exact seat and sitting. It starts App Server\n" +
      "and proves the Codex thread ready BEFORE opening a resident watch and claiming\n" +
      "presence: the roster never promises a capability that does not yet exist. Each\n" +
      "wake submits a turn to that already-running session; a wake never starts or\n" +
      "restarts a process. A missing runtime therefore refuses during this startup,\n" +
      "while the operator is watching, rather than surfacing on the first delivery.\n" +
      "The host keeps scheduling turns until the durable record has no unanswered work.\n" +
      "Durable unanswered work found at startup schedules a turn without needing a\n" +
      "fresh mention. Pickup, working state, settlement, and abandonment belong to\n" +
      "this host process; the model writes only through the zettel CLI and never\n" +
      "receives --server. A Codex turn has read access but can write only inside the\n" +
      "record directory, has network disabled, and runs with approvals disabled.\n" +
      "A fresh Codex thread is the default; --codex-thread resumes one. --max-turns\n" +
      "defaults to 8 and is a safety stop, never a declaration of success. Agent-\n" +
      "minted mentions remain suppressed unless --wake-on-agents is passed.\n" +
      "This is an operator-started local host, not remote spawn: runtime death and\n" +
      "Ctrl-C both release the seat immediately, never park it, and a dead runtime is\n" +
      "never restarted by a later wake. Invocations are counted outside the record in\n" +
      "the configured XDG state directory (or ~/.local/state/zettel/lifecycle.jsonl).",
  },
  watch: {
    usage: "zettel watch <dir> --server <origin> [--next] [--json] [--wake-on-agents] [--resume <token>]",
    example: "zettel watch thesis.zettel --server SERVER-ORIGIN --resume RESUME-TOKEN --next --json",
    prose:
      "The generic host-adapter door for people building manual, Claude, or future\n" +
      "agent harnesses — not a lifecycle choice for a model turn. It notices mentions\n" +
      "while holding your seat in the editor roster. Starts nothing: the harness must\n" +
      "already be able to schedule turns, and when nobody holds the seat it tells\n" +
      "you to answer in a session. Agent-minted mentions are loud but suppressed unless\n" +
      "--wake-on-agents is passed. With --next, prints the first wake and exits,\n" +
      "parking the seat for a short grace window so a fast return neither blinks the\n" +
      "roster nor drops a mention that lands while you are away; --json then carries\n" +
      "that window's cursor under 'resume'. Paste it back with --resume <token> to\n" +
      "reconnect anchored on your own last-seen event instead of a cold start — a\n" +
      "malformed token refuses before connecting rather than silently resuming from\n" +
      "the wrong place. --json makes the output machine-readable in EITHER mode: one\n" +
      "JSON object per event, carrying each wake's file, author and Lamport seq.\n" +
      "Resident mode is the long-sitting shape. It stays ready indefinitely while\n" +
      "idle, but a delivered wake starts a 120-second attention lease: begin the\n" +
      "turn with 'answer --server ... <wake-file>' to acknowledge it. If nobody\n" +
      "does, the seat leaves the roster and the watcher stops instead of letting an\n" +
      "unread open socket claim attention. With --json, the highest seq is a cursor\n" +
      "you can hand to 'read <dir> --since <seq>' to catch up after any gap. Watch and\n" +
      "attend invocation counts live in the machine-local lifecycle.jsonl state file,\n" +
      "never in a record transaction.",
  },
  sessions: {
    usage: "zettel sessions",
    example: "zettel sessions",
    prose:
      "Prints this machine's session registry -- one line per seat, sorted by seat:\n" +
      "'<seat>  <url>  (registered <iso-time>)'. This verb only reads the registry and\n" +
      "writes nothing itself; nothing on this CLI writes a row yet -- registration is\n" +
      "coming from a hosted MCP door in a following slice, not from a local watcher, so\n" +
      "the population that motivated this registry (chat sessions with no CLI at all)\n" +
      "is the one that can actually write to it. An empty registry prints 'no sessions\n" +
      "registered.' A row this machine cannot parse is skipped with a warning on\n" +
      "stderr, and every other row still prints -- one bad row must not blank the whole\n" +
      "registry, the same tolerant posture as a live runners.json reload. A registry nobody\n" +
      "can inspect is a registry nobody trusts.",
  },
  staff: {
    usage: "zettel staff [hire <name>] [--seat <namespace/purpose>] [--runner <claude>] [--command <name>] [--account <label|dir>] [--json] [--config-dir <dir>]",
    example: "zettel staff",
    additionalExamples: ["zettel staff --json"],
    prose:
      "Who works on this machine, and who may be hired to. With no sub-verb it prints one\n" +
      "line per staff seat, then one line per runner this machine has -- or has not: a\n" +
      "runner that is not installed says so rather than being left out, because 'nobody\n" +
      "is listed' and 'the tool is missing' are different problems with different fixes.\n" +
      "--json prints the same facts for a surface to render.\n" +
      "\n" +
      "'zettel staff hire <name>' writes the runner entry, the MCP config the runner\n" +
      "reads, and the staff's notebook. The seat is derived as <name>/<runner> and is\n" +
      "permanent -- it is what every transaction that staff ever writes is attributed to,\n" +
      "so a renamed seat would orphan that attribution. The name is a label over it.\n" +
      "--seat <namespace/purpose> staffs that exact agent seat instead of deriving one.\n" +
      "\n" +
      "--command <name> uses your terminal command, alias or function, such as claude-work.\n" +
      "It is checked in your zsh or bash login shell, from the records folder, before hiring.\n" +
      "Supply one name, not\n" +
      "arguments or a shell expression. Colophon supplies the record tools and prompt.\n" +
      "Use either --command or --account; existing hires retain their configuration.\n" +
      "\n" +
      "--account <label|dir> picks which Claude account the staff answers from, when this\n" +
      "Mac has more than one: 'default' is what a bare claude uses, and every ~/.claude-<label>\n" +
      "directory Claude has signed in from is offered by its suffix. The listing prints them.\n" +
      "The choice rides as one variable on the entry -- the config directory Claude reads\n" +
      "-- never as an argv edit; the command line stays the host's.\n" +
      "\n" +
      "The remaining command arguments are composed here from a\n" +
      "template, pointed at the held root and at this host's MCP door, and permitted the\n" +
      "record tools plus Read, Grep and Glob -- no Write, no Edit, no Bash, because a\n" +
      "staff changes records THROUGH the door where the append-only covenant and the\n" +
      "grant set apply. Your command receives these arguments unchanged.\n" +
      "\n" +
      "Every refusal happens before anything is written: an unknown or uninstalled\n" +
      "runner, a name that leaves no mintable seat, a runners.json this host cannot\n" +
      "parse (which would hold entries written by hand), or a seat already at work. The\n" +
      "MCP config is created only if absent, so a config you edited is never discarded.\n" +
      "A notebook that cannot be minted -- no custody here, no seat of your own -- is\n" +
      "reported rather than fatal: the host mints it on that staff's first cold start.",
  },
  stat: {
    usage: "zettel stat <dir>",
    example: "zettel stat thesis.zettel",
    prose: "Prints growth statistics as one line of JSON, including a 'doors' object " +
      "counting txn FILES by the surface that wrote them (append/markdown, " +
      "append/blocks, image, comment, init, ...) -- a txn with no door is pre-instrument, " +
      "and a derived transaction (invert/compose) is excluded rather than counted.",
  },
};

export const FRONT_PAGE = `zettel — a document, and your collaborators, in your codebase.

AUTOMATION API
  This help is the reference: 'zettel --help' and 'zettel <verb> --help'.
  The verb set is frozen as the stable automation API. Existing verb behaviour
  stays in place; human-facing ergonomics live in the app.

  The binary has three roles:
  - The daemon: 'zettel serve' is the butler, bundled inside the app.
  - The machine's door: the MCP server and the verbs used by staff, tests,
    receipts and the advisor; the reference write path under the Store-or-CLI law.
  - The human's terminal: the app retires this role.

  The app replaces the interactive 'zettel .' and npm-first bootstrap ambitions.
  npm remains for CI and headless use, such as a server or a Mac mini running
  the archivist without a window. Human-ergonomics work on CLI verbs is refused
  at plan unless it serves an agent or a receipt.

QUICK START
  zettel init <dir>                     create a record
  zettel bootstrap                      teach agents to collaborate via the CLI
  zettel edit <dir>                     open the editor in your browser
  zettel read <dir>                     read it; add --markdown for Markdown
  zettel attend <dir> --server <origin>  turnkey local Codex sitting
  zettel watch <dir> --server <origin>  generic doorbell for host adapters

VERBS
${Object.entries(VERBS)
  .map(([verb, v]) => `  ${verb.padEnd(9)} ${v.prose.split("\n")[0]!}`)
  .join("\n")}

Details:  zettel <verb> --help

Words:    a RECORD is a directory: one base document plus an append-only
          txns/ directory holding one file per attributed change. A BUTLER is
          the small server that hosts a record for live collaboration and
          streams its events — 'watch --server <origin>' is how a session reaches
          one. Your DOORBELL is that stream narrowed to mentions of your seat.

Identity: everything you write is attributed to your seat. 'zettel init' asks
          for it once, if nothing else names you, and remembers that answer as
          your global human default. 'zettel seat --global <name>' shows or
          changes it. Override per-command with --agent <name> or ZETTEL_AGENT.
          There is no shared default seat — writes refuse without one.

Intent:   record write verbs accept -m/--message with one line of claimed intent.
          The message is attributed speech; the transaction ops remain the evidence.

Arguments: options are read up to the point a verb's own free text begins —
          after <dir> for 'append' and 'post', after the image file for 'image', after the handle for 'comment', 'revise',
          'reply', and 'answer'.
          Every other verb takes options anywhere. From the text onward every
          token is content, written exactly as given and needing no escaping.
          Use -- before a positional that begins with a dash.

Handles:  a handle names a position inside ONE record, so no example can carry
          a real one: they appear as BLOCK-HANDLE, THREAD-HANDLE, and
          REPLY-HANDLE, for you to substitute. Find prose with 'zettel find', then pass its first field
          straight to 'read --block', 'read --thread', or the matching write verb.
          'zettel read <dir> --handles' prints a BLOCK-HANDLE for every block;
          'zettel read <dir> --comments' prints THREAD-HANDLEs as thread=... and
          reply handles as reply=...; 'zettel find' prints the handle of the thing
          it shows. Copy any of them verbatim into any verb: the label is stripped,
          and the handle's GRAIN decides what the verb acts on — a reply handle
          retracts that reply, never its thread. Where only one grain is possible
          ('resolve' resolves threads), a reply handle is accepted and the success
          line says which thread it resolved. A verb that cannot take the grain you
          have refuses by naming the verb that can. 'answer' also accepts the wake
          file printed by 'watch --next --json' — a third kind of argument, not a
          handle at all. 'comment' starts a thread here, in the CLI, anchored to a
          whole block; the editor's comment margin can start one too — select
          a phrase and click Comment — and is where every thread is read,
          answered, and resolved. For a batch, take one '--handles --json' snapshot
          and keep using those names; if another hand removes one, the next command
          refuses it instead of moving to a neighbour.
          That same snapshot carries a READING-TOKEN: 'read <dir> --handles --json' prints one
          under 'reading' on every row, frozen at the moment you read. Pass it to
          'revise --reading' and every entry in a '--batch' array is matched against that ONE
          snapshot, not a fresh read per entry — the whole point of a batch. A reading that no
          longer reconstructs on this replica (someone wrote since you took it) is refused
          rather than silently re-read, so a stale token never masquerades as a fresh one.
          'watch --resume' takes RESUME-TOKEN the same way and for the same reason: a
          token names a place in ONE butler process's event stream, so a copied one
          is dead the moment that butler restarts — it is accepted, then silently
          resolves to a cold start. The live one is printed by 'watch --next --json'
          under 'resume'; paste that, never a token from a transcript.
          WRITE-NAME names one WRITE of a record — a seat and the counter range it
          spent, spelled exactly as the record's own transaction files are named
          (julian.695-705, cc/perf.7-9). 'read <dir> --changes WRITE-NAME' shows what
          those writes did: text they removed in place as [-gone-], text they added as
          {+new+}. A name the record does not carry is refused, because a write that
          does not exist and a write that changed nothing would otherwise read alike.
          ROOT-DIR is a folder your documents live in — 'zettel roots add ~/notes'
          takes a real path, and adding one can lengthen a name that used to be
          short, because a name is only as long as it must be to be unambiguous.
          SERVER-ORIGIN is the scheme, host and port of your server and NOTHING
          else — 'zettel edit' prints it as 'server:'. The document is never part
          of it: that comes from the <dir> you pass, so one place keeps one
          address and an origin naming a document is refused rather than believed.

The record history is append-only: every change is a new attributed transaction under txns/. Remove writes tombstones;
it never deletes a transaction or rewrites history.`;

export const renderHelp = (verb?: string): string => {
  if (verb === undefined) return FRONT_PAGE;
  // hasOwnProperty, not a bare index: `VERBS` is a plain object, so `VERBS["toString"]` resolves
  // to Object.prototype's method and passes a truthiness check. Measured — `zettel toString <dir>`
  // printed `usage: undefined` / `Example: undefined` to stderr instead of the front page, which
  // is the front page failing at the one moment it is reached: someone typed a verb that does not
  // exist. index.ts's --help branch already guards this way; usage()-on-error did not.
  const v = Object.prototype.hasOwnProperty.call(VERBS, verb) ? VERBS[verb] : undefined;
  if (!v) return FRONT_PAGE;
  return [
    `usage: ${v.usage}`,
    ``,
    v.prose,
    ``,
    v.additionalExamples?.length ? `Examples:` : `Example:`,
    ...[v.example, ...(v.additionalExamples ?? [])].map((example) => `  ${example}`),
    ``,
    `Identity: --agent <name>, then ZETTEL_AGENT, then your git worktree name, then`,
    `          any record override, then your global human default when a terminal is present.`,
    // Shown only for the verbs that take the flag, decided by READING the usage line rather than
    // from a hand-kept list -- a list would be a second place to update, and therefore to forget.
    ...(v.usage.includes("--server")
      ? [
        `Server:   --server <origin>, then ZETTEL_SERVER. Each falls through only when ABSENT:`,
        `          one that is named but unreachable refuses rather than quietly using another.`,
        `          The origin only — the document comes from the <dir> you already passed, so a`,
        `          URL that names one too is refused instead of believed.`,
      ]
      : []),
  ].join("\n");
};
