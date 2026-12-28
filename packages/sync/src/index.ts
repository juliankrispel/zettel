// Keeps an editor in step with others through a relay: a server that numbers every change it is
// sent, keeps them in a log, and sends each to every connection. See the README's "Sync through a
// relay" for what a relay must do.
//
// The messages, all JSON:
//   to the relay    {"after": n}             "send me every logged change after n, then each new one"
//                   {"id": "...", "txn": "..."}  a change: an id unique to this link, and the
//                                            transaction as `encodeTransaction` wrote it
//   from the relay  the change as sent, with "seq": its number in the log
import { decodeTransaction, encodeTransaction, type Editor, type Transaction } from "@zettel/editor";

export {
  createPresence, isPresenceMessage, mountPresenceOverlay,
  type Presence, type PresenceOptions, type PresenceSelection, type PeerPresence,
  type ResolvedPeerPresence, type PresenceOverlayOptions,
} from "./presence.js";

/** An editor's connection to a relay, made by `connect`. */
export interface Link {
  /** Hands the link a message the relay sent. */
  receive(message: string): void;
  /** Starts over on a new connection to the relay: says which change it has applied up to, then
   *  sends again each change of its own the relay has not sent back. Call it when the old
   *  connection is lost, with the new connection's `send`. */
  reconnect(send: (message: string) => void): void;
  /** Stops sending this editor's changes and applying the relay's. */
  close(): void;
}

interface Logged { readonly seq: number; readonly id: string; readonly txn: string }

const read = (message: string): Logged => {
  const m = JSON.parse(message) as Partial<Record<keyof Logged, unknown>>;
  if (!Number.isSafeInteger(m.seq) || (m.seq as number) < 1 || typeof m.id !== "string" || typeof m.txn !== "string")
    throw new Error(`@zettel/sync: not a logged change: ${message.slice(0, 200)}`);
  return m as Logged;
};

const knownBy = new WeakMap<Editor, Set<string>>();

// Every editor session needs a peer name no other session has used. A change written under this
// editor's peer name that none of its links sent came from another session using the name (a
// reload, a second tab): its ids collide with this editor's, and each side would refuse the
// other's changes as already applied, so the documents would part for good without a word.
const reused = (peer: string): Error =>
  new Error(`@zettel/sync: another session is using peer name ${JSON.stringify(peer)}; every session needs its own`);

const linkId = (): string =>
  typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : Math.random().toString(36).slice(2);

/**
 * Connects `editor` (headless or mounted) to a relay through `send`, and says hello: "after 0".
 * Each change the editor commits (undo and redo included) is sent; each change the relay sends is
 * applied once, in the relay's order, and a change that arrives early waits for the ones before it.
 */
export const connect = (editor: Editor, options: { readonly send: (message: string) => void }): Link => {
  let send = options.send;
  let closed = false;
  let applied = 0; // the number of the last logged change applied
  const early = new Map<number, Logged>(); // changes that came before the one after `applied`
  const tag = linkId();
  let sent = 0;
  // Ids this editor's links have sent or applied. A change whose id is here is not applied again:
  // the relay sends a link's own changes back, and logs a change twice when a link sends it again
  // after losing the connection before the change came back. Kept per editor, not per link, so a
  // fresh `connect` after `close` knows the changes the editor already holds.
  const known = knownBy.get(editor) ?? new Set<string>();
  knownBy.set(editor, known);
  const unechoed = new Map<string, string>(); // this link's changes, until the relay sends them back

  const stop = editor.onCommit((txn) => {
    const id = `${tag}:${++sent}`;
    const message = JSON.stringify({ id, txn: encodeTransaction(txn) });
    known.add(id);
    unechoed.set(id, message);
    send(message);
  });
  const hello = (): void => send(JSON.stringify({ after: applied }));
  hello();

  return {
    receive(message) {
      if (closed) return;
      const m = read(message);
      if (m.seq <= applied) return;
      early.set(m.seq, m);
      // The changes due, in order, up to the first that does not decode or that another session
      // wrote under this editor's peer name. That one stops the link:
      // what is due before it applies, then the error is thrown, and it stays held as the next
      // change, so the link stalls there until a good copy arrives (a reconnect replays it).
      const due: Transaction[] = [];
      const ids: string[] = [];
      const batch = new Set<string>();
      let failure: { readonly error: unknown } | undefined;
      for (let next = early.get(applied + 1 + ids.length); next !== undefined; next = early.get(applied + 1 + ids.length)) {
        if (!known.has(next.id) && !batch.has(next.id)) {
          let txn: Transaction;
          try {
            txn = decodeTransaction(next.txn);
          } catch (error) {
            failure = { error };
            break;
          }
          // Not applied, and the link stops here as at a change that does not decode.
          if (txn.meta.peer === editor.peer) { failure = { error: reused(editor.peer) }; break; }
          due.push(txn);
        }
        ids.push(next.id);
        batch.add(next.id);
      }
      // Only once they have applied are they marked applied: if `applyExternal` throws, none of
      // them is, and the next `receive` offers them again. Any that did land before the throw is
      // then refused by the model as already applied, so offering it again is safe.
      if (due.length > 0) editor.applyExternal(due);
      for (const id of ids) {
        early.delete(++applied);
        known.add(id);
        unechoed.delete(id);
      }
      if (failure !== undefined) throw failure.error;
    },
    reconnect(next) {
      if (closed) return;
      send = next;
      hello();
      for (const message of unechoed.values()) send(message);
    },
    close() {
      closed = true;
      stop();
    },
  };
};
