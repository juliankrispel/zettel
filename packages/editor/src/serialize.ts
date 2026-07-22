import { sumTree, type Doc, type Run } from "@zettel/model";

const FORMAT_VERSION = 1;

// A Doc's runs are plain JSON data (PositionId = {agent, counter}, strings,
// attrs) EXCEPT island runs, whose `slots` nest full Docs backed by a RunStore
// object that JSON.stringify cannot faithfully capture. The probe has no
// islands; recursive slot serialization is a named deferral -- throw rather
// than silently corrupt. Full-space: tombstones (deleted / livenessId) are
// serialized so convergence + undo-after-reload semantics survive.
const assertNoIsland = (runs: readonly Run[]): void => {
  for (const r of runs) {
    if (r.kind === "island") {
      throw new Error("@zettel/editor: island serialization is not yet supported (deferred; the probe has no islands)");
    }
  }
};

// Serialize a Doc to a v1 JSON string. CONTRACT: run `attrs` and inline-object
// `props` must be JSON-serializable values (strings/numbers/booleans/null/
// plain objects/arrays). The model only ever emits such attrs today, so this
// holds; a non-JSON value (Date, Map, function, undefined) would round-trip
// lossily via JSON.stringify rather than throw -- if a future run type admits
// arbitrary props, add a JSON-safety guard alongside assertNoIsland.
export const serialize = (d: Doc): string => {
  const runs = [...d.store.runs()];
  assertNoIsland(runs);
  return JSON.stringify({ v: FORMAT_VERSION, runs, markOps: d.markOps });
};

export const deserialize = (str: string): Doc => {
  const o = JSON.parse(str) as { v?: number; runs?: Run[]; markOps?: unknown[] };
  if (o.v !== FORMAT_VERSION) {
    throw new Error(`@zettel/editor: unsupported doc format version ${String(o.v)} (expected ${FORMAT_VERSION})`);
  }
  return { store: sumTree(o.runs ?? []), markOps: (o.markOps ?? []) as Doc["markOps"] };
};
