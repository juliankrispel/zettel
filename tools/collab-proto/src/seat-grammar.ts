// THE SEAT GRAMMAR — one rule, one file, and every door routes through it.
//
// A seat is ONE OR TWO SEGMENTS of `[a-z0-9][a-z0-9-]*` (no leading or trailing hyphen),
// joined by AT MOST ONE `/`, with a total length cap of 64.
//
// WHY THIS SHAPE, and why it is a grammar rather than a list of checks:
//
// It admits every seat this project's live record has ever minted — `julian`,
// `julian-check`, `claude-cowork`, `advisor/cli`, `import/html`,
// `cc/confident-pasteur-d734d6` — and it structurally excludes every hazard we measured:
//
//   * NO WHITESPACE. `Julian Krispel` is the single most probable string a stranger types
//     at "Who are you?". It used to be accepted, put in the surface URL as `agent=`, POSTed
//     as `?name=Julian%20Krispel.0-17.json`, refused by the record server with 400 — and the
//     browser only console.error'd it, so every keystroke of that session was silently
//     discarded while the CLI reported success.
//   * NO `.` ANYWHERE. This is the load-bearing one. A seat travels inside a txn FILENAME,
//     `<seat>.<counter-range>.json`, where `.` is the field separator. Excluding it from the
//     ALPHABET means `..` traversal and separator collision are impossible BY CONSTRUCTION,
//     not by a check some future reader might forget to run. `--agent "../../evil"` cannot
//     name a path because it cannot name a seat.
//   * NO LEADING `/`, NO SECOND `/`. An absolute path and a deep tree are both unspellable.
//   * LOWERCASE ONLY. Two seats differing in case would be two identities on a case-sensitive
//     filesystem and one identity on a case-insensitive one — the same record, two different
//     author sets, depending on the laptop. That is not a style rule.
//
// READ-TIME TOLERANCE IS PART OF THE RULE. This grammar binds MINTING ONLY. Readers — the
// loader, the renderer, the attribution list, and the record server's SERVING path — accept
// whatever existing records contain, forever. Validity is interpretation at read time, and we
// do not invalidate history. Nothing in this file may be reached from a read path.
//
// WHERE THIS FILE LIVES, AND WHY IT HAS NO IMPORTS. Both the CLI (which mints) and the butler
// (which accepts mints over HTTP) must enforce the SAME rule; two grammars drift into exactly
// the contradiction one grammar exists to resolve. The butler declares zero npm dependencies
// deliberately, so this module has zero imports of its own: importing it by relative path adds
// a source file, not a dependency graph, and the CLI's esbuild bundle inlines it into
// dist/butler.js at build time. It sits in collab-proto because collab-proto already owns the
// other half of the same filename — the counter range (`nextCounterFor`, `TxnFile.name`).

/** Total length cap for a seat, `/` included. */
export const SEAT_MAX_LENGTH = 64;

// One segment: starts and ends alphanumeric, hyphens allowed only in the interior. Written as
// a source string rather than a RegExp literal so the txn-filename pattern below can be BUILT
// from it — the butler derives its filename rule from this, it does not restate it.
const SEGMENT = "[a-z0-9](?:[a-z0-9-]*[a-z0-9])?";

/** The seat pattern, un-anchored, for embedding in a larger expression. */
export const SEAT_PATTERN = `${SEGMENT}(?:\\/${SEGMENT})?`;

const SEAT_RE = new RegExp(`^${SEAT_PATTERN}$`);

/** One sentence a human can act on, printed by every refusal. */
export const SEAT_GRAMMAR =
  "a seat is one or two lowercase segments of letters, digits and interior hyphens, " +
  `joined by at most one '/', at most ${SEAT_MAX_LENGTH} characters ` +
  "(julian, claude-cowork, advisor/cli, cc/quiet-otter)";

/** May this string be MINTED as a seat? Never ask this on a read path. */
export const isMintableSeat = (seat: string): boolean =>
  seat.length <= SEAT_MAX_LENGTH && SEAT_RE.test(seat);

// ---- txn filenames: the same grammar, one field along ------------------------

// `<n>` or `<n>-<m>`, the counter range collab-proto's doc-dir.ts writes and parses.
const RANGE = "\\d+(?:-\\d+)?";

const TXN_NAME_RE = new RegExp(`^${SEAT_PATTERN}\\.${RANGE}\\.json$`);

/**
 * The seat a txn filename names, or null if it is not shaped like one at all.
 *
 * Deliberately tolerant — it is used to report WHICH seat a rejected name carried, so it must
 * be able to parse names the grammar rejects.
 */
export const seatOfTxnName = (name: string): string | null => {
  const m = /^(.*)\.(\d+(?:-\d+)?)\.json$/.exec(name);
  return m === null ? null : m[1]!;
};

/**
 * May this filename be MINTED? True only when the seat half satisfies the grammar above and
 * the counter half is a range token. This is what closes traversal: no accepted name can
 * contain `.` or `..` in its seat, so no accepted name can escape the txns directory.
 */
export const isMintableTxnName = (name: string): boolean => {
  const seat = seatOfTxnName(name);
  return seat !== null && seat.length <= SEAT_MAX_LENGTH && TXN_NAME_RE.test(name);
};

// ---- normalization: a PROPOSAL, never a substitution ------------------------

/**
 * The seat this string most likely meant, or null if nothing survives.
 *
 * THIS FUNCTION'S OUTPUT IS A SUGGESTION. It is confirmed by a human at the interactive
 * prompt and printed (never applied) everywhere else. A silently-normalized seat in a
 * non-interactive context is a name the caller did not choose, signing every transaction they
 * ever write, in a record where attribution can be annotated but never corrected.
 *
 * `Julian Krispel` -> `julian-krispel`; `../../evil` -> `evil`; `Advisor/CLI` -> `advisor/cli`.
 */
export const normalizeSeat = (raw: string): string | null => {
  const parts = raw
    .toLowerCase()
    .split("/")
    .map((p) =>
      p
        .replace(/[^a-z0-9-]+/g, "-") // every foreign character becomes a hyphen
        .replace(/-+/g, "-") // ...and a run of them is one hyphen
        .replace(/^-|-$/g, ""), // ...never at an edge
    )
    .filter((p) => p !== "");
  if (parts.length === 0) return null;
  // More than two segments collapse into two: the first stays a namespace, the rest join with
  // hyphens. `a/b/c` -> `a/b-c`. Dropping the tail instead would silently lose a word.
  const seat = parts.length === 1 ? parts[0]! : `${parts[0]!}/${parts.slice(1).join("-")}`;
  const capped = seat.slice(0, SEAT_MAX_LENGTH).replace(/[-/]+$/, "");
  return isMintableSeat(capped) ? capped : null;
};

/**
 * The refusal text every non-interactive door prints: what was rejected, the rule, and the
 * name we would have suggested — so the caller can retype it as a DECISION.
 *
 * `where` names the door ("--agent", "ZETTEL_AGENT", "~/.config/zettel/seats.json"), because
 * "that seat is invalid" without "and it came from here" leaves a person hunting.
 */
export const seatRefusal = (raw: string, where: string): string => {
  const suggestion = normalizeSeat(raw);
  return (
    `${JSON.stringify(raw)} (${where}) cannot be used as a seat name — ${SEAT_GRAMMAR}. ` +
    (suggestion === null
      ? "Nothing was written."
      : `Did you mean ${JSON.stringify(suggestion)}? Nothing was written — pass the name you ` +
        "want explicitly, so it is a choice you made rather than one a regex made for you.")
  );
};
