import { test, expect } from "vitest";
import { readdirSync } from "node:fs";
import { join } from "node:path";
import { serialize, deserialize, canonicalJson } from "@zettel/model";
import { corpus } from "./corpus.ts";

// THE FROZEN CORPUS IS THE ARTIFACT. These base.json files are the byte-exact output of
// tools/md-import's importMarkdown, vendored by row 76 and completed by row 77 (`rich`), which
// then deleted the importer. Nothing in this repository can regenerate them: `birth + append`
// through the maintained Client diverges on four axes (an extra birth marker, `"deleted":false`
// presence, base-vs-txns shape, and fragmentation — the importer split text greedily at
// LEAF_TARGET=64, the store's sumTree splits balanced: [64,64,64,8] vs [49,51,51,49] on 200
// chars). So a red here is never fixed by re-recording a fixture. It means the MODEL moved, and
// that is the finding.
//
// This file is where md-import's cross-validation gate landed, widened from two fixtures to
// every fixture in the corpus. The half that died with it asserted that md-import's standalone
// stringifier agreed with the model's; there is only one stringifier now, so that assertion has
// no subject. The rejection tests it also carried (NaN/Infinity/undefined/non-plain) died as
// duplicates: `packages/model/src/canonical-json.test.ts:19` covers all five cases against the
// surviving implementation.
const FIXTURES = join(import.meta.dirname, "fixtures");
const names: string[] = readdirSync(FIXTURES)
  .filter((f) => f.endsWith(".base.json"))
  .map((f) => f.slice(0, -".base.json".length))
  .sort();

interface MarkOp { id: { agent: string; counter: number } }
interface Body { v: number; runs: { kind: string }[]; markOps: MarkOp[] }
const parse = (name: string): Body => JSON.parse(corpus(name)) as Body;

// Anti-vacuous. A `readdirSync` walk that finds nothing would make every `for` below a no-op and
// this file a gate that cannot fail — the one failure mode a corpus check must not have. The
// mark-ordering property in particular is vacuous on a fixture with zero markOps, and six of the
// eight have zero, so it is asserted separately that some fixture actually exercises it.
test("the corpus is populated, and something in it carries mark ops", () => {
  expect(names.length, "corpus fixtures found").toBeGreaterThanOrEqual(8);
  expect(names).toContain("rich");
  expect(names).toContain("first-principles");
  const withMarks = names.filter((n) => parse(n).markOps.length > 1);
  expect(withMarks.length, "fixtures that make the ordering property non-vacuous").toBeGreaterThanOrEqual(2);
});

for (const name of names) {
  // WAS `serialize(deserialize(fixture)) === fixture`. Row 173 moved the model on purpose: the
  // serializer now coalesces adjacent text runs with equal attributes and contiguous ids, because
  // without it the SAME document serialized to different bytes depending on the path that derived
  // it — and two things compare those bytes, one of them a refusal that tells a person to "read
  // again". `first-principles` is the fixture that noticed: 217 runs become 112, with every
  // character identical by id and liveness. That is coalescing working, on an artifact recorded
  // by an importer that split greedily at LEAF_TARGET=64 and no longer exists to re-record it.
  //
  // So the fixture bytes stay frozen as the INPUT artifact, and the property becomes the one a
  // canonical serializer can keep: canonicalization is IDEMPOTENT, and it changes no character.
  // The header's law is intact — a red here still means the model moved. It moved once, by
  // ruling, and this is what that looks like written down.
  test(`${name}: canonicalization is idempotent and changes no character`, () => {
    const json = corpus(name);
    const once = serialize(deserialize(json));
    expect(serialize(deserialize(once)), "a second pass must change nothing").toBe(once);

    const chars = (body: string): string => {
      const out: string[] = [];
      for (const r of (JSON.parse(body) as { runs: readonly Record<string, any>[] }).runs) {
        const anchor = (r["startId"] ?? r["id"]) as { agent: string; counter: number };
        const n = r["kind"] === "text" ? (r["text"] as string).length : 1;
        for (let k = 0; k < n; k++) out.push(`${anchor.agent}:${anchor.counter + k}:${r["deleted"] === true ? "d" : "l"}`);
      }
      return out.join(",");
    };
    expect(chars(once), "coalescing may regroup runs, never alter characters").toBe(chars(json));
  });

  test(`${name}: is a canonical fixpoint of the model's stringifier (ADR 015)`, () => {
    const json = corpus(name);
    expect(canonicalJson(JSON.parse(json))).toBe(json);
  });

  test(`${name}: markOps ascend by id (agent, then counter)`, () => {
    const ops = parse(name).markOps;
    for (let i = 1; i < ops.length; i++) {
      const a = ops[i - 1]!.id;
      const b = ops[i]!.id;
      expect(
        a.agent < b.agent || (a.agent === b.agent && a.counter < b.counter),
        `${name} markOps[${i}] follows markOps[${i - 1}]`,
      ).toBe(true);
    }
  });
}

// The two corpus documents with real structure, characterized so a regenerated fixture cannot
// slip through looking canonical. These assert about the FROZEN BYTES, not about any importer.
test("first-principles is a valid v1 body carrying the corpus's block vocabulary", () => {
  const body = parse("first-principles");
  expect(body.v).toBe(1);
  expect(body.runs.length).toBeGreaterThan(50);
  expect(body.runs.every((r) => ["text", "marker", "island", "inline-object"].includes(r.kind))).toBe(true);
  const markerTypes = new Set(
    (body.runs as { kind: string; markerType?: string }[])
      .filter((r) => r.kind === "marker")
      .map((m) => m.markerType),
  );
  expect(markerTypes).toContain("heading");
  expect(markerTypes).toContain("list-item");
});

test("rich carries the nested list, the code fence's lang, and the link's href", () => {
  const body = parse("rich") as unknown as {
    runs: {
      kind: string;
      markerType?: string;
      attrs?: Record<string, unknown>;
      id?: { counter: number };
      parent?: { counter: number };
    }[];
    markOps: { type: string; value?: string }[];
  };
  const markers = body.runs.filter((r) => r.kind === "marker");
  const lists = markers.filter((m) => m.markerType === "list");
  expect(lists.length, "outer list + one nested list").toBe(2);
  const itemCounters = new Set(markers.filter((m) => m.markerType === "list-item").map((i) => i.id!.counter));
  expect(itemCounters.has(lists[1]!.parent!.counter), "nested list parented to a list-item").toBe(true);
  expect(markers.find((m) => m.markerType === "code")!.attrs).toEqual({ lang: "ts" });
  expect(body.markOps.find((o) => o.type === "link")!.value).toBe("https://zettel.test/x");
});
