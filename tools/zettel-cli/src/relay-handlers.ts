import { checkAssetPacket } from "./relay-assets.ts";
import {
  classifyRecord, hashOf, manifestOf, parseAnyTxn, recordIdOf, regimeClearInSealed,
  regimeSealedInClear, type RecordClass,
} from "@zettel/collaboration";
import { ContainmentRefusal, makeRelayStore, type TxnFile } from "./relay-store.ts";
import type { RelayHandlers } from "../../butler/src/serve.ts";

// THE SPAM GATE (spec §3): the relay's one write check. Reads are capability-by-knowledge — the
// record id IS the token, and every read handler below just answers what the store holds. Writes
// (`create`, `txnPost`) run the SAME `classifyRecord` fold `@zettel/collaboration` already uses
// to answer "is this file chain-valid" everywhere else in this codebase (identity-door.ts,
// txn-door.ts) — the relay never invents a second notion of validity, it asks the fold whether
// the posted file lands in `valid` against the mailbox's OWN current set plus that file, and
// quotes the fold's own reason on refusal (verbatim — task-1's reason strings are API).
//
// This inherits BOTH the filename/envelope binding check (Ruling 12, `identity.ts`) and the
// frontier rule (spec §5) for free: a posted file failing either check is not filename-checked
// or frontier-checked here a second time, it simply never lands in `classifyRecord`'s `valid`
// set, and its `quarantined` entry names why.

const isSigned = (cls: RecordClass): cls is Extract<RecordClass, { kind: "signed" }> =>
  cls.kind === "signed";

/** The fold's own refusal for a txn set that carries no live signed trust chain at all —
 *  `classifyRecord`'s `unsigned`/`malformed-signed` cases carry no per-file reason (there is no
 *  fold to consult: nothing here is signed, or nothing here founds), so this is the relay's own
 *  sentence for "there was never a chain to check the posted file against." */
const noChainReason = (cls: RecordClass): string =>
  cls.kind === "malformed-signed"
    ? cls.reason
    : "identity: this mailbox carries no live signed trust chain to write into.";

/** Wraps a handler body, translating a `ContainmentRefusal` thrown by the store (a caller-supplied
 *  `<recordId>` or `<name>` that resolved outside its own directory) into a 400 rather than an
 *  uncaught throw — every OTHER handler error is a genuine bug and is left to propagate. */
const guarded = (f: () => { readonly status: number; readonly body: unknown }): { readonly status: number; readonly body: unknown } => {
  try {
    return f();
  } catch (err) {
    if (err instanceof ContainmentRefusal) return { status: 400, body: { error: err.message } };
    throw err;
  }
};

const noSuchMailbox = (recordId: string): { readonly status: number; readonly body: unknown } =>
  ({ status: 404, body: { error: `no such mailbox: ${JSON.stringify(recordId)}` } });

/** `relayHandlers(stateRoot)`: the CLI-side `RelayHandlers` implementation `serve-verb.ts`'s
 *  future relay wiring (and `relay-verb.ts`'s `cmdRelay`) inject into `serveRoots({ relay })`. */
export const relayHandlers = (stateRoot: string): RelayHandlers => {
  const store = makeRelayStore(stateRoot);

  // LIVE PUSH (spec §3's SSE route): one subscriber set per mailbox, in memory, scoped to this
  // process — the same "publish to every open connection" shape `server.ts`'s own `/events`
  // route uses (`publish` writing to `book.clients`), narrowed to one recordId's listeners
  // instead of one process's seats. Never persisted: a subscriber is a live HTTP connection
  // (serve.ts's SSE route), and nothing durable is lost if it is gone — `eventsSince` is what a
  // reconnecting caller catches up through, not this map.
  const subscribers = new Map<string, Set<(name: string) => void>>();
  const notify = (recordId: string, name: string): void => {
    for (const onEvent of subscribers.get(recordId) ?? []) {
      try { onEvent(name); } catch { /* one listener's own throw must not break another's delivery, or the landing itself */ }
    }
  };
  const subscribe: RelayHandlers["subscribe"] = (recordId, onEvent) => {
    const set = subscribers.get(recordId) ?? new Set();
    set.add(onEvent);
    subscribers.set(recordId, set);
    return () => { set.delete(onEvent); };
  };

  const create: RelayHandlers["create"] = (body) => guarded(() => {
    const founding: TxnFile = { name: body.founding.name, json: body.founding.json };
    const cls = classifyRecord([founding]);
    if (!isSigned(cls)) {
      return { status: 400, body: { error: `refused: ${noChainReason(cls)}` } };
    }
    // `first.name` is unconditionally in `valid` for a signed classification's own founding
    // file (identity.ts's runClosure seeds `valid` with it before any rule can exclude it), so
    // `cls.valid.has(founding.name)` here is always true — no separate check needed.
    const recordId = recordIdOf([founding]);
    if (recordId === null) {
      // Unreachable given `isSigned(cls)` above (recordIdOf's founding lookup and
      // classifyRecord's own founding-file test are the identical `isFoundingSelfGrant` check),
      // kept as a named refusal rather than a non-null assertion so a future divergence between
      // the two fails loudly here instead of crashing on a null deref.
      return { status: 400, body: { error: "refused: identity: not a chain-valid founding self-grant." } };
    }

    if (store.exists(recordId)) {
      const existingBase = store.readBase(recordId)!;
      if (existingBase === body.base) {
        return { status: 200, body: { recordId, ok: true, idempotent: true } };
      }
      // The founding bytes cannot differ under the SAME id (recordId = hashOf(founding.json)),
      // so a re-create landing here can only ever disagree about `base` — collision, never
      // overwritten, both hashes named (spec §4's own vocabulary, reused).
      return {
        status: 409,
        body: {
          error: `collision: record ${recordId} already exists with a different base`,
          hereHash: hashOf(existingBase),
          thereHash: hashOf(body.base),
        },
      };
    }

    store.writeMailbox(recordId, body.base, founding);
    store.appendEvent(recordId, founding.name);
    notify(recordId, founding.name); // a no-op today — nobody can name a recordId to subscribe to before create answers with it
    return { status: 201, body: { recordId } };
  });

  const manifest: RelayHandlers["manifest"] = (recordId) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    return { status: 200, body: { manifest: manifestOf(store.readTxns(recordId)), assets: store.assetIds(recordId) } };
  });

  const assetGet: NonNullable<RelayHandlers["assetGet"]> = (recordId, id) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    const json = store.readAsset(recordId, id);
    return json === null ? { status: 404, body: { error: "attachment: not uploaded yet" } }
      : { status: 200, body: JSON.parse(json) };
  });
  const assetPost: NonNullable<RelayHandlers["assetPost"]> = (recordId, body) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    const txns = store.readTxns(recordId), cls = classifyRecord(txns);
    if (!isSigned(cls)) return { status: 403, body: { error: noChainReason(cls) } };
    let packet;
    try { packet = checkAssetPacket(body, recordId, cls, txns, true); }
    catch (err) { return { status: 403, body: { error: (err as Error).message } }; }
    if (store.readAsset(recordId, packet.id) !== null) return { status: 200, body: { ok: true, idempotent: true } };
    store.writeAsset(recordId, packet.id, JSON.stringify(packet));
    // Existing SSE consumers treat names as a reconciliation signal, never as paths to fetch.
    notify(recordId, `assets/${packet.id}`);
    return { status: 201, body: { ok: true } };
  });

  const base: RelayHandlers["base"] = (recordId) => guarded(() => {
    const b = store.readBase(recordId);
    if (b === null) return noSuchMailbox(recordId);
    return { status: 200, body: { base: b } };
  });

  const txnGet: RelayHandlers["txnGet"] = (recordId, name) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    const json = store.readTxn(recordId, name);
    if (json === null) return { status: 404, body: { error: `no such txn: ${JSON.stringify(name)}` } };
    return { status: 200, body: { name, json } };
  });

  const txnPost: RelayHandlers["txnPost"] = (recordId, posted) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);

    const existing = store.readTxn(recordId, posted.name);
    if (existing !== null) {
      if (existing === posted.json) return { status: 200, body: { ok: true, idempotent: true } };
      return {
        status: 409,
        body: {
          error: `collision: ${posted.name} exists with different bytes`,
          hereHash: hashOf(existing),
          thereHash: hashOf(posted.json),
        },
      };
    }

    const currentTxns = store.readTxns(recordId);
    const postedFile: TxnFile = { name: posted.name, json: posted.json };

    // THE REGIME (E2EE spec §2.5), refused at the gate with the SAME sentence the host's door
    // uses — "one record, one regime, enforced at door, gate, and fold" (ruling 10). Without it
    // this gate would still refuse (the fold quarantines a wrong-dialect file by name) but with
    // the FOLD's reason instead of the spec's sentence, so the two doors would answer one
    // arrival in two voices. The regime is read off the mailbox as it stands, never off the
    // posted file: it is a birth property of the record, and the posted file is the suspect.
    const before = classifyRecord(currentTxns);
    if (before.kind === "signed") {
      let postedTv: number | null = null;
      try { postedTv = parseAnyTxn(posted.json).tv; } catch { postedTv = null; }
      if (before.regime === "sealed" && postedTv === 1) {
        return { status: 403, body: { error: `refused: ${regimeClearInSealed(posted.name)}` } };
      }
      if (before.regime === "clear" && postedTv === 2) {
        return { status: 403, body: { error: `refused: ${regimeSealedInClear(posted.name)}` } };
      }
    }

    const cls = classifyRecord([...currentTxns, postedFile]);
    if (!isSigned(cls)) {
      return { status: 403, body: { error: `refused: ${noChainReason(cls)}` } };
    }
    if (cls.valid.has(posted.name)) {
      store.writeTxn(recordId, postedFile);
      store.appendEvent(recordId, posted.name);
      notify(recordId, posted.name);
      return { status: 201, body: { ok: true } };
    }
    const quarantine = cls.quarantined.find((q) => q.name === posted.name);
    const reason = quarantine === undefined ? "identity: not chain-valid." : quarantine.reason;
    return { status: 403, body: { error: `refused: ${reason}` } };
  });

  const joinPost: RelayHandlers["joinPost"] = (recordId, body) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    try {
      store.appendJoin(recordId, body);
    } catch (err) {
      return { status: 400, body: { error: `refused: ${(err as Error).message}` } };
    }
    return { status: 201, body: { ok: true } };
  });

  const joinList: RelayHandlers["joinList"] = (recordId) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    return { status: 200, body: { joins: store.readJoins(recordId) } };
  });

  const eventsSince: RelayHandlers["eventsSince"] = (recordId, cursor) => guarded(() => {
    if (!store.exists(recordId)) return noSuchMailbox(recordId);
    const events = store.readEvents(recordId);
    const from = cursor < 0 ? 0 : cursor;
    return { status: 200, body: { cursor: events.length, names: events.slice(from) } };
  });

  return { create, manifest, assetGet, assetPost, base, txnGet, txnPost, joinPost, joinList, eventsSince, subscribe };
};
