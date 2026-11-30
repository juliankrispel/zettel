import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { doc, text, marker, island, inlineObject } from "./fixtures.js";
import { pid, pidCompare } from "./ids.js";
import { tx, apply } from "./transaction.js";
import { addMark, attributesAt } from "./marks.js";
import { spliceAt } from "./ops.js";
import { positionCount } from "./doc.js";
import type { Doc } from "./doc.js";
import type { Run } from "./runs.js";
import { serialize, deserialize } from "./serialize.js";
import { canonicalJson } from "./canonical-json.js";

// Semantic round-trip: full-space atom identity (live+dead runs) + effective marks per offset — NOT
// markOps array-identity (that canonicalizes) and NOT projection (circular dep). Recurses island slots.
//
// Uses canonicalJson (not JSON.stringify) to compare run arrays: the original doc's runs come from
// fixtures with arbitrary field insertion order, while the deserialized doc's runs come from
// JSON.parse of alphabetically-sorted canonicalJson output — JSON.stringify would report a spurious
// mismatch on field order alone, even for byte-identical values.
const withoutSlots = (r: Run): Record<string, unknown> => {
  const rest: Record<string, unknown> = { ...r };
  delete rest["slots"];
  return rest;
};

const sameDoc = (a: Doc, b: Doc): boolean => {
  const ar = [...a.store.runs()], br = [...b.store.runs()];
  if (canonicalJson(ar.map(withoutSlots)) !== canonicalJson(br.map(withoutSlots))) return false;
  const n = positionCount(a);
  if (positionCount(b) !== n) return false;
  for (let o = 0; o < n; o++) if (canonicalJson(attributesAt(a, o)) !== canonicalJson(attributesAt(b, o))) return false;
  // recurse island slots
  for (let i = 0; i < ar.length; i++) {
    const ra = ar[i], rb = br[i];
    if (ra && rb && ra.kind === "island" && rb.kind === "island")
      for (const k of Object.keys(ra.slots)) if (!sameDoc(ra.slots[k] as Doc, rb.slots[k] as Doc)) return false;
  }
  return true;
};

test("flat doc round-trips (semantic) and re-serialize is a byte fixpoint", () => {
  const d = doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "hello"));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);          // byte fixpoint
  expect(sameDoc(deserialize(s), d)).toBe(true);       // semantic
});

test("island slots round-trip recursively (zero per-type code)", () => {
  const cell = doc(text(pid("a", 0), "hi"));
  const d = doc(marker(pid("p", 0), "paragraph"), island(pid("t", 0), "figure", { k: 1 }, { caption: cell }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  const back = deserialize(s);
  // the nested slot Doc is reconstructed with a real store
  const isl = [...back.store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  const captionDoc = isl.slots["caption"];
  if (!captionDoc) throw new Error("expected caption slot");
  expect([...captionDoc.store.runs()].some((r) => r.kind === "text")).toBe(true);
});

test("a slot keyed \"__proto__\" survives a serialize round trip with its text", () => {
  const cell = doc(text(pid("a", 0), "hi"));
  const d = doc(island(pid("t", 0), "figure", {}, Object.fromEntries([["__proto__", cell]])));
  const back = deserialize(serialize(d));
  const isl = [...back.store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  expect(Object.hasOwn(isl.slots, "__proto__")).toBe(true);
  expect(Object.getPrototypeOf(isl.slots)).toBe(Object.prototype);
  const slot = Object.getOwnPropertyDescriptor(isl.slots, "__proto__")?.value as Doc;
  expect([...slot.store.runs()].map((r) => (r.kind === "text" ? r.text : ""))).toEqual(["hi"]);
  expect(serialize(back)).toBe(serialize(d));
});

test("tombstones + livenessId survive (full-space, no corrections)", () => {
  let d = doc(text(pid("a", 0), "abc"));
  d = apply(d, tx({ origin: "e", peer: "a" }, spliceAt(d, 1, 1, undefined, undefined, undefined, pid("a", 9))));
  const back = deserialize(serialize(d));
  expect([...back.store.runs()].some((r) => r.deleted)).toBe(true); // dead atom preserved
});

test("markOps canonicalize by pidCompare but resolve identically (projection-safe)", () => {
  // build a doc whose markOps append order != pidCompare order, assert re-serialize sorts them
  // and the semantic round-trip is projection-identical.
  const d0 = doc(marker(pid("p", 0), "paragraph"), text(pid("a", 0), "hello"));
  // append order: a high-peer id ("z") first, a low-peer id ("a") second — pidCompare
  // sorts by peer then counter, so canonical order is the REVERSE of append order here.
  const withBold = apply(d0, tx({ origin: "e1", peer: "z" }, addMark(d0, 0, 5, "bold", pid("z", 0))));
  const d = apply(withBold, tx({ origin: "e2", peer: "a" }, addMark(withBold, 0, 5, "italic", pid("a", 5))));

  // sanity: append order really does differ from pidCompare order
  expect(d.markOps.map((m) => m.id)).toEqual([pid("z", 0), pid("a", 5)]);
  expect(pidCompare(pid("a", 5), pid("z", 0))).toBeLessThan(0);

  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s); // byte fixpoint
  expect(sameDoc(deserialize(s), d)).toBe(true); // semantic round-trip (resolves identically regardless of array order)

  const parsed = JSON.parse(s) as { markOps: readonly { id: { peer: string; counter: number } }[] };
  const ids = parsed.markOps.map((m) => m.id);
  const sorted = [...ids].sort((a, b) => pidCompare(a, b));
  expect(ids).toEqual(sorted); // serialized markOps are in canonical pidCompare order
});

test("a record written at format version 1 is refused", () => {
  const s = serialize(doc(text(pid("a", 0), "x"))).replace('"v":2', '"v":1');
  expect(() => deserialize(s)).toThrow("unsupported doc format version 1 (expected 2)");
});

test("a table round-trips at version 2 with its rows, columns and cells", () => {
  const table = island(pid("t", 0), "table", {}, {
    rows: doc(marker(pid("r", 1), "paragraph"), marker(pid("r", 2), "paragraph")),
    columns: doc(marker(pid("c", 1), "paragraph")),
    "r:1|c:1": doc(marker(pid("w", 0), "paragraph"), text(pid("w", 1), "cell")),
  });
  const s = serialize(doc(marker(pid("p", 0), "paragraph"), table));
  expect(JSON.parse(s).v).toBe(2);
  expect(serialize(deserialize(s))).toBe(s);
  const back = [...deserialize(s).store.runs()].find((r) => r.kind === "island");
  expect(Object.keys((back as { slots: object }).slots).sort()).toEqual(["columns", "r:1|c:1", "rows"]);
});

test("a version-2 record whose slot body carries unplaced islands is rejected", () => {
  const slot = '{"markOps":[],"runs":[],"unplaced":{"a:9":{"id":{"counter":9,"peer":"a"},"kind":"island"}}}';
  const island = `{"id":{"counter":1,"peer":"a"},"kind":"island","props":{},"slots":{"body":${slot}},"type":"x"}`;
  expect(() => deserialize(`{"markOps":[],"runs":[${island}],"v":2}`)).toThrow(/carries "unplaced" islands/);
  // The same record without the key loads: the key is what is refused.
  const clean = island.replace(/,"unplaced":\{.*?\}\}\}/, "}");
  expect(() => deserialize(`{"markOps":[],"runs":[${clean}],"v":2}`)).not.toThrow();
});

// Pins v2 emission against a frozen record, at the layer where the emission rule lives.
test("v2 emission is byte-identical to the frozen fixture", () => {
  const frozen = readFileSync(
    new URL("../test-fixtures/pre-ship.doc.json", import.meta.url),
    "utf8",
  );
  expect(serialize(deserialize(frozen))).toBe(frozen);
});

test("unknown run kind is rejected (closed vocabulary)", () => {
  const s = serialize(doc(text(pid("a", 0), "x"))).replace('"kind":"text"', '"kind":"bogus"');
  expect(() => deserialize(s)).toThrow(/kind/i);
});

test("a text run missing its identity field (startId or text) is rejected", () => {
  const s = serialize(doc(text(pid("a", 0), "x")));
  const withoutStartId = s.replace('"startId":{"counter":0,"peer":"a"},', "");
  expect(() => deserialize(withoutStartId)).toThrow(/startId|text/i);
});

test("a marker run missing its identity field (id) is rejected", () => {
  const s = serialize(doc(marker(pid("p", 0), "paragraph")));
  const withoutId = s.replace('"id":{"counter":0,"peer":"p"},', "");
  expect(() => deserialize(withoutId)).toThrow(/id/i);
});

test("unknown island type is preserved verbatim (not rejected)", () => {
  const d = doc(island(pid("t", 0), "some-future-island-type", { k: 1 }));
  const s = serialize(d);
  const back = deserialize(s);
  const isl = [...back.store.runs()].find((r) => r.kind === "island") as import("./runs.js").IslandRun;
  expect(isl.islandType).toBe("some-future-island-type");
});

test("inline-object round-trips", () => {
  const d = doc(inlineObject(pid("o", 0), "widget", { size: 3 }));
  const s = serialize(d);
  expect(serialize(deserialize(s))).toBe(s);
  expect(sameDoc(deserialize(s), d)).toBe(true);
});
