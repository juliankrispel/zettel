// tools/newsprint/web/shelf-state.ts
//
// WHY IS THIS RECORD WHERE IT IS -- phase two of the shelf, kept DOM-free because both of its
// interesting answers are failures, and a failure you can only observe by rendering it is a
// failure nobody writes a test for. Same discipline as documents.ts, which this file sits beside.
//
// ABSENCE REFUSES; IT NEVER SUBSTITUTES. `fetchShelfState` cannot throw -- a rejected poll must
// not take the pane's render down -- and the cheap way to get that is `catch { return [] }`,
// which is exactly the defect. An empty list is a CLAIM: the server was reached and nothing is
// owed. A failed read has no claim to make, so it carries a sentence instead.

/** §4's table as it crosses the wire. The PROSE is built here; the server sends structure. */
export type ShelfStateReason =
  | { readonly rule: "here"; readonly seats: readonly string[] }
  | { readonly rule: "owed"; readonly count: number; readonly counterpart: string; readonly others: number }
  | { readonly rule: "open"; readonly count: number }
  | { readonly rule: "quiet"; readonly since: string }
  | { readonly rule: "silent" }
  | { readonly rule: "unknown"; readonly detail: string };

/** What moved in a record: who wrote what, never who has read it. See `shelf-state-kernel.ts`. */
export interface RecordActivity {
  readonly edits: readonly { readonly file: string; readonly seat: string }[];
  readonly truncated: boolean;
  readonly retitledBy: string | null;
  readonly createdBy: string;
}

export interface ShelfState {
  readonly record: string;
  readonly waiting: boolean;
  readonly reason: ShelfStateReason;
  readonly owed?: { readonly count: number; readonly counterpart: string } | null;
  /** Absent from an older server, null when the sweep could not read the record. */
  readonly activity?: RecordActivity | null;
}

const UNKNOWN = "The shelf's state is unknown, not empty.";

const isStringArray = (value: unknown): value is readonly string[] =>
  Array.isArray(value) && value.every((v) => typeof v === "string");

// THE TAG IS NOT THE PAYLOAD. `{rule: "owed"}` with no `count` or `counterpart` matches the
// discriminant and nothing else -- checking only `rule` lets it through to render "undefined
// threads waiting on you — undefined". Each variant's fields are checked here, same discipline
// as documents.ts's `isMember`.
const isReason = (value: unknown): value is ShelfStateReason => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { rule?: unknown; [key: string]: unknown };
  switch (v.rule) {
    case "here":
      return isStringArray(v.seats);
    case "owed":
      return typeof v.count === "number" && typeof v.others === "number"
        && typeof v.counterpart === "string";
    case "open":
      return typeof v.count === "number";
    case "quiet":
      return typeof v.since === "string";
    case "silent":
      return true;
    case "unknown":
      return typeof v.detail === "string";
    default:
      return false;
  }
};

// THE TAG IS NOT THE PAYLOAD, as `isReason` above. A half-shaped summary would draw a mark whose
// sentence names `undefined` as the person who changed somebody's record, so a summary that is not
// whole is dropped and the row keeps its state without one.
const isActivity = (value: unknown): value is RecordActivity => {
  if (typeof value !== "object" || value === null) return false;
  const v = value as { edits?: unknown; truncated?: unknown; retitledBy?: unknown; createdBy?: unknown };
  if (!Array.isArray(v.edits)) return false;
  const edits = v.edits.every((edit) =>
    typeof edit === "object" && edit !== null
    && typeof (edit as { file?: unknown }).file === "string"
    && typeof (edit as { seat?: unknown }).seat === "string");
  return edits
    && typeof v.truncated === "boolean"
    && (v.retitledBy === null || typeof v.retitledBy === "string")
    && typeof v.createdBy === "string";
};

/** A whole summary is kept, anything else is dropped; the row itself is never rejected for it. */
const activityOf = (value: unknown): RecordActivity | null =>
  isActivity((value as { activity?: unknown } | null)?.activity) 
    ? ((value as { activity: RecordActivity }).activity)
    : null;

const isState = (value: unknown): value is ShelfState =>
  typeof value === "object" && value !== null
  && typeof (value as { record?: unknown }).record === "string"
  && typeof (value as { waiting?: unknown }).waiting === "boolean"
  && isReason((value as { reason?: unknown }).reason);

export const fetchShelfState = async (
  origin: string,
  viewer: string,
  doFetch: typeof fetch = fetch,
  includeArchived = true,
): Promise<{ states: readonly ShelfState[]; error?: string }> => {
  const refuse = (error: string) => ({ states: [], error: `${error} ${UNKNOWN}` });
  let url: string;
  try {
    const built = new URL("/.shelf/state", origin);
    // THE VIEWER IS THE QUESTION, and the server refuses without it. Encoded, because a seat
    // carries a slash (`cc/gloss-review`) and an unencoded one would name a different path.
    built.searchParams.set("as", viewer);
    if (!includeArchived) built.searchParams.set("archived", "0");
    url = built.toString();
  } catch {
    return refuse(`Cannot work out a shelf-state URL from ${JSON.stringify(origin)}.`);
  }
  let response: Response;
  try {
    response = await doFetch(url);
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`Could not reach ${url} for the shelf's state (${detail}).`);
  }
  if (!response.ok) return refuse(`${url} answered ${response.status} for the shelf's state.`);
  let body: unknown;
  try {
    body = await response.json();
  } catch (thrown) {
    const detail = thrown instanceof Error ? thrown.message : String(thrown);
    return refuse(`The shelf's state from ${url} was not readable JSON (${detail}).`);
  }
  const envelope = body as { states?: unknown };
  if (typeof body !== "object" || body === null || !Array.isArray(envelope.states)) {
    return refuse(`The state from ${url} was not a shelf state.`);
  }
  // A REJECTED ENTRY DEGRADES ITS OWN ROW, NOT THE WHOLE SHELF (whole-branch review, F2). The
  // ordinary way this fires is forward compatibility: the kernel gains a `ShelfStateReason`
  // variant this build's `isReason` does not recognise yet, the route emits it for one record,
  // and `every(isState)` used to fail the ENTIRE array over that one row -- every other record on
  // the shelf lost its second line and the band vanished, for a defect that touched one record.
  // Filtering keeps every row that DID parse; only a body where NOTHING parsed (every entry
  // invalid, same as an empty response saying nothing) falls back to a full refusal, because
  // there is then nothing to show and no reason to claim otherwise.
  const valid = envelope.states.filter(isState).map((state) => ({ ...state, activity: activityOf(state) }));
  const dropped = envelope.states.length - valid.length;
  if (dropped === 0) return { states: valid };
  if (valid.length === 0) return refuse(`The state from ${url} was not a shelf state.`);
  return {
    states: valid,
    error: `${dropped} of ${envelope.states.length} records from ${url} answered with a state `
      + `this build does not recognise. Their second line and band membership are unknown, not `
      + `empty; the rest of the shelf's state is shown below.`,
  };
};

/** `["a","b","c"]` -> `"a, b and c"`. An Oxford-less join, because this is a sentence, not a list. */
const andJoin = (parts: readonly string[]): string =>
  parts.length <= 1 ? (parts[0] ?? "")
    : `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** `2026-08-12T09:00:00Z` -> `12 August`. No year: rule 5 fires at seven days, so the year is
 *  noise on every row it can appear on. */
const dayAndMonth = (iso: string): string => {
  const when = new Date(iso);
  return `${when.getUTCDate()} ${when.toLocaleString("en-GB", { month: "long", timeZone: "UTC" })}`;
};

/**
 * §4's sentence for one row. ONE SENTENCE, NEVER TWO -- the table's own rule.
 *
 * Returns null for rule 6, so the view renders no element rather than an empty one: a young
 * record with nothing open has nothing to say and says nothing.
 */
export const stateSentence = (reason: ShelfStateReason, viewer: string): string | null => {
  switch (reason.rule) {
    case "here": {
      // THE READER COMES FIRST AND IS CALLED "you". A roster that names you in third person reads
      // as a stranger's list of strangers.
      const others = reason.seats.filter((seat) => seat !== viewer);
      const here = reason.seats.includes(viewer) ? ["you", ...others] : others;
      if (here.length === 0) return null;
      return `${andJoin(here)} ${here.length === 1 && here[0] !== "you" ? "is" : "are"} here`;
    }
    case "owed": {
      const tail = reason.others > 0 ? ` +${reason.others}` : "";
      return `${plural(reason.count, "thread", "threads")} waiting on you — ${reason.counterpart}${tail}`;
    }
    case "open":
      return `${plural(reason.count, "thread", "threads")} open, none yours`;
    case "quiet":
      return `quiet since ${dayAndMonth(reason.since)}`;
    case "silent":
      return null;
    case "unknown":
      // NOT rule 5's calm. This row's conversation could not be read, and saying "quiet" here is
      // the exact substitution the house law forbids.
      return `this record could not be read — ${reason.detail}`;
  }
};

/** Desktop/zoom ruling: news stays per-device and never changes these sentences. */
export const waitingSentence = (count: number | null): string =>
  count === null ? "Colophon isn't reachable"
    : count > 0 ? `${count} waiting on you` : "Nothing waiting on you";

/** Same wire debt as the tray: all reported records, independent of band/presence. */
export const owedCount = (read: { states: readonly ShelfState[]; error?: string }): number | null => {
  if (read.error !== undefined) return null;
  let count = 0;
  for (const state of read.states) {
    if (state.owed === null) continue;
    const owed = state.owed;
    if (owed === undefined || !Number.isSafeInteger(owed.count) || owed.count <= 0
      || typeof owed.counterpart !== "string" || owed.counterpart.trim() === "") return null;
    count += owed.count;
    if (!Number.isSafeInteger(count)) return null;
  }
  return count;
};
