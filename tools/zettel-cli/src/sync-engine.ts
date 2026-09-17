import { syncAssets, type AssetSyncReport } from "./sync-assets.ts";
import { diffManifests, hashOf, manifestOf } from "@zettel/collaboration";
import { readDir, writeTxn } from "./doc-io.ts";
import { acceptTxn } from "./txn-door.ts";
import { loadBinding, saveBinding, type SyncBinding } from "./sync-state.ts";
import type { RelayClient } from "./relay-client.ts";

// THE HOST SYNC ENGINE (spec §4): set reconciliation on (name, hash) between one bound local
// record directory and one relay mailbox. `diffManifests` (packages/collaboration/src/
// sync-manifest.ts) already IS the reconciliation rule; this module is the I/O around it — read
// the local txns, ask the relay for its manifest, diff, then push what the relay lacks and fetch
// what this host lacks. A fetched file lands through `acceptTxn` (the SAME door `POST /txn`
// uses) — never a raw write — so an arrival that fails chain validity (a stale below-frontier
// write from before a revoke this host has already folded in, a tampered signature, an
// unauthorized key) is refused and left OFF disk, to be re-offered by every future diff: the
// record's own fold is the decider, never this engine.

export interface SyncReport {
  readonly assets?: AssetSyncReport;
  readonly pushed: readonly string[];
  readonly fetched: readonly string[];
  readonly refused: readonly { readonly name: string; readonly reason: string }[];
  readonly collisions: readonly { readonly name: string; readonly hereHash: string; readonly thereHash: string }[];
}

type Collision = { readonly name: string; readonly hereHash: string; readonly thereHash: string };

// Spec §4's verbatim remedy sentence — a defect if paraphrased, per the task brief.
export const collisionSentence = (name: string): string =>
  `collision: ${name} — the same seat has signed different transactions under one name; ` +
  "a seat lives on exactly one host — mint a fresh seat for the second device";

// One entry per NAME, last write wins (there is only ever one collision per name — a name is
// either synced or diverged, never diverged twice), sorted for a deterministic report.
const dedupeCollisions = (entries: readonly Collision[]): readonly Collision[] => {
  const byName = new Map<string, Collision>();
  for (const c of entries) byName.set(c.name, c);
  return [...byName.values()].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
};

export interface SyncOnceOpts {
  /** Live hosts transfer attachments independently so large uploads do not queue text edits. */
  readonly attachments?: boolean;
  readonly binding: SyncBinding;
  readonly client: RelayClient;
  readonly keysRoot: string;
  readonly syncRoot: string;
  /** Current shelf, re-read at each sync boundary; standalone callers know only their binding. */
  readonly recordDirs?: () => readonly string[];
  /** Injected for tests; defaults to `console.warn`. Fires once per outstanding collision, every
   *  sync round (spec §4: "warned loudly on every sync"), with the verbatim remedy sentence —
   *  never only on the round a collision first appears, since a collision the protocol never
   *  resolves stays loud for as long as it stands. */
  readonly warn?: (line: string) => void;
}

/**
 * One reconciliation round for one bound record: read local txns, diff against the relay's
 * manifest, push what the relay lacks, fetch (through the door) what this host lacks. Collisions
 * from EITHER direction — the manifest diff itself, or a 409 on push — accumulate into the
 * binding's own persisted collision list (never cleared by this engine; the protocol never
 * resolves one) and are warned on every call, loudly, whether new this round or not. Every other
 * name still crosses: one bad name never blocks the rest (ADR 021).
 */
export const syncOnce = async (opts: SyncOnceOpts): Promise<SyncReport> => {
  const { binding, client, keysRoot, syncRoot } = opts;
  const warn = opts.warn ?? ((line: string) => console.warn(line));
  const dir = binding.dir;
  const checkedBinding = (): SyncBinding | null => loadBinding(syncRoot, binding.recordId, opts.recordDirs?.() ?? [], dir);
  checkedBinding();

  const { txns } = readDir(dir);
  const byName = new Map(txns.map((t) => [t.name, t]));
  const hereManifest = manifestOf(txns);

  const manifestRes = await client.manifest(binding.recordId);
  if (manifestRes.status !== 200) {
    throw new Error(
      `sync: relay manifest fetch for ${binding.recordId} failed (${manifestRes.status}): ` +
        JSON.stringify(manifestRes.body),
    );
  }
  const thereManifest = (manifestRes.body as { readonly manifest: readonly { name: string; hash: string }[] }).manifest;
  const diff = diffManifests(hereManifest, thereManifest);

  const pushed: string[] = [];
  const fetched: string[] = [];
  const refused: { name: string; reason: string }[] = [];
  let collisions: Collision[] = [...binding.collisions, ...diff.collisions];

  // PUSH: every local name the relay lacks.
  for (const name of diff.missingThere) {
    checkedBinding();
    const file = byName.get(name);
    if (file === undefined) continue; // defensive only — `diff` is derived FROM `hereManifest`
    const res = await client.postTxn(binding.recordId, { name: file.name, json: file.json });
    if (res.status === 201 || res.status === 200) {
      pushed.push(name);
    } else if (res.status === 409) {
      // The relay's OWN `hereHash`/`thereHash` are from ITS perspective (its stored bytes vs.
      // the posted bytes) — the mirror image of this engine's naming, so they are swapped here:
      // OUR local bytes are `hereHash` in OUR report, the relay's existing bytes are `thereHash`.
      const body = res.body as { readonly hereHash?: string };
      collisions.push({ name, hereHash: hashOf(file.json), thereHash: body.hereHash ?? "" });
    } else {
      const body = res.body as { readonly error?: string };
      refused.push({ name, reason: body.error ?? `relay refused the push (${res.status})` });
    }
  }

  // FETCH: every relay name this host lacks, through the door — never a raw write.
  const door = acceptTxn(keysRoot);
  for (const name of diff.missingHere) {
    const got = await client.fetchTxn(binding.recordId, name);
    if (got.status !== 200) {
      const body = got.body as { readonly error?: string };
      refused.push({ name, reason: body.error ?? `relay refused the fetch (${got.status})` });
      continue;
    }
    const { json } = got.body as { readonly json: string };
    checkedBinding();
    const decision = door(dir, name, json);
    if (!decision.ok) {
      refused.push({ name, reason: decision.refusal });
      continue;
    }
    writeTxn(dir, { name, json: decision.bytes });
    fetched.push(name);
  }

  collisions = [...dedupeCollisions(collisions)];
  for (const c of collisions) warn(collisionSentence(c.name));
  // Persisted unconditionally, even when this round found nothing new, so a caller reading
  // `loadBinding` later (a `zettel sync status`, a future CLI surface) always sees the CURRENT
  // set — never a snapshot that is one collision (or one healed name) stale.
  //
  // MERGED AGAINST THE FRESHEST ON-DISK BINDING, not the (possibly long-since-stale) `binding`
  // this call started with (task 6 fix): a long-lived caller — `serve-verb.ts`'s SSE subscription
  // holds ONE `SyncBinding` object for its entire connection lifetime and calls `syncOnce`
  // repeatedly against it — used to spread that ENTIRE stale object back over whatever else had
  // changed on disk in the meantime (e.g. `zettel_invite` appending a `pendingInvites` entry
  // concurrently), silently reverting it the next time this round's save landed. Only `collisions`
  // is this function's own field to own; every other field is read fresh and passed through
  // unmodified, so a concurrent write to a field `syncOnce` never touches always survives.
  saveBinding(syncRoot, { ...(checkedBinding() ?? binding), collisions });

  const assets = opts.attachments === false ? undefined : await syncAssets({ dir, recordId: binding.recordId, keysRoot, client, checkBinding: checkedBinding });
  for (const refusal of assets?.refused ?? []) warn(`${refusal.name}: ${refusal.reason}`);
  return { pushed, fetched, refused, collisions, ...(assets ? { assets } : {}) };
};
