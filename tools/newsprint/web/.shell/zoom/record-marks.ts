// tools/newsprint/web/.shell/zoom/record-marks.ts
//
// THE SHELF'S MARKS ARE A PROJECTION, NOT A LEDGER.
//
// ONE LEDGER (main.ts's rule, task-board rows 149 and 164): the device records what this reader
// has seen exactly once, in `attention-persistence.ts` -- `initialized` meta per `[record,
// reader]` scope, plus the transaction filenames read. Everything here reads that store and
// compares it with what the server says moved (`/.shelf/state`'s `activity`). Nothing here
// writes a second opinion, so the shelf and the in-record reading cannot drift apart: reaching a
// passage clears its file in the SAME set the shelf projects from.
//
// THE SERVER NEVER SAYS "UNREAD", and must not: it cannot know what a reader has seen. It says
// who wrote which files; the comparison is the client's. See shelf-state-kernel.ts's
// `RecordActivity` and task-board row 94.
import type { ShelfState } from "../../shelf-state.ts";
import { openAttentionReadLedger } from "../../attention-persistence.ts";

/** What a row shows in its activity column. `unknown` draws nothing at all. */
export type Mark = "new" | "changed" | "quiet" | "unknown";

export interface SeenState {
  /** Records this device has opened as this reader: a scope exists in the attention meta store. */
  readonly opened: ReadonlySet<string>;
  /** record → transaction filenames this reader has read. */
  readonly read: ReadonlyMap<string, ReadonlySet<string>>;
}

/** The names `attention-persistence.ts` opens; this module only ever READS them. */
const DATABASE = "zettel-newsprint";
const VERSION = 1;
const META = "attention-meta";
const READ = "attention-read";

/** Unread edits by anybody but this reader, oldest first -- `activity.edits`' own order. */
const unreadByOthers = (
  state: ShelfState,
  seen: SeenState,
  reader: string,
): readonly { readonly file: string; readonly seat: string }[] => {
  const activity = state.activity ?? null;
  if (activity === null) return [];
  const read = seen.read.get(state.record) ?? new Set<string>();
  return activity.edits.filter((edit) => edit.seat !== reader && !read.has(edit.file));
};

/**
 * What this row shows.
 *
 * ABSENCE REFUSES: a reader whose storage will not open is `unknown`, which draws NOTHING --
 * never "everything is new", which is the shape this failure takes if unread is derived by
 * subtraction (shelf-state.ts's header, on the rule that is deliberately absent server-side).
 */
export const markFor = (state: ShelfState, seen: SeenState | null, reader: string): Mark => {
  if (seen === null) return "unknown";
  if ((state.activity ?? null) === null) return "quiet";
  if (!seen.opened.has(state.record)) return "new";
  return unreadByOthers(state, seen, reader).length > 0 ? "changed" : "quiet";
};

/**
 * Who changed it, for the row's disc and its sentence: the most recent unread writer, and how
 * many OTHER seats are in that unread run. Null when nobody but the reader wrote it.
 */
export const changerOf = (
  state: ShelfState,
  seen: SeenState,
  reader: string,
): { readonly seat: string; readonly others: number } | null => {
  const unread = unreadByOthers(state, seen, reader);
  const newest = unread.at(-1);
  if (newest === undefined) return null;
  const seats = new Set(unread.map((edit) => edit.seat));
  return { seat: newest.seat, others: Math.max(0, seats.size - 1) };
};

const deleteDatabase = (factory: IDBFactory): Promise<void> => new Promise((resolve) => {
  const request = factory.deleteDatabase(DATABASE);
  request.onsuccess = () => resolve();
  request.onerror = () => resolve();
  request.onblocked = () => resolve();
});

const openDatabase = (factory: IDBFactory): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  // `VERSION` and the store names are the ledger's, not a second schema: this opens the SAME
  // database, and never upgrades it -- `onupgradeneeded` is deliberately unhandled here, because
  // the stores belong to attention-persistence.ts.
  const request = factory.open(DATABASE, VERSION);
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("attention IndexedDB open failed"));
  request.onblocked = () => reject(new Error("attention IndexedDB open was blocked"));
});

const allRows = <T>(store: IDBObjectStore): Promise<readonly T[]> => new Promise((resolve, reject) => {
  const request = store.getAll();
  request.onsuccess = () => resolve(request.result as readonly T[]);
  request.onerror = () => reject(request.error ?? new Error("attention ledger read failed"));
});

const readerOf = (scope: string): { readonly record: string; readonly reader: string } | null => {
  try {
    const parsed = JSON.parse(scope) as unknown;
    if (!Array.isArray(parsed) || typeof parsed[0] !== "string" || typeof parsed[1] !== "string") return null;
    return { record: parsed[0], reader: parsed[1] };
  } catch {
    return null;
  }
};

/**
 * Everything this reader has seen, in one pass over the ledger -- NOT one query per row.
 *
 * Null means "this device cannot tell me", which `markFor` turns into no marks at all: a private
 * window, blocked site data, or a browser that refuses the store. It never means "nothing seen".
 */
export const readSeenState = async (
  reader: string,
  factory: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB,
): Promise<SeenState | null> => {
  if (factory === null) return null;
  try {
    const db = await openDatabase(factory);
    try {
      if (!db.objectStoreNames.contains(META) || !db.objectStoreNames.contains(READ)) {
        // A DEVICE WHERE NO RECORD HAS EVER BEEN OPENED HAS NO LEDGER YET -- and this read has
        // just created an EMPTY database at the ledger's own version by asking. Left there, the
        // ledger's own open would find version 1 already current, fire no `upgradeneeded`, and
        // never create its stores: reading would have broken writing. So the husk this call made
        // is removed before anyone sees it, and the answer is an empty ledger, not a refusal.
        db.close();
        await deleteDatabase(factory);
        return { opened: new Set(), read: new Map() };
      }
      const transaction = db.transaction([META, READ], "readonly");
      const metas = await allRows<{ scope: string }>(transaction.objectStore(META));
      const reads = await allRows<{ scope: string; file: string }>(transaction.objectStore(READ));
      const opened = new Set<string>();
      for (const row of metas) {
        const scope = readerOf(row.scope);
        if (scope !== null && scope.reader === reader) opened.add(scope.record);
      }
      const read = new Map<string, Set<string>>();
      for (const row of reads) {
        const scope = readerOf(row.scope);
        if (scope === null || scope.reader !== reader) continue;
        const files = read.get(scope.record) ?? new Set<string>();
        files.add(row.file);
        read.set(scope.record, files);
      }
      return { opened, read };
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
};

/**
 * A DEVICE WITH NO LEDGER AT ALL STARTS QUIET (spec decision 5).
 *
 * A fresh install has opened nothing, so every record on the shelf would read as "new" -- true,
 * and useless: a shelf of twenty rings says nothing about what moved. So the first run records
 * what is already there as seen, exactly as the in-record ledger's own first use does ("history
 * already present is read", attention-persistence.ts). It runs ONLY when the meta store is empty,
 * which is what makes it impossible to run twice and silently swallow real news.
 */
export const baselineFresh = async (
  states: readonly ShelfState[],
  reader: string,
  factory: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB,
): Promise<void> => {
  if (factory === null || states.length === 0) return;
  const seen = await readSeenState(reader, factory);
  if (seen === null || seen.opened.size > 0) return;

  // THROUGH THE LEDGER'S OWN DOOR, not a second writer against its stores. `openAttentionReadLedger`
  // already does exactly this for one record on its first use -- "history already present is read"
  // -- so a fresh device's baseline is that same act, taken for every record the shelf lists
  // before the reader has opened any of them. It also keeps the schema in one file.
  for (const state of states) {
    const ledger = await openAttentionReadLedger({
      indexedDB: factory,
      record: state.record,
      reader,
      initialFiles: (state.activity?.edits ?? []).map((edit) => edit.file),
    });
    await ledger.flushed();
  }
};

/**
 * Acknowledge one record's edits WITHOUT opening it -- the shelf row's "Dismiss".
 *
 * THROUGH THE LEDGER'S OWN DOOR, like `baselineFresh`: `openAttentionReadLedger` is the only
 * writer of that store, and a second one would be the drift this design exists to avoid.
 *
 * DISMISS IS NOT READING, AND SAYS SO ELSEWHERE. It marks these transaction files read on this
 * device, which is what makes the row go quiet; it never marks a reply read and never clears what
 * a conversation is owed, because neither is a fact about this record's text.
 */
export const acknowledgeRecord = async (
  record: string,
  reader: string,
  files: readonly string[],
  factory: IDBFactory | null = typeof indexedDB === "undefined" ? null : indexedDB,
): Promise<void> => {
  if (factory === null || files.length === 0) return;
  try {
    const ledger = await openAttentionReadLedger({
      indexedDB: factory, record, reader, initialFiles: [],
    });
    ledger.markRead([...files]);
    await ledger.flushed();
  } catch {
    // Persistence is advisory here as everywhere: a device that cannot record the acknowledgement
    // shows the mark again, which is noisy rather than wrong.
  }
};
