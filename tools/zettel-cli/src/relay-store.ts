import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";

// THE MAILBOX STORE (spec §3): per-record filesystem state for the relay, one directory per
// mailbox under a state root — `<stateRoot>/<recordId>/{base.json, txns/, joins.json,
// events.json}`. This module owns disk I/O and path containment only; the spam gate, idempotency
// and collision rules live in relay-handlers.ts, which is the layer that knows about chain
// validity (this file imports nothing from `@zettel/collaboration` — it never needs to).

export interface TxnFile { readonly name: string; readonly json: string }

/** A caller-supplied `<recordId>` or `<name>` resolved outside the directory it was asked of.
 *  Thrown, never swallowed here — `relay-handlers.ts` is the layer that turns this into an HTTP
 *  refusal, so the two can be tested independently: a store test proves the escape is actually
 *  blocked; a handler test proves it is reported as a refusal, not a crash. */
export class ContainmentRefusal extends Error {}

/** `$XDG_DATA_HOME/zettel/relay`, else `~/.local/share/zettel/relay` — data, not state: mailboxes
 *  are retained forever (spec §3), the same "outlives the process" reasoning `defaultHeldRoot`
 *  (custody.ts) and `defaultKeysRoot` (keystore.ts) already carry for their own roots. Reads
 *  `process.env["XDG_DATA_HOME"]` through the injected `env` parameter, which defaults to
 *  `process.env` itself. */
export const defaultRelayStateRoot = (env: NodeJS.ProcessEnv = process.env): string => {
  const xdg = env["XDG_DATA_HOME"];
  const base = typeof xdg === "string" && xdg.trim() !== "" ? xdg.trim() : join(homedir(), ".local", "share");
  return join(base, "zettel", "relay");
};

// PATH CONTAINMENT, THE GENERAL FORM: resolve() the joined path, then require it to sit AT OR
// UNDER `root` — a `..` segment, however deeply buried in a caller-supplied id or name, cannot
// walk the resolved path back outside `root` and still pass this. Applied to every fs join this
// module performs, on BOTH the caller-supplied `<recordId>` (the directory) and the
// caller-supplied `<name>` (the file within it) — a name that IS well-formed by the txn-filename
// grammar can legitimately carry its own `/` (a slash seat's convention, same as every other txn
// name in this codebase), which is exactly the shape `resolve()`-then-`startsWith()` still
// catches correctly: it constrains the RESOLVED path, never the segment count.
const contain = (root: string, ...segments: string[]): string => {
  const target = resolvePath(join(root, ...segments));
  if (target !== root && !target.startsWith(root + sep)) {
    throw new ContainmentRefusal(`refused: ${JSON.stringify(segments.join("/"))} resolves outside its containing directory`);
  }
  return target;
};

// Recursively list `*.json` files under `dir`, returning POSIX-style relative names (a
// namespaced txn name like `cc/gloss-review.5-9.json` lives at a nested path on disk, and this
// walk is what turns that back into one flat, sorted manifest) — the identical shape
// `listTxnFiles` (butler's server.ts) and `readDir` (doc-io.ts) already use for the same reason.
const listJsonFiles = (dir: string, prefix = ""): string[] => {
  if (!existsSync(dir)) return [];
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) out.push(...listJsonFiles(join(dir, entry.name), rel));
    else if (entry.isFile() && entry.name.endsWith(".json")) out.push(rel);
  }
  return out.sort();
};

/** One join entry, stored verbatim (spec §6: a claim, not a truth — the relay cannot verify a
 *  join token). */
export interface JoinEntry { readonly body: unknown; readonly bytes: number }

const JOIN_MAX_ENTRIES = 64;
const JOIN_MAX_BYTES = 8 * 1024;

export interface RelayStore {
  /** Does a mailbox exist for `recordId`? */
  readonly exists: (recordId: string) => boolean;
  readonly assetIds: (recordId: string) => readonly string[];
  readonly readAsset: (recordId: string, id: string) => string | null;
  readonly writeAsset: (recordId: string, id: string, json: string) => void;
  readonly readBase: (recordId: string) => string | null;
  readonly readTxns: (recordId: string) => readonly TxnFile[];
  readonly readTxn: (recordId: string, name: string) => string | null;
  /** Create a FRESH mailbox — throws if one already exists at `recordId` (relay-handlers.ts
   *  decides idempotency/collision BEFORE calling this; this function's own job is only "write
   *  once, never overwrite," enforced structurally). */
  readonly writeMailbox: (recordId: string, base: string, founding: TxnFile) => void;
  /** Land one txn file. Throws (does not overwrite) if `file.name` already exists — the caller
   *  decides idempotent-vs-collision before ever reaching here, same discipline as
   *  `writeMailbox`. */
  readonly writeTxn: (recordId: string, file: TxnFile) => void;
  readonly readJoins: (recordId: string) => readonly JoinEntry[];
  /** Append a join claim, bounded (spec §6): oldest evicted first past
   *  {@link JOIN_MAX_ENTRIES} entries; refuses (throws) an entry over {@link JOIN_MAX_BYTES}
   *  rather than truncating it — a claim stored partially is a claim that says something nobody
   *  sent. */
  readonly appendJoin: (recordId: string, body: unknown) => void;
  /** Every txn name landed so far, in landing order — the event log `eventsSince` slices. */
  readonly readEvents: (recordId: string) => readonly string[];
  readonly appendEvent: (recordId: string, name: string) => void;
}

export const makeRelayStore = (stateRoot: string): RelayStore => {
  const root = resolvePath(stateRoot);
  mkdirSync(root, { recursive: true });

  const recordDir = (recordId: string): string => contain(root, recordId);
  const basePath = (recordId: string): string => join(recordDir(recordId), "base.json");
  const txnsDir = (recordId: string): string => join(recordDir(recordId), "txns");
  const txnPath = (recordId: string, name: string): string => contain(txnsDir(recordId), name);
  const joinsPath = (recordId: string): string => join(recordDir(recordId), "joins.json");
  const eventsPath = (recordId: string): string => join(recordDir(recordId), "events.json");

  const assetPath = (recordId: string, id: string): string => {
    if (!/^[a-f0-9]{64}$/.test(id)) throw new ContainmentRefusal("attachment: invalid asset id");
    return join(recordDir(recordId), "assets", `${id}.json`);
  };
  const assetIds = (recordId: string): readonly string[] => {
    const dir = join(recordDir(recordId), "assets");
    return existsSync(dir) ? readdirSync(dir).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).map(n => n.slice(0, -5)).sort() : [];
  };
  const readAsset = (recordId: string, id: string): string | null => {
    const path = assetPath(recordId, id);
    return existsSync(path) ? readFileSync(path, "utf8") : null;
  };
  const writeAsset = (recordId: string, id: string, json: string): void => {
    const path = assetPath(recordId, id);
    mkdirSync(dirname(path), { recursive: true });
    const temporary = `${path}.${randomUUID()}.pending`;
    // Publish complete packets without replacing an existing one, even if another process won.
    try { writeFileSync(temporary, json); linkSync(temporary, path); }
    finally { if (existsSync(temporary)) unlinkSync(temporary); }
  };

  const exists = (recordId: string): boolean => existsSync(basePath(recordId));

  const readBase = (recordId: string): string | null => {
    const p = basePath(recordId);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };

  const readTxns = (recordId: string): readonly TxnFile[] => {
    const dir = txnsDir(recordId);
    return listJsonFiles(dir).map((name) => ({ name, json: readFileSync(join(dir, name), "utf8") }));
  };

  const readTxn = (recordId: string, name: string): string | null => {
    const p = txnPath(recordId, name);
    return existsSync(p) ? readFileSync(p, "utf8") : null;
  };

  const writeMailbox = (recordId: string, base: string, founding: TxnFile): void => {
    const dir = recordDir(recordId);
    if (existsSync(dir)) {
      throw new Error(`relay: a mailbox already exists at ${recordId} — writeMailbox is create-only`);
    }
    mkdirSync(join(dir, "txns"), { recursive: true });
    writeFileSync(basePath(recordId), base, "utf8");
    writeTxn(recordId, founding);
  };

  const writeTxn = (recordId: string, file: TxnFile): void => {
    const target = txnPath(recordId, file.name);
    mkdirSync(dirname(target), { recursive: true });
    try {
      writeFileSync(target, file.json, { encoding: "utf8", flag: "wx" }); // wx: fail if it exists
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "EEXIST") {
        throw new Error(`relay: txn ${JSON.stringify(file.name)} already exists (append-only, never overwritten)`);
      }
      throw err;
    }
  };

  const readJoins = (recordId: string): readonly JoinEntry[] => {
    const p = joinsPath(recordId);
    if (!existsSync(p)) return [];
    return JSON.parse(readFileSync(p, "utf8")) as readonly JoinEntry[];
  };

  const appendJoin = (recordId: string, body: unknown): void => {
    const bytes = Buffer.byteLength(JSON.stringify(body) ?? "null", "utf8");
    if (bytes > JOIN_MAX_BYTES) {
      throw new Error(`relay: join entry is ${bytes} bytes, over the ${JOIN_MAX_BYTES}-byte cap — refused, not truncated`);
    }
    const dir = recordDir(recordId);
    mkdirSync(dir, { recursive: true });
    const current = [...readJoins(recordId), { body, bytes }];
    // Oldest evicted first, bounded at JOIN_MAX_ENTRIES (spec §6) — `slice` from the tail keeps
    // the most-recently-appended entries, dropping however many the cap requires off the front.
    const bounded = current.length > JOIN_MAX_ENTRIES ? current.slice(current.length - JOIN_MAX_ENTRIES) : current;
    writeFileSync(joinsPath(recordId), JSON.stringify(bounded), "utf8");
  };

  const readEvents = (recordId: string): readonly string[] => {
    const p = eventsPath(recordId);
    if (!existsSync(p)) return [];
    return JSON.parse(readFileSync(p, "utf8")) as readonly string[];
  };

  const appendEvent = (recordId: string, name: string): void => {
    const dir = recordDir(recordId);
    mkdirSync(dir, { recursive: true });
    writeFileSync(eventsPath(recordId), JSON.stringify([...readEvents(recordId), name]), "utf8");
  };

  return {
    exists, assetIds, readAsset, writeAsset, readBase, readTxns, readTxn, writeMailbox, writeTxn,
    readJoins, appendJoin, readEvents, appendEvent,
  };
};
