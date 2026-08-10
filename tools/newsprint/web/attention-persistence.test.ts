import { IDBFactory } from "fake-indexeddb";
import { describe, expect, test } from "vitest";
import { buildAttention, type ArrivalEvent } from "./attention.ts";
import { openAttentionReadLedger } from "./attention-persistence.ts";

const txn = (file: string, seat = "peer"): ArrivalEvent => ({ kind: "txn", file, seat });

const unreadFiles = (events: readonly ArrivalEvent[], readFiles: ReadonlySet<string>): readonly string[] =>
  buildAttention(events, { reader: "julian", watermark: -1, readFiles })
    .unreadItems.flatMap((item) => item.files);

describe("persistent attention reads", () => {
  test("an unread live arrival survives reopening, then a read survives the next reopen", async () => {
    const indexedDB = new IDBFactory();
    const scope = { indexedDB, record: "/records/notes.zettel", reader: "julian" };
    const history = txn("peer.1.json");
    const live = txn("peer.2.json");

    const first = await openAttentionReadLedger({ ...scope, initialFiles: [history.file] });
    expect(unreadFiles([history], first.readFiles)).toEqual([]);
    expect(unreadFiles([history, live], first.readFiles)).toEqual([live.file]);

    const refreshed = await openAttentionReadLedger({ ...scope, initialFiles: [history.file, live.file] });
    expect(unreadFiles([history, live], refreshed.readFiles)).toEqual([live.file]);

    expect(refreshed.markRead([live.file])).toBe(true);
    await refreshed.flushed();
    const readRefresh = await openAttentionReadLedger({ ...scope, initialFiles: [history.file, live.file] });
    expect(unreadFiles([history, live], readRefresh.readFiles)).toEqual([]);
  });

  test("read ledgers are isolated by both record and reader", async () => {
    const indexedDB = new IDBFactory();
    const initialFiles = ["peer.1.json"];
    const julian = await openAttentionReadLedger({
      indexedDB, record: "/records/a.zettel", reader: "julian", initialFiles,
    });
    julian.markRead(["peer.2.json"]);
    await julian.flushed();

    const same = await openAttentionReadLedger({
      indexedDB, record: "/records/a.zettel", reader: "julian", initialFiles,
    });
    const otherReader = await openAttentionReadLedger({
      indexedDB, record: "/records/a.zettel", reader: "agent/session-a", initialFiles,
    });
    const otherRecord = await openAttentionReadLedger({
      indexedDB, record: "/records/b.zettel", reader: "julian", initialFiles,
    });

    expect(same.readFiles.has("peer.2.json")).toBe(true);
    expect(otherReader.readFiles.has("peer.2.json")).toBe(false);
    expect(otherRecord.readFiles.has("peer.2.json")).toBe(false);
  });

  test("storage refusal degrades to a tab-local ledger with current history initially read", async () => {
    const ledger = await openAttentionReadLedger({
      indexedDB: null,
      record: "/records/notes.zettel",
      reader: "julian",
      initialFiles: ["history.json"],
    });

    expect([...ledger.readFiles]).toEqual(["history.json"]);
    expect(ledger.markRead(["live.json"])).toBe(true);
    await expect(ledger.flushed()).resolves.toBeUndefined();
    expect([...ledger.readFiles]).toEqual(["history.json", "live.json"]);
  });

  test("duplicate acknowledgement is a no-op and stores each file once", async () => {
    const indexedDB = new IDBFactory();
    const scope = {
      indexedDB,
      record: "/records/notes.zettel",
      reader: "julian",
      initialFiles: ["history.json"],
    };
    const ledger = await openAttentionReadLedger(scope);

    expect(ledger.markRead(["reply.json", "reply.json"])).toBe(true);
    expect(ledger.markRead(["reply.json"])).toBe(false);
    await ledger.flushed();

    const refreshed = await openAttentionReadLedger(scope);
    expect([...refreshed.readFiles].sort()).toEqual(["history.json", "reply.json"]);
  });
});
