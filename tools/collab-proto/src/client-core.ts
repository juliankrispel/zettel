import {
  spliceAt, text, tx, materialize, positionCount,
  emptyHistory, commit as historyCommit, undo as historyUndo, redo as historyRedo, topUnitToUndo,
  type Doc, type Transaction, type Allocator, type AgentId, type PositionId, type History,
} from "@zettel/model";
import { loadDoc, docDigest, highestCounter, type TxnFile } from "./doc-dir.ts";
import { txnToJson, txnFromJson, envelopeOf, rangeToken } from "./txn-io.ts";
import { buildComment, buildReply, buildResolve, buildReact, readThreads, type Thread } from "./comments.ts";

// The headless collaborative client — the prototype's answer to the fallback ladder.
// ADR 017 (the mount transaction seam) DID give the editor's mount a real transaction I/O
// surface (`dispatch`/`onCommit`/`applyExternal`) — see web/main.ts, which now drives it
// directly and no longer needs a class like this one. But that surface is DOM-bound
// (`@zettel/view-dom`'s mount, re-exposed by `@zettel/editor`'s `Editor`); `Client` here is
// the HEADLESS path — no DOM at all — used by `zettel-cli` and the node:test gates, neither
// of which can mount a contenteditable. So it keeps its own doc + transaction pipeline
// directly over model values: every local edit is a Transaction this produces (→ a txn file
// to POST), and every remote txn file is integrated by canonical-order replay (§3
// convergence). Unifying this with the DOM seam behind one shared headless core (so a
// future model-only `dispatch`/`onCommit`/`applyExternal` could serve both) is a named
// follow-up, not done here — out of scope for the mount-transaction-seam slice, which
// targeted the DOM-bound consumer only.

// A counting allocator so the client knows the counter RANGE each batch consumed (for the
// envelope `range` + the butler filename).
interface Counting extends Allocator {
  used(): number;
  next(): number;
}
const counting = (agent: AgentId, start: number): Counting => {
  let next = start;
  return {
    agent,
    alloc: (n) => Array.from({ length: n }, () => ({ agent, counter: next++ } satisfies PositionId)),
    observe: (id) => { if (id.agent === agent && id.counter >= next) next = id.counter + 1; },
    used: () => next - start,
    next: () => next,
  };
};

export class Client {
  readonly agent: AgentId;
  private baseJson: string;
  private txns: TxnFile[];
  private seen: Set<string>;
  private nextCounter: number;
  private clock: number; // Lamport clock: max seq this client has integrated
  private history: History; // local undo/redo over this agent's own edit units
  private _doc: Doc;

  constructor(agent: AgentId, baseJson: string, txns: readonly TxnFile[] = []) {
    this.agent = agent;
    this.baseJson = baseJson;
    this.txns = [...txns];
    this.seen = new Set(this.txns.map((t) => t.name));
    this._doc = loadDoc(baseJson, this.txns);
    this.nextCounter = highestCounter(this._doc, agent) + 1;
    this.clock = this.txns.reduce((m, t) => Math.max(m, txnFromJson(t.json).seq), 0);
    this.history = emptyHistory(agent);
  }

  get doc(): Doc { return this._doc; }
  digest(): string { return docDigest(this._doc); }
  textContent(): string { return materialize(this._doc); }
  positionCount(): number { return positionCount(this._doc); }
  threads(): Thread[] { return readThreads(this._doc); }
  files(): readonly TxnFile[] { return this.txns; }

  private recompute(): void { this._doc = loadDoc(this.baseJson, this.txns); }

  // Integrate remote txn files (idempotent on name); returns true if anything new landed.
  integrate(files: readonly TxnFile[]): boolean {
    let added = false;
    for (const f of files) {
      if (this.seen.has(f.name)) continue;
      this.seen.add(f.name);
      this.txns.push(f);
      this.clock = Math.max(this.clock, txnFromJson(f.json).seq); // advance the Lamport clock past what we saw
      added = true;
    }
    if (added) {
      this.recompute();
      this.nextCounter = Math.max(this.nextCounter, highestCounter(this._doc, this.agent) + 1);
    }
    return added;
  }

  // Produce a local transaction, record it, and return the txn file to POST. `time` is the
  // claimed wall-time (epoch ms) — injected so tests stay deterministic.
  private commit<T>(build: (doc: Doc, alloc: Counting) => { txn: Transaction; extra: T }, time?: number): { file: TxnFile; extra: T } {
    const from = this.nextCounter;
    const alloc = counting(this.agent, from);
    const base = this._doc; // the doc this txn is applied to — the History entry's base
    const { txn, extra } = build(base, alloc);
    const used = alloc.used();
    if (used === 0) throw new Error("client: transaction consumed no ids (empty batch)");
    this.history = historyCommit(this.history, txn, base); // record a local edit unit for undo
    return { file: this.postTxn(txn, from, used, time), extra };
  }

  // Append a fully-built transaction as a txn file (filename = agent + counter range), broadcast
  // it (returned for POSTing), and re-derive the doc by replay. Shared by commit()/undo()/redo().
  private postTxn(txn: Transaction, from: number, used: number, time?: number): TxnFile {
    const to = from + Math.max(used, 1) - 1;
    const range = rangeToken(from, to);
    const name = `${this.agent}.${range}.json`;
    const seq = ++this.clock; // Lamport seq strictly above everything integrated so far
    const json = txnToJson(envelopeOf(txn, range, { seq, time }));
    this.nextCounter = to + 1;
    this.seen.add(name);
    this.txns.push({ name, json });
    this.recompute();
    return { name, json };
  }

  // Collaborative undo is a BROADCAST, not a rewind: invert the top local edit unit against its
  // stored base, reconcile over live edits, and commit the inverse as a NEW transaction posted
  // to the wire like any other. Returns the file to POST, or {barrier} when the unit can't be
  // inverted (e.g. an op kind still barriers — skip gracefully), or null when there's nothing to
  // undo. Never throws on a barrier.
  undo(time?: number): { file: TxnFile } | { barrier: true } | null {
    const from = this.nextCounter;
    const alloc = counting(this.agent, from);
    const before = this._doc;
    const res = historyUndo(this.history, before, alloc);
    if (res.doc === before) return topUnitToUndo(this.history.log).length > 0 ? { barrier: true } : null;
    const inverse = res.history.log[res.history.log.length - 1]!.tx; // the composed, reconciled inverse
    this.history = res.history;
    return { file: this.postTxn(inverse, from, alloc.used(), time) };
  }

  redo(time?: number): { file: TxnFile } | null {
    const from = this.nextCounter;
    const alloc = counting(this.agent, from);
    const before = this._doc;
    const res = historyRedo(this.history, before, alloc);
    if (res.doc === before) return null;
    const reapplied = res.history.log[res.history.log.length - 1]!.tx;
    this.history = res.history;
    return { file: this.postTxn(reapplied, from, alloc.used(), time) };
  }

  insertText(offset: number, s: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({
      txn: tx({ origin: "insert", agent: this.agent }, spliceAt(doc, offset, 0, [text(alloc.alloc(s.length)[0]!, s)])),
      extra: null,
    }), time).file;
  }

  // General escape hatch: build any Transaction against the current doc with a fresh allocator
  // (agent-scoped, counter-continuing). Used for edits the convenience verbs don't cover —
  // e.g. inserting a marker with attrs (a board card). One transaction, one claimed time.
  edit(build: (doc: Doc, alloc: Allocator) => Transaction, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: build(doc, alloc), extra: null }), time).file;
  }

  // Replace a block's whole text via a MINIMAL diff: the common prefix and suffix are left
  // untouched, so their positions (and any marks anchored over them — glosses, comments)
  // survive by name; only the changed middle is deleted + re-inserted. One transaction.
  replaceBlockText(start: number, oldText: string, newText: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => {
      let p = 0;
      while (p < oldText.length && p < newText.length && oldText[p] === newText[p]) p++;
      let s = 0;
      while (s < oldText.length - p && s < newText.length - p && oldText[oldText.length - 1 - s] === newText[newText.length - 1 - s]) s++;
      const delLen = oldText.length - p - s;
      const insText = newText.slice(p, newText.length - s);
      const content = insText ? [text(alloc.alloc(insText.length)[0]!, insText)] : undefined;
      const livenessId = delLen > 0 ? alloc.alloc(1)[0]! : undefined;
      const splice = spliceAt(doc, start + p, delLen, content, undefined, undefined, livenessId);
      return { txn: tx({ origin: "edit", agent: this.agent }, splice), extra: null };
    }, time).file;
  }

  deleteRange(offset: number, count: number, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({
      txn: tx({ origin: "delete", agent: this.agent }, spliceAt(doc, offset, count, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      extra: null,
    }), time).file;
  }

  comment(from: number, to: number, time?: number): { file: TxnFile; handle: string } {
    const { file, extra } = this.commit((doc, alloc) => {
      const { txn, handle } = buildComment(doc, this.agent, alloc, from, to);
      return { txn, extra: handle };
    }, time);
    return { file, handle: extra };
  }

  reply(handle: string, body: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReply(doc, this.agent, alloc, handle, body), extra: null }), time).file;
  }

  resolve(handle: string, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildResolve(doc, this.agent, alloc, handle), extra: null }), time).file;
  }

  react(thread: string, target: string, emoji: string, value: boolean, time?: number): TxnFile {
    return this.commit((doc, alloc) => ({ txn: buildReact(doc, this.agent, alloc, thread, target, emoji, value), extra: null }), time).file;
  }
}
