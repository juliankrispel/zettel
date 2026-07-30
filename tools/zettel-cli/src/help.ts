// THE PROTOCOL'S FRONT PAGE.
//
// The bar: a developer who just ran `npx zettel` cold, with no checkout and no CLAUDE.md, can
// get from here to a live co-editing session without reading anything else. CLAUDE.md is not
// demoted by deleting it -- it is demoted by making the guest path complete without it.
//
// ONE source, two triggers: `--help` prints these to stdout, and a usage error prints the same
// text to stderr. A second copy in index.ts is a second thing to forget to update.

export interface VerbHelp {
  readonly usage: string;
  readonly example: string;
  readonly prose: string;
}

export const VERBS: Record<string, VerbHelp> = {
  init: {
    usage: "zettel init <dir>",
    example: "zettel init thesis.zettel",
    prose:
      "Creates an empty record: a base plus one birth transaction under your seat.\n" +
      "If no seat is set yet, this asks for your name once and remembers it. A name\n" +
      "from ZETTEL_AGENT or your worktree signs the record but is NOT remembered —\n" +
      "only a name you chose about this record becomes its default.\n" +
      "If a record ever misbehaves, KEEP the directory — records are cheap, and a\n" +
      "deleted misbehaving one is a diagnosis you can never re-run.",
  },
  edit: {
    usage: "zettel edit <dir> [--port N] [--butler-port N] [--no-browser]",
    example: "zettel edit thesis.zettel",
    prose:
      "Starts the record server and the editing surface, then opens your browser.\n" +
      "Ctrl+C stops both. --no-browser (or ZETTEL_NO_BROWSER=1) suppresses the open;\n" +
      "set it for any automated run.",
  },
  append: {
    usage: "zettel append <dir> <markdown>",
    example: `zettel append thesis.zettel "The argument begins **here**."`,
    prose:
      "Appends one or more blocks at the end of the document, as one transaction.\n" +
      "Subset: paragraphs, # and ## headings, bold, italic, links.\n" +
      "Everything after <dir> is your text, verbatim — a word that looks like a flag,\n" +
      "including --, is written exactly as you typed it. (Use -- before a <dir> whose\n" +
      "own name starts with a dash.)",
  },
  read: {
    usage: "zettel read <dir> [--authors] [--comments] [--show-deleted]",
    example: "zettel read thesis.zettel --comments",
    prose:
      "Prints the document. --comments adds the threads; --authors attributes each\n" +
      "block; --show-deleted also reveals retracted threads and replies.",
  },
  comment: {
    usage: "zettel comment [--butler <url>] <dir> <block-handle> <text>",
    example: `zettel comment thesis.zettel julian.12 "Is this the strongest form?"`,
    prose:
      "Opens a thread anchored to a block. The text becomes the first reply.\n" +
      "Options come before the text — anywhere up to the block handle. Everything\n" +
      "after it is your text, verbatim.",
  },
  reply: {
    usage: "zettel reply [--butler <url>] <dir> <thread-handle> <markdown>",
    example: `zettel reply thesis.zettel abc123.def "Agreed — @julian, does that land?"`,
    prose:
      "Replies to a thread. Markdown: bold, italic, links, `code`; a blank line starts\n" +
      "a new paragraph. @seat mentions a seat that has WRITTEN here; add --butler to\n" +
      "also mint mentions for a seat CONNECTED right now, which is the only way to\n" +
      "summon an agent that has never written.\n" +
      "Options come BEFORE the markdown: everything after the thread handle is your\n" +
      "text, verbatim, so a line of prose containing --butler stays prose.",
  },
  react: {
    usage: "zettel react <dir> <thread> <target> <emoji> [--off]",
    example: "zettel react thesis.zettel abc123.def abc123.def 👍",
    prose: "Adds or removes an emoji reaction. Target == thread reacts to the opening comment.",
  },
  resolve: {
    usage: "zettel resolve <dir> <thread-handle>",
    example: "zettel resolve thesis.zettel abc123.def",
    prose: "Marks a thread resolved. Don't resolve threads you did not open.",
  },
  retract: {
    usage: "zettel retract <dir> <thread> [reply]",
    example: "zettel retract thesis.zettel abc123.def",
    prose:
      "Retracts a thread, or one reply within it. Nothing is deleted — a retraction is\n" +
      "itself a new write, and --show-deleted still reveals it.",
  },
  summon: {
    usage: "zettel summon <dir> <thread-handle> [--as <seat>] [--butler <url>]",
    example: "zettel summon thesis.zettel abc123.def",
    prose:
      "Prints one paste-ready line that hands a thread to an agent. Paste it into a\n" +
      "terminal. The seat travels in the line, so re-running the same line reuses the\n" +
      "same identity. Nothing is written to the record.",
  },
  seat: {
    usage: "zettel seat <dir> [name]",
    example: "zettel seat thesis.zettel",
    prose:
      "Shows the name you write as, and where it came from. With a name, changes it.\n" +
      "Stored in your own config (~/.config/zettel/seats.json), keyed by the record's\n" +
      "path — never inside the record itself, so it cannot travel with a copy of it.",
  },
  watch: {
    usage: "zettel watch <dir> [--butler <url>]",
    example: "zettel watch thesis.zettel --butler http://127.0.0.1:4321",
    prose:
      "Notices mentions of your seat and says who should answer. Starts nothing: when\n" +
      "nobody holds the seat it tells you to summon by hand.",
  },
  stat: {
    usage: "zettel stat <dir>",
    example: "zettel stat thesis.zettel",
    prose: "Prints growth statistics as one line of JSON.",
  },
};

export const FRONT_PAGE = `zettel — a document, and your collaborators, in your codebase.

QUICK START
  zettel init <dir>          create an empty record
  zettel edit <dir>          open the editor in your browser
  zettel summon <thread>     print a command that hands a thread to an agent

VERBS
${Object.entries(VERBS)
  .map(([verb, v]) => `  ${verb.padEnd(9)} ${v.prose.split("\n")[0]!}`)
  .join("\n")}

Details:  zettel <verb> --help

Identity: everything you write is attributed to your seat. 'zettel init' asks
          for it once and remembers it; 'zettel seat <dir>' shows or changes it.
          Override per-command with --agent <name> or ZETTEL_AGENT.
          There is no shared default seat — writes refuse without one.

Arguments: options end at the first positional argument. Use -- before a
          positional that begins with a dash. Everything in content position
          is written exactly as given.

The record is append-only. Every write is one new file under txns/.
Nothing is ever edited or deleted; corrections are new writes.`;

export const renderHelp = (verb?: string): string => {
  if (verb === undefined) return FRONT_PAGE;
  const v = VERBS[verb];
  if (!v) return FRONT_PAGE;
  return [
    `usage: ${v.usage}`,
    ``,
    v.prose,
    ``,
    `Example:`,
    `  ${v.example}`,
    ``,
    `Identity: --agent <name>, then ZETTEL_AGENT, then your git worktree name, then`,
    `          the seat stored for this record in ~/.config/zettel/seats.json.`,
  ].join("\n");
};
