// Task 3 of the change-awareness slice-1 plan: the shelf's marks, as a PROJECTION of the
// attention ledger the device already keeps. No second ledger exists, so the shelf and the
// in-record reading can never disagree about what this reader has seen.
import { IDBFactory } from "fake-indexeddb";
import { describe, expect, it } from "vitest";
import type { ShelfState } from "../../shelf-state.ts";
import { openAttentionReadLedger } from "../../attention-persistence.ts";
import { acknowledgeRecord, baselineFresh, changerOf, markFor, readSeenState, type SeenState } from "./record-marks.ts";

const state = (over: Partial<ShelfState> = {}): ShelfState => ({
  record: "notes",
  waiting: false,
  reason: { rule: "silent" },
  activity: {
    edits: [{ file: "alex.4-9.json", seat: "alex" }],
    truncated: false,
    retitledBy: null,
    createdBy: "julian",
  },
  ...over,
});

const seen = (opened: readonly string[], read: readonly (readonly [string, readonly string[]])[]): SeenState => ({
  opened: new Set(opened),
  read: new Map(read.map(([record, files]) => [record, new Set(files)])),
});

describe("record marks · the projection", () => {
  it("a record this device never opened is new", () => {
    expect(markFor(state(), seen([], []), "julian")).toBe("new");
  });

  it("another seat's unread edit is changed", () => {
    expect(markFor(state(), seen(["notes"], [["notes", []]]), "julian")).toBe("changed");
  });

  it("my own edit never marks the record", () => {
    const mine = state({
      activity: { edits: [{ file: "julian.9.json", seat: "julian" }], truncated: false, retitledBy: null, createdBy: "julian" },
    });
    expect(markFor(mine, seen(["notes"], [["notes", []]]), "julian")).toBe("quiet");
  });

  it("an edit already read is quiet", () => {
    expect(markFor(state(), seen(["notes"], [["notes", ["alex.4-9.json"]]]), "julian")).toBe("quiet");
  });

  it("no ledger at all is unknown, never new", () => {
    expect(markFor(state(), null, "julian")).toBe("unknown");
  });

  it("a server that sends no activity yields no mark", () => {
    expect(markFor(state({ activity: null }), seen(["notes"], [["notes", []]]), "julian")).toBe("quiet");
  });

  it("names the most recent changer and how many others", () => {
    const many = state({
      activity: {
        edits: [{ file: "nik.2.json", seat: "nik" }, { file: "alex.4-9.json", seat: "alex" }],
        truncated: false,
        retitledBy: null,
        createdBy: "julian",
      },
    });
    expect(changerOf(many, seen(["notes"], [["notes", []]]), "julian")).toEqual({ seat: "alex", others: 1 });
  });

  it("names nobody when every unread edit is the reader's own", () => {
    const mine = state({
      activity: { edits: [{ file: "julian.9.json", seat: "julian" }], truncated: false, retitledBy: null, createdBy: "julian" },
    });
    expect(changerOf(mine, seen(["notes"], [["notes", []]]), "julian")).toBeNull();
  });
});

describe("record marks · reading the ledger", () => {
  it("reads what a record's own ledger holds, without opening that record again", async () => {
    const indexedDB = new IDBFactory();
    const ledger = await openAttentionReadLedger({
      indexedDB, record: "notes", reader: "julian", initialFiles: ["alex.4-9.json"],
    });
    await ledger.flushed();

    const state = await readSeenState("julian", indexedDB);

    expect(state?.opened.has("notes")).toBe(true);
    expect([...(state?.read.get("notes") ?? [])]).toEqual(["alex.4-9.json"]);
  });

  it("keeps one reader's ledger out of another's", async () => {
    const indexedDB = new IDBFactory();
    await (await openAttentionReadLedger({
      indexedDB, record: "notes", reader: "julian", initialFiles: ["alex.1.json"],
    })).flushed();

    const other = await readSeenState("cc/zettel", indexedDB);

    expect(other?.opened.has("notes")).toBe(false);
  });

  // READING MUST NOT BREAK WRITING. Opening the ledger's database before any record has been
  // opened creates it EMPTY at the ledger's own version; left there, the ledger's own open would
  // fire no upgrade and never create its stores. This is that repair, from the outside.
  it("a read before any record was opened still leaves the ledger able to create itself", async () => {
    const indexedDB = new IDBFactory();

    expect((await readSeenState("julian", indexedDB))?.opened.size).toBe(0);

    const ledger = await openAttentionReadLedger({
      indexedDB, record: "notes", reader: "julian", initialFiles: ["alex.4-9.json"],
    });
    await ledger.flushed();

    const after = await readSeenState("julian", indexedDB);
    expect(after?.opened.has("notes")).toBe(true);
    expect([...(after?.read.get("notes") ?? [])]).toEqual(["alex.4-9.json"]);
  });

  // A LEDGER NEWER THAN THIS READER IS NOT A LEDGER THIS READER MAY GUESS AT. If the ledger's
  // schema is ever bumped, this open fails rather than "upgrading" somebody else's stores, and the
  // shelf loses its marks instead of showing wrong ones.
  it("a ledger at a newer version reads as unknown rather than being downgraded", async () => {
    const indexedDB = new IDBFactory();
    await new Promise<void>((resolve, reject) => {
      const request = indexedDB.open("zettel-newsprint", 2);
      request.onupgradeneeded = () => { request.result.createObjectStore("attention-meta", { keyPath: "scope" }); };
      request.onsuccess = () => { request.result.close(); resolve(); };
      request.onerror = () => reject(request.error);
    });

    expect(await readSeenState("julian", indexedDB)).toBeNull();
  });

  it("a storage that refuses is unknown, which markFor turns into no mark at all", async () => {
    const refusing = { open: () => { throw new Error("blocked site data"); } } as unknown as IDBFactory;

    const seenState = await readSeenState("julian", refusing);

    expect(seenState).toBeNull();
    expect(markFor(state(), seenState, "julian")).toBe("unknown");
  });
});

describe("record marks · a fresh device starts quiet", () => {
  it("writes every listed record as seen when the ledger is empty", async () => {
    const indexedDB = new IDBFactory();

    await baselineFresh([state()], "julian", indexedDB);

    const after = await readSeenState("julian", indexedDB);
    expect(markFor(state(), after, "julian")).toBe("quiet");
  });

  it("writes nothing when the device has a ledger already", async () => {
    const indexedDB = new IDBFactory();
    await (await openAttentionReadLedger({
      indexedDB, record: "other", reader: "julian", initialFiles: [],
    })).flushed();

    await baselineFresh([state()], "julian", indexedDB);

    const after = await readSeenState("julian", indexedDB);
    expect(after?.opened.has("notes")).toBe(false);
    expect(markFor(state(), after, "julian")).toBe("new");
  });
});

describe("record marks · dismissing without opening", () => {
  it("marks the named files read, so the row goes quiet", async () => {
    const indexedDB = new IDBFactory();
    await baselineFresh([state({ record: "other" })], "julian", indexedDB);

    await acknowledgeRecord("notes", "julian", ["alex.4-9.json"], indexedDB);

    const seen = await readSeenState("julian", indexedDB);
    expect(markFor(state(), seen, "julian")).toBe("quiet");
  });

  it("acknowledges only what it was given, leaving later work unread", async () => {
    const indexedDB = new IDBFactory();
    await acknowledgeRecord("notes", "julian", ["alex.4-9.json"], indexedDB);

    const later = state({
      activity: {
        edits: [{ file: "alex.4-9.json", seat: "alex" }, { file: "alex.10.json", seat: "alex" }],
        truncated: false, retitledBy: null, createdBy: "julian",
      },
    });
    expect(markFor(later, await readSeenState("julian", indexedDB), "julian")).toBe("changed");
  });
});
