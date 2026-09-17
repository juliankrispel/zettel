// tools/newsprint/web/documents.ts
//
// WHAT IS ON THIS SERVER, AND WHICH ONE AM I READING. The two questions behind the left pane's
// document list, kept DOM-free because both of their interesting answers are failures, and a
// failure you can only observe by rendering it is a failure nobody writes a test for.
//
// The shelf is already served: the butler answers `GET /` with a JSON array of `{name, path, root}` to
// any caller that does not explicitly ask for `text/html` (`tools/butler/src/serve.ts`, the
// `pathname === "/"` branch). So this module invents no protocol. What it adds is the discipline
// around the answer.
//
// ABSENCE REFUSES; IT NEVER SUBSTITUTES. `fetchDocuments` cannot throw -- a rejected poll must not
// take the pane's render down with it -- and the cheap way to get that is `catch { return [] }`,
// which is exactly the defect this file exists to prevent. An empty list is a CLAIM: it says the
// server was reached and it is serving nothing. A failed read has no claim to make, so it carries
// a sentence instead, and the view is obliged to print it. Every refusal below therefore returns
// BOTH an empty list and a reason, and no path returns an empty list silently.

/** One document on the shelf, exactly as the butler publishes it. */
export interface ShelfDocument {
  readonly copies?: readonly string[];
  /** The shortest string that addresses this document on this server. Served at `/<name>/`. */
  readonly name: string;
  /** Absolute realpath of the `*.zettel` directory -- provenance, for the reader who has two. */
  readonly path: string;
  /** The configured root that owns this document. Empty only when talking to an older server. */
  readonly root: string;
  /**
   * When this record last changed, as the server saw it. ISO-8601, or absent.
   *
   * NOT A CLAIM, and that is the difference from every other time this app shows. A transaction's
   * `meta` time is whatever clock the writer felt like carrying and nothing verifies it, which is
   * why `formatClaimedTime` says "time unclaimed" rather than filling the gap. This one is the
   * server's own observation of its own filesystem, so it can be ordered on and stated plainly.
   * Absent when talking to a server older than the field.
   */
  readonly active?: string;
  readonly regime?: "sealed" | "clear";
  readonly title?: string;
}

export interface DocumentsAnswer {
  readonly docs: readonly ShelfDocument[];
  readonly error?: string;
}

const searchText = (value: string): string => value
  .trim()
  .toLowerCase()
  .normalize("NFKD")
  .replace(/[\\/\s._-]+/g, " ")
  .trim();

/**
 * A small, deterministic fuzzy score. Lower is better; null means no ordered match.
 *
 * Exact, prefix, path-segment prefix and substring matches get distinct bands. The final band is
 * an ordered subsequence (`nrm` finds `notes/roadmap`), charged for every skipped character so a
 * compact match beats a scattered one. This is deliberately shelf-scale arithmetic rather than
 * a search dependency: the butler has already done the expensive filesystem walk, and this code
 * ranks the handful of names it returned.
 */
const textMatchRank = (rawValue: string, rawNeedle: string): number | null => {
  const value = searchText(rawValue);
  const needle = searchText(rawNeedle);
  if (needle === "") return 0;
  if (value === needle) return 0;
  if (value.startsWith(needle)) return 100 + value.length - needle.length;

  const segment = value.split(" ").findIndex((part) => part.startsWith(needle));
  if (segment >= 0) return 200 + segment;

  const contained = value.indexOf(needle);
  if (contained >= 0) return 300 + contained;

  let cursor = -1;
  let first = -1;
  let skipped = 0;
  for (const character of needle) {
    const next = value.indexOf(character, cursor + 1);
    if (next < 0) return null;
    if (first < 0) first = next;
    if (cursor >= 0) skipped += next - cursor - 1;
    cursor = next;
  }
  return 400 + first + skipped;
};

/**
 * Filter and rank the shelf for Quick Find.
 *
 * The published name is the primary identity. Its readable tail gets a small courtesy (so
 * `margin` finds `notes/margin`), while root and absolute path are lower-priority provenance: a
 * reader can type the project folder they remember without that filesystem detail outranking a
 * document whose actual name matches. Equal scores retain the server's shelf order.
 */
export const matchingDocuments = (
  docs: readonly ShelfDocument[],
  query: string,
): readonly ShelfDocument[] => {
  const needle = searchText(query);
  if (needle === "") return docs;

  return docs
    .map((doc, index) => {
      const tail = doc.name.split("/").filter(Boolean).at(-1) ?? doc.name;
      const withOffset = (rank: number | null, offset: number): number | null =>
        rank === null ? null : rank + offset;
      const ranked = [
        textMatchRank(doc.name, needle),
        withOffset(textMatchRank(tail, needle), 25),
        withOffset(textMatchRank(doc.root, needle), 1_000_000),
        withOffset(textMatchRank(doc.path, needle), 2_000_000),
      ].filter((rank): rank is number => rank !== null);
      return { doc, index, rank: ranked.length === 0 ? null : Math.min(...ranked) };
    })
    .filter((entry): entry is { doc: ShelfDocument; index: number; rank: number } => entry.rank !== null)
    .sort((a, b) => a.rank - b.rank || a.index - b.index)
    .map((entry) => entry.doc);
};

/**
 * Every refusal ends the same way, and that is deliberate rather than a copied string.
 *
 * The reader's next action depends entirely on which of two things happened, and the two look
 * identical on screen unless something says so out loud. This clause is the something.
 */
const UNKNOWN = "The list is unknown, not empty.";

interface WireShelfDocument {
  readonly copies?: readonly string[];
  readonly name: string;
  readonly path: string;
  /** Optional for a live server from before grouped navigation shipped. */
  readonly root?: string;
  readonly active?: string | null;
  readonly regime?: "sealed" | "clear";
  readonly title?: string;
}

const isDocument = (value: unknown): value is WireShelfDocument =>
  typeof value === "object" && value !== null
  && typeof (value as { name?: unknown }).name === "string"
  && typeof (value as { path?: unknown }).path === "string"
  && ((value as WireShelfDocument).copies === undefined
    || (Array.isArray((value as WireShelfDocument).copies)
      && (value as WireShelfDocument).copies!.every((name) => typeof name === "string")))
  && ((value as { root?: unknown }).root === undefined
    || typeof (value as { root?: unknown }).root === "string")
  && ((value as { active?: unknown }).active === undefined
    || (value as { active?: unknown }).active === null
    || typeof (value as { active?: unknown }).active === "string");

const messageOf = (thrown: unknown): string =>
  thrown instanceof Error ? thrown.message : String(thrown);

const rootsFrom = (value: unknown): readonly string[] => {
  if (typeof value !== "object" || value === null) return [];
  const roots = (value as { roots?: unknown }).roots;
  return Array.isArray(roots) && roots.every((root) => typeof root === "string") ? roots : [];
};

const rootFor = (path: string, roots: readonly string[]): string => {
  const normalizedPath = path.replaceAll("\\", "/");
  return [...roots]
    .sort((a, b) => b.length - a.length)
    .find((root) => {
      const normalizedRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
      return normalizedPath === normalizedRoot || normalizedPath.startsWith(`${normalizedRoot}/`);
    }) ?? "";
};

/**
 * Fetch the shelf. Never throws.
 *
 * The origin is RESOLVED against `/`, not concatenated with it. This page's own URL is `/<name>/`,
 * so a caller passing `location.origin` and a caller passing `location.href` must both end up
 * asking for the server root -- concatenation would ask `/<name>//`, which is a path inside the
 * document and would 404 into a refusal sentence blaming the server for the caller's arithmetic.
 */
export const fetchDocuments = async (
  origin: string,
  doFetch: typeof fetch = fetch,
  includeArchived = true,
): Promise<DocumentsAnswer> => {
  let url: string;
  try {
    url = new URL(includeArchived ? "/" : "/?archived=0", origin).toString();
  } catch {
    // Refused BEFORE any request. A URL that cannot be built is not a network failure, and
    // reporting it as one would send the reader to look at a server that was never asked.
    return { docs: [], error: `Cannot work out a document-list URL from ${JSON.stringify(origin)}. ${UNKNOWN}` };
  }

  let response: Response;
  try {
    response = await doFetch(url);
  } catch (thrown) {
    // The underlying message is carried through rather than replaced. "Failed to fetch" and
    // "ECONNREFUSED" send a reader to different places; a house sentence that swallows both
    // sends them nowhere.
    return { docs: [], error: `Could not reach ${url} for the document list (${messageOf(thrown)}). ${UNKNOWN}` };
  }

  if (!response.ok) {
    // The status is IN the sentence: a 503 says the butler is up and refusing, a 404 says this
    // build is talking to something that is not a butler at all.
    return { docs: [], error: `${url} answered ${response.status} for the document list. ${UNKNOWN}` };
  }

  let body: unknown;
  try {
    body = await response.json();
  } catch (thrown) {
    return { docs: [], error: `The document list from ${url} was not readable JSON (${messageOf(thrown)}). ${UNKNOWN}` };
  }

  // THE SHAPE IS CHECKED, NOT ASSERTED. `body as ShelfDocument[]` compiles for `{error: "..."}`
  // and for a string, and both iterate to zero rows -- which is how a server's complaint becomes
  // the pane calmly reporting that no documents exist.
  if (!Array.isArray(body) || !body.every(isDocument)) {
    return { docs: [], error: `The document list from ${url} was not a list of documents. ${UNKNOWN}` };
  }

  if (body.length === 0) return { docs: [] };

  let roots: readonly string[] = [];
  if (body.some((doc) => doc.root === undefined)) {
    // Compatibility is useful here, not theoretical: replacing a global install updates the
    // static Newsprint bundle while an already-running butler can still speak the previous shelf
    // shape. Ask that server's existing handshake for roots rather than rendering one ungrouped
    // frame until the next restart. A failed metadata read does not erase a shelf we did read;
    // those rows stay available under the explicit "Other documents" group.
    try {
      const rootsResponse = await doFetch(new URL("/.well-known/zettel", url).toString());
      if (rootsResponse.ok) roots = rootsFrom(await rootsResponse.json());
    } catch {
      roots = [];
    }
  }

  return {
    docs: body.map((doc) => ({
      name: doc.name,
      path: doc.path,
      ...(doc.copies === undefined ? {} : { copies: doc.copies }),
      root: doc.root ?? rootFor(doc.path, roots),
      ...(doc.active == null ? {} : { active: doc.active }),
      ...(doc.regime === undefined ? {} : { regime: doc.regime }),
      ...(doc.title === undefined ? {} : { title: doc.title }),
    })),
  };
};

/**
 * The document this page is showing, read off its own pathname. Null when it cannot be told.
 *
 * ALL the segments, not the first. `shelve()` lengthens a name to `notes/margin` the moment two
 * documents answer to `margin`, so a reader that took `segments[0]` would mark the wrong row as
 * current on precisely the shelves where the distinction matters.
 *
 * Decoded, because `location.pathname` is percent-encoded and shelf names are not: comparing them
 * raw silently fails to mark the current row for every document with a space in its name. A
 * pathname that will not decode returns null rather than a guess -- there is no such thing as a
 * partly-known name, and marking the wrong row is worse than marking none.
 */
export const currentDocumentName = (pathname: string): string | null => {
  const segments = pathname.split("/").filter((segment) => segment !== "");
  if (segments.length === 0) return null;
  try {
    return segments.map(decodeURIComponent).join("/");
  } catch {
    return null;
  }
};

/**
 * How long ago a record last changed, as a COLUMN rather than a sentence.
 *
 * "2h", "4d", "18d" -- no "ago", because every row says it and a word repeated down a column is
 * a word nobody reads twice. Past a year it names the year, which is the point at which the
 * count stops meaning anything.
 *
 * An absent or unreadable stamp returns the empty string, not a dash and not "unknown": the
 * column simply has nothing in it for that row, which is the truth and takes no space saying so.
 */
export const shelfAge = (active: string | undefined, now: number = Date.now()): string => {
  if (active === undefined) return "";
  const at = Date.parse(active);
  if (Number.isNaN(at)) return "";
  const delta = Math.max(0, now - at);
  const minute = 60_000, hour = 60 * minute, day = 24 * hour;
  if (delta < minute) return "now";
  if (delta < hour) return `${Math.floor(delta / minute)}m`;
  if (delta < day) return `${Math.floor(delta / hour)}h`;
  if (delta < 365 * day) return `${Math.floor(delta / day)}d`;
  return String(new Date(at).getUTCFullYear());
};

/**
 * The shelf in the order a reader actually wants it: whatever moved most recently, first.
 *
 * ORDER IS NOT GROUPING. This sorts; it does not fold rows into roots. A record with no stamp
 * sorts to the bottom rather than to the top -- an unknown time is not "just now", and treating
 * it as one would put the least-known rows where the most-recent ones belong. Ties fall back to
 * name so the order is total and a repaint cannot reshuffle equal rows.
 */
export const byActivity = (docs: readonly ShelfDocument[]): readonly ShelfDocument[] => {
  const at = (doc: ShelfDocument): number => {
    if (doc.active === undefined) return -Infinity;
    const parsed = Date.parse(doc.active);
    return Number.isNaN(parsed) ? -Infinity : parsed;
  };
  return [...docs].sort((a, b) => at(b) - at(a) || a.name.localeCompare(b.name));
};

/**
 * A test fixture, by convention: any `fixtures` segment in the record's PATH.
 *
 * A PATH RULE, NOT A NAME RULE (the-shelf record: "no mark, no config, a path rule"). The name is
 * the shortest string that tells this record apart on the shelf, so a fixture can be served under
 * a name with no `fixtures/` in it at all -- `homepage-frozen/homepage` and `mixed-record` on the
 * 2026-09-02 shelf -- and a real record under `docs/zettel/` can carry a name that looks like one.
 * Only the path knows where the directory actually lives.
 *
 * What this decides: the browse views leave fixtures out and the foot says how many it left out.
 * Quick Find still ranks the whole shelf, so a fixture that needs reading is one query away.
 */
export const isFixture = (doc: ShelfDocument): boolean =>
  doc.path.split("/").includes("fixtures");

/** One member of a group, with what its name turned out to mean on this shelf. */
export interface ArrangedMember {
  readonly name: string;
  readonly outcome: "resolved" | "ambiguous" | "dangling";
  readonly record?: string;
  readonly candidates?: readonly string[];
}

/** One heading in a shelf record, with its members already resolved by the server. */
export interface ArrangedGroup {
  readonly title: string;
  readonly level: 1 | 2 | 3;
  readonly note: string;
  readonly root: string;
  readonly members: readonly ArrangedMember[];
}

/** A root whose `shelf.zettel` exists and would not load. Its groups are absent and this says why. */
export interface UnreadableShelf {
  readonly root: string;
  readonly detail: string;
}

/**
 * The arrangement, or the reason there is none.
 *
 * SAME LAW AS `fetchDocuments`, and for the same reason: "nobody has arranged anything" and "I
 * could not ask" are different answers, and a caller must be able to tell them apart. Every
 * refusal below returns BOTH empty lists and a sentence.
 *
 * THREE STATES, NOT TWO, all the way to the reader. `groups` is what is arranged; `unreadable`
 * is what somebody arranged and the server could not read; a root in neither is a root nobody
 * has arranged. Folding the middle one into either of the others is the failure this whole
 * envelope exists to prevent -- it would tell a reader "nothing arranged here" about a root
 * whose arrangement is sitting on disk, broken, with nothing on screen to say so.
 */
/** One record somebody has put away, as the arrangement publishes it. */
export interface ArchivedRecord {
  /** The record's current shelf name, or null when the claim's target is no longer on the shelf. */
  readonly name: string | null;
  /** The writer's own claimed time — testimony, never used for ordering. */
  readonly at: string;
}

export const fetchArrangement = async (
  origin: string,
  doFetch: typeof fetch = fetch,
): Promise<{ groups: readonly ArrangedGroup[]; unreadable: readonly UnreadableShelf[]; archived: readonly ArchivedRecord[]; error?: string }> => {
  const UNKNOWN = "The arrangement is unknown, not empty.";
  const refuse = (error: string) => ({ groups: [], unreadable: [], archived: [], error: `${error} ${UNKNOWN}` });
  let url: string;
  try {
    url = new URL("/.shelf/arrangement", origin).toString();
  } catch {
    return refuse(`Cannot work out an arrangement URL from ${JSON.stringify(origin)}.`);
  }
  let response: Response;
  try {
    response = await doFetch(url);
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`Could not reach ${url} for the arrangement (${detail}).`);
  }
  if (!response.ok) return refuse(`${url} answered ${response.status} for the arrangement.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`The arrangement from ${url} was not readable JSON (${detail}).`);
  }
  // THE SHAPE IS CHECKED, NOT ASSERTED -- `body as …` compiles for a string and iterates to zero
  // groups, which is how a server's complaint becomes "nothing is arranged".
  const envelope = body as { groups?: unknown; unreadable?: unknown; archives?: unknown };
  if (typeof body !== "object" || body === null
    || !Array.isArray(envelope.groups) || !envelope.groups.every(isGroup)
    || !Array.isArray(envelope.unreadable) || !envelope.unreadable.every(isUnreadable)) {
    return refuse(`The arrangement from ${url} was not an arrangement.`);
  }
  // ARCHIVES ARE OPTIONAL AND SHAPE-CHECKED, never asserted: the field is absent when nobody has
  // put anything away, and an older server has never heard of it. A row whose `archived` is false
  // is a record that was put away and taken back out -- the claim stays in the record, so the
  // reading has to read the LAST one rather than the presence of any.
  const claims = Array.isArray(envelope.archives) ? envelope.archives : [];
  const archived = claims
    .filter((claim): claim is { name: string | null; at: string; archived: boolean } =>
      typeof claim === "object" && claim !== null
      && (typeof (claim as { name?: unknown }).name === "string" || (claim as { name?: unknown }).name === null)
      && typeof (claim as { at?: unknown }).at === "string"
      && typeof (claim as { archived?: unknown }).archived === "boolean")
    .filter((claim) => claim.archived)
    .map(({ name, at }) => ({ name, at }));
  return { groups: envelope.groups, unreadable: envelope.unreadable, archived };
};

const isMember = (value: unknown): value is ArrangedMember =>
  typeof value === "object" && value !== null
  && typeof (value as { name?: unknown }).name === "string"
  && ["resolved", "ambiguous", "dangling"].includes((value as { outcome?: unknown }).outcome as string)
  && ((value as { record?: unknown }).record === undefined || typeof (value as { record?: unknown }).record === "string")
  && ((value as { candidates?: unknown }).candidates === undefined
    || (Array.isArray((value as { candidates?: unknown }).candidates)
      && (value as { candidates?: unknown[] }).candidates!.every((c) => typeof c === "string")));

const isGroup = (value: unknown): value is ArrangedGroup =>
  typeof value === "object" && value !== null
  && typeof (value as { title?: unknown }).title === "string"
  && typeof (value as { note?: unknown }).note === "string"
  && typeof (value as { root?: unknown }).root === "string"
  && [1, 2, 3].includes((value as { level?: unknown }).level as number)
  && Array.isArray((value as { members?: unknown[] }).members)
  && (value as { members?: unknown[] }).members!.every(isMember);

const isUnreadable = (value: unknown): value is UnreadableShelf =>
  typeof value === "object" && value !== null
  && typeof (value as { root?: unknown }).root === "string"
  && typeof (value as { detail?: unknown }).detail === "string";
