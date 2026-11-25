// GATE 1 -- the two replay engines must agree, or the time machine is a lie.
//
// The Store replays a canonically-ordered log with checkpoints; `loadDoc` replays a txn file set
// from base. They are independent implementations of one claim ("any prefix is a complete
// document"), so equivalence is the only thing that makes `docAt` trustworthy as a reading.
//
// SAMPLED, DELIBERATELY, AND THIS BANNER SAYS SO. `docs/margin.zettel` grows; asserting every k
// is a cost that scales with the record forever. The sample is chosen where the bug lives:
// every checkpoint edge (k = 64m, and +/-1 around each), both endpoints, and a deterministically
// seeded handful of interior k. Stride edges are where a resume-from-checkpoint bug hides.
//
// Reading a live record in a test is sound: the covenant bars WRITES. A real aged record is the
// aged-fixture doctrine at its best -- it has shapes no hand-built fixture would think of.
import { test, expect } from "vitest";
import { readFileSync, readdirSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
// Bare `@zettel/*` specifiers only resolve inside a package that DECLARES the dependency (pnpm
// symlinks node_modules per-package, not at the repo root) -- and `scripts/` is not itself a
// workspace package, so it has no `@zettel/editor-core` or `@zettel/model` of its own to resolve
// against. `tools/collab-proto` and `packages/editor-core` each declare the deps they use, so
// importing them by RELATIVE path lets Node resolve their OWN bare specifiers from their OWN
// `node_modules` (resolution follows the file that contains the specifier, not the importer) --
// the same reason `../packages/collaboration/src/doc-dir.ts` below works despite `doc-dir.ts` itself
// importing `@zettel/model` by bare name.
import { createStore, type ExternalEntry } from "../packages/editor-core/src/index.ts";
import { deserialize } from "../packages/model/src/index.ts";
import { loadDoc, docDigest, type TxnFile } from "../packages/collaboration/src/doc-dir.ts";
import { txnFromJson, txnOf, rangeStart, rangeEnd } from "../packages/collaboration/src/txn-io.ts";

// scripts/ has no import.meta.dirname guarantee across every runner this suite might see, so
// this uses the same fileURLToPath idiom scripts/publish-fences.test.ts already relies on.
const here = dirname(fileURLToPath(import.meta.url));
const RECORD = join(here, "..", "docs", "margin.zettel");
const STRIDE = 64;

const txnFiles = (): TxnFile[] => {
  const out: TxnFile[] = [];
  const walk = (dir: string, prefix: string): void => {
    for (const e of readdirSync(dir, { withFileTypes: true })) {
      if (e.isDirectory()) walk(join(dir, e.name), `${prefix}${e.name}/`);
      else if (e.name.endsWith(".json")) out.push({ name: `${prefix}${e.name}`, json: readFileSync(join(dir, e.name), "utf8") });
    }
  };
  walk(join(RECORD, "txns"), "");
  return out;
};

// The Store's canonical order, built from the same envelope fields `loadDoc` sorts on. Uses
// txn-io's own `rangeStart`/`rangeEnd` rather than a raw `range.split("-")` -- a range token is
// `<from>-<to>` for a multi-counter batch but a lone `<n>` for a single-counter one (real files in
// this record, e.g. `julian-krispel.0.json`), and the exported helpers already handle both instead
// of re-deriving that parsing here a second time.
const entriesOf = (files: readonly TxnFile[]): ExternalEntry[] =>
  files.map((f) => {
    const env = txnFromJson(f.json);
    return {
      txn: txnOf(env),
      order: { seq: env.seq, agent: env.agent, counter: rangeStart(env.range) },
      consumed: rangeEnd(env.range),
    };
  });

// `loadDoc` sorts internally, so feeding it a prefix requires the SAME canonical order the Store
// uses -- otherwise this compares two different transaction sets and calls the difference a bug.
const canonicalOrder = (files: readonly TxnFile[]): TxnFile[] => {
  const keyed = files.map((f) => ({ f, env: txnFromJson(f.json) }));
  keyed.sort((a, b) =>
    a.env.seq !== b.env.seq ? a.env.seq - b.env.seq
      : a.env.agent < b.env.agent ? -1 : a.env.agent > b.env.agent ? 1
        : rangeStart(a.env.range) - rangeStart(b.env.range));
  return keyed.map((k) => k.f);
};

const sampleKs = (n: number): number[] => {
  const ks = new Set<number>([0, n]);
  for (let m = STRIDE; m <= n; m += STRIDE) { ks.add(m - 1); ks.add(m); ks.add(m + 1); }
  // Deterministic interior sample -- a fixed multiplier, never Math.random, so a failure reproduces.
  for (let i = 1; i <= 8; i++) ks.add((i * 2654435761) % (n + 1));
  return [...ks].filter((k) => k >= 0 && k <= n).sort((a, b) => a - b);
};

test("docAt(k) is byte-identical to a fresh loadDoc truncated at k, at sampled k", () => {
  const files = canonicalOrder(txnFiles());
  const baseJson = readFileSync(join(RECORD, "base.json"), "utf8");
  const store = createStore(deserialize(baseJson), { agent: "gate" });
  store.applyExternal(entriesOf(files));
  store.getDoc(); // populate the checkpoint ladder, as any live surface would

  const ks = sampleKs(files.length);
  expect(ks.length).toBeGreaterThan(2); // the sample must not be vacuous

  // The record's size determines whether the stride-edge half of the sample means anything: below
  // STRIDE transactions there is no checkpoint to straddle, so that half of `sampleKs` degenerates
  // to duplicates of the endpoints. Reported rather than left for a reader to infer.
  console.log(
    `docat-equivalence: record has ${files.length} txns, sampled ${ks.length} k values` +
    (files.length < STRIDE
      ? ` -- record is SMALLER than STRIDE=${STRIDE}: the checkpoint-edge half of the sample is INERT (no stride boundary exists yet).`
      : ` -- record exceeds STRIDE=${STRIDE}, so the checkpoint-edge half of the sample is live.`),
  );

  for (const k of ks) {
    const viaStore = docDigest(store.docAt(k));
    const viaLoad = docDigest(loadDoc(baseJson, files.slice(0, k), () => {}, () => {}));
    expect(viaStore, `prefix k=${k} of ${files.length}`).toBe(viaLoad);
  }
});
