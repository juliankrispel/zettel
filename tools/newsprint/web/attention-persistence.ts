// Browser-local acknowledgement for Newsprint's Attention surface.
//
// The shared record says what happened; it must never say who read it. This ledger therefore
// lives in IndexedDB, scoped by the record address and the reader seat, and stores only stable
// transaction filenames. Arrival indices are deliberately absent: they are reconstructed on
// every boot and cannot identify a late-merged offline transaction across reloads.

const DATABASE = "zettel-newsprint";
const VERSION = 1;
const META = "attention-meta";
const READ = "attention-read";
const BY_SCOPE = "scope";

interface MetaRecord {
  readonly scope: string;
  readonly initialized: true;
}

interface ReadRecord {
  readonly scope: string;
  readonly file: string;
}

export interface AttentionReadLedger {
  /** Mutable only through `markRead`; exposed as a Set because Attention's hot reads are sync. */
  readonly readFiles: Set<string>;
  /** Optimistically acknowledge new files and enqueue their durable writes. */
  markRead(files: readonly string[]): boolean;
  /** Verification seam: resolves once every acknowledgement queued so far has settled. */
  flushed(): Promise<void>;
}

export interface OpenAttentionReadLedgerOptions {
  readonly record: string;
  readonly reader: string;
  readonly initialFiles: readonly string[];
  /** Injectable so the real IndexedDB transaction path can run under Node tests. */
  readonly indexedDB?: IDBFactory | null;
  /** Persistence is advisory; callers may report a refusal but editing must still boot. */
  readonly onError?: (error: unknown) => void;
}

const scopeFor = (record: string, reader: string): string => JSON.stringify([record, reader]);

const unique = (files: readonly string[]): string[] => [...new Set(files)];

const report = (onError: ((error: unknown) => void) | undefined, error: unknown): void => {
  try { onError?.(error); } catch { /* Reporting cannot turn local-state loss into a boot failure. */ }
};

const openDatabase = (factory: IDBFactory): Promise<IDBDatabase> => new Promise((resolve, reject) => {
  const request = factory.open(DATABASE, VERSION);
  request.onupgradeneeded = () => {
    const db = request.result;
    if (!db.objectStoreNames.contains(META)) db.createObjectStore(META, { keyPath: "scope" });
    if (!db.objectStoreNames.contains(READ)) {
      const store = db.createObjectStore(READ, { keyPath: ["scope", "file"] });
      store.createIndex(BY_SCOPE, "scope", { unique: false });
    }
  };
  request.onsuccess = () => resolve(request.result);
  request.onerror = () => reject(request.error ?? new Error("attention IndexedDB open failed"));
  request.onblocked = () => reject(new Error("attention IndexedDB upgrade was blocked"));
});

/**
 * First use establishes a baseline: history already present is read. Every later use loads the
 * exact read-file set, so a transaction that arrived live (or while the app was closed) remains
 * absent and therefore unread after refresh. One readwrite transaction makes concurrent first
 * opens serialize instead of racing two different baselines into existence.
 */
const hydrate = (
  db: IDBDatabase,
  scope: string,
  initialFiles: readonly string[],
): Promise<Set<string>> => new Promise((resolve, reject) => {
  const readFiles = new Set<string>();
  const transaction = db.transaction([META, READ], "readwrite");
  const meta = transaction.objectStore(META);
  const reads = transaction.objectStore(READ);
  let failed = false;
  const fail = (error: unknown): void => {
    if (failed) return;
    failed = true;
    reject(error);
  };

  const initialized = meta.get(scope);
  initialized.onerror = () => fail(initialized.error ?? new Error("attention metadata read failed"));
  initialized.onsuccess = () => {
    if (initialized.result === undefined) {
      for (const file of unique(initialFiles)) {
        readFiles.add(file);
        reads.put({ scope, file } satisfies ReadRecord);
      }
      meta.put({ scope, initialized: true } satisfies MetaRecord);
      return;
    }

    const existing = reads.index(BY_SCOPE).getAll(scope);
    existing.onerror = () => fail(existing.error ?? new Error("attention read ledger load failed"));
    existing.onsuccess = () => {
      for (const row of existing.result as ReadRecord[]) readFiles.add(row.file);
    };
  };

  transaction.oncomplete = () => { if (!failed) resolve(readFiles); };
  transaction.onerror = () => fail(transaction.error ?? new Error("attention hydration failed"));
  transaction.onabort = () => fail(transaction.error ?? new Error("attention hydration was aborted"));
});

const persist = (db: IDBDatabase, scope: string, files: readonly string[]): Promise<void> =>
  new Promise((resolve, reject) => {
    const transaction = db.transaction(READ, "readwrite");
    const reads = transaction.objectStore(READ);
    for (const file of files) reads.put({ scope, file } satisfies ReadRecord);
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("attention acknowledgement failed"));
    transaction.onabort = () => reject(transaction.error ?? new Error("attention acknowledgement was aborted"));
  });

const ledger = (
  readFiles: Set<string>,
  db: IDBDatabase | null,
  scope: string,
  onError?: (error: unknown) => void,
): AttentionReadLedger => {
  let pending = Promise.resolve();
  return {
    readFiles,
    markRead(files) {
      const fresh = unique(files).filter((file) => !readFiles.has(file));
      if (fresh.length === 0) return false;
      for (const file of fresh) readFiles.add(file);
      if (db !== null) {
        // Start the transaction immediately so a quick refresh has the longest possible commit
        // window. IndexedDB serializes readwrite transactions; independent compound keys mean
        // monotone acknowledgements from different tabs cannot overwrite one another.
        const write = persist(db, scope, fresh).catch((error) => report(onError, error));
        pending = Promise.all([pending, write]).then(() => {});
      }
      return true;
    },
    flushed: () => pending,
  };
};

export const openAttentionReadLedger = async (
  opts: OpenAttentionReadLedgerOptions,
): Promise<AttentionReadLedger> => {
  const scope = scopeFor(opts.record, opts.reader);
  const factory = opts.indexedDB === undefined
    ? (globalThis.indexedDB ?? null)
    : opts.indexedDB;
  if (factory === null) return ledger(new Set(unique(opts.initialFiles)), null, scope, opts.onError);

  let db: IDBDatabase | null = null;
  try {
    db = await openDatabase(factory);
    const readFiles = await hydrate(db, scope, opts.initialFiles);
    return ledger(readFiles, db, scope, opts.onError);
  } catch (error) {
    db?.close();
    report(opts.onError, error);
    // IndexedDB can be unavailable in private/restricted contexts. Preserve the pre-existing
    // safe direction: the current history is read and this tab still tracks live reads.
    return ledger(new Set(unique(opts.initialFiles)), null, scope, opts.onError);
  }
};
