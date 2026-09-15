import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, join, resolve as resolvePath, sep } from "node:path";
import { homedir } from "node:os";
import { recordIdOf } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";

// HOST SYNC STATE (spec §4): relay URL, recordId <-> local dir binding, collisions, pending
// invites — lives OUTSIDE the record, one JSON file per recordId under a sync-state root. Never
// inside `base.json`/`txns/`: a record dir remains exactly `base.json + txns/`, everywhere,
// always. Mirrors relay-store.ts's own containment discipline exactly, narrowed to the ONE
// caller-supplied segment this store ever joins with a root: `recordId`.

export interface SyncBinding {
  readonly recordId: string;
  readonly relay: string;
  readonly dir: string;
  readonly collisions: readonly { readonly name: string; readonly hereHash: string; readonly thereHash: string }[];
  readonly pendingInvites: readonly { readonly seat: string; readonly secret: string }[];
}

/** `$XDG_DATA_HOME/zettel/sync`, else `~/.local/share/zettel/sync` — a plain constant (Task 4's
 *  own interface names it one), computed once from `process.env` at import time, mirroring the
 *  path shape `defaultHeldRoot`/`defaultKeysRoot`/`defaultRelayStateRoot` compute from an
 *  INJECTED env instead. Every caller that needs a different root for a test passes one
 *  explicitly (`syncOnce`'s own `syncRoot` parameter, `cmdServe`'s injectable `syncRoot` option)
 *  — nothing in this slice ever relies on this default resolving against a fake environment. */
const xdgDataHome = process.env["XDG_DATA_HOME"];
export const syncRootDefault: string =
  typeof xdgDataHome === "string" && xdgDataHome.trim() !== ""
    ? join(xdgDataHome.trim(), "zettel", "sync")
    : join(homedir(), ".local", "share", "zettel", "sync");

/** A caller-supplied `recordId` that resolved outside the sync-state root it was asked of —
 *  mirrors relay-store.ts's `ContainmentRefusal`, thrown rather than swallowed so a store test
 *  can prove the escape is actually blocked. */
export class ContainmentRefusal extends Error {}

const bindingPath = (syncRoot: string, recordId: string): string => {
  const root = resolvePath(syncRoot);
  const target = resolvePath(join(root, `${recordId}.json`));
  if (target !== root && !target.startsWith(root + sep)) {
    throw new ContainmentRefusal(`refused: ${JSON.stringify(recordId)} resolves outside its containing directory`);
  }
  return target;
};

export class RecordIdCollision extends Error {}

export const canonicalDir = (dir: string): string => existsSync(dir) ? realpathSync(dir) : resolvePath(dir);

/** Check the shelf even when no binding exists. Known directories include the standing binding
 *  and the requested destination (which need not exist yet when joining).
 *  ponytail: reads the shelf's records per sync operation; index founding identities if shelf size makes this costly. */
const requireUniqueRecordId = (recordId: string, dirs: readonly string[], known: readonly string[]): void => {
  const matches = new Set(known.map(canonicalDir));
  for (const dir of new Set(dirs.map(canonicalDir))) {
    if (!matches.has(dir) && recordIdOf(readDir(dir).txns) === recordId) matches.add(dir);
  }
  if (matches.size > 1) {
    throw new RecordIdCollision(
      `refused: record ID ${recordId} names multiple directories: ${[...matches].sort().map((d) => JSON.stringify(d)).join(", ")}; ` +
      "sharing and sync cannot choose between them. Use one local directory for this ID, keeping any existing sync binding pointed at that directory.",
    );
  }
};

/** dirs is the current host shelf; dir is the record being addressed, or a proposed join
 *  destination. Omit both only for a raw host-state read without a record context. */
export const loadBinding = (
  syncRoot: string, recordId: string, dirs: readonly string[] = [], dir?: string,
): SyncBinding | null => {
  const p = bindingPath(syncRoot, recordId);
  const binding = existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) as SyncBinding : null;
  requireUniqueRecordId(recordId, dirs, [
    ...(binding === null ? [] : [binding.dir]), ...(dir === undefined ? [] : [dir]),
  ]);
  return binding;
};

export const saveBinding = (syncRoot: string, binding: SyncBinding): void => {
  loadBinding(syncRoot, binding.recordId, [], binding.dir);
  const p = bindingPath(syncRoot, binding.recordId);
  mkdirSync(dirname(p), { recursive: true });
  writeFileSync(p, JSON.stringify(binding, null, 2), "utf8");
};

export const listBindings = (syncRoot: string): readonly SyncBinding[] => {
  const root = resolvePath(syncRoot);
  if (!existsSync(root)) return [];
  return readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isFile() && e.name.endsWith(".json"))
    .map((e) => JSON.parse(readFileSync(join(root, e.name), "utf8")) as SyncBinding)
    .sort((a, b) => (a.recordId < b.recordId ? -1 : a.recordId > b.recordId ? 1 : 0));
};
