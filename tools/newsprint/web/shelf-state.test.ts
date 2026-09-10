import { describe, expect, it } from "vitest";
import { fetchShelfState, stateSentence } from "./shelf-state.ts";

const ok = (body: unknown): typeof fetch =>
  (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;

describe("fetchShelfState", () => {
  it("carries the states a server answered with", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [{ record: "margin", waiting: true, reason: { rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 } }],
    }));
    expect(answer.error).toBeUndefined();
    expect(answer.states).toHaveLength(1);
    expect(answer.states[0]!.record).toBe("margin");
  });

  // ABSENCE REFUSES. Every failure carries BOTH an empty list and a reason, and no path returns
  // an empty list silently -- the same law documents.ts is built around.
  it("refuses with a sentence when the server cannot be reached", async () => {
    const dead = (async () => { throw new Error("ECONNREFUSED"); }) as unknown as typeof fetch;
    const answer = await fetchShelfState("http://x", "julian", dead);
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("ECONNREFUSED");
    expect(answer.error).toContain("unknown, not empty");
  });

  it("refuses on a non-ok status rather than reporting nothing owed", async () => {
    const boom = (async () => new Response("no", { status: 503 })) as unknown as typeof fetch;
    const answer = await fetchShelfState("http://x", "julian", boom);
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("503");
  });

  // THE SHAPE IS CHECKED, NOT ASSERTED. `body as ...` compiles for a string and iterates to zero
  // states, which is how a server's complaint becomes "nothing is owed".
  it("refuses a body that is not a state list", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({ states: "everything is fine" }));
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("was not a shelf state");
  });

  // THE TAG IS NOT THE PAYLOAD. A server that answers `{rule: "owed"}` with no `count` or
  // `counterpart` must refuse the whole answer, not render "undefined threads waiting on you —
  // undefined" -- the exact substitution this module exists to forbid.
  it("refuses a state whose owed reason is missing its payload fields", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [{ record: "margin", waiting: true, reason: { rule: "owed" } }],
    }));
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("unknown, not empty");
  });

  it("refuses a state whose here reason's seats is not an array of strings", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [{ record: "margin", waiting: true, reason: { rule: "here", seats: "julian" } }],
    }));
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("unknown, not empty");
  });

  // WHOLE-BRANCH REVIEW, F2. A body where ONE entry does not parse (the ordinary way this
  // happens: a server one release ahead emits a `ShelfStateReason` variant this build's
  // `isReason` does not recognise yet) must not cost every OTHER record its second line and the
  // whole band -- that was the failure mode before this test existed. The good rows still come
  // back, and the reader is told one row is missing rather than the pane looking like nothing is
  // owed anywhere.
  it("degrades the one entry that will not parse, and keeps the rest", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [
        { record: "margin", waiting: true, reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } },
        { record: "roadmap", waiting: true, reason: { rule: "urgent" } }, // a variant this build has never heard of
      ],
    }));
    expect(answer.states).toHaveLength(1);
    expect(answer.states[0]!.record).toBe("margin");
    expect(answer.error).toContain("1 of 2");
  });

  // ...AND WHEN NOTHING PARSES, there is nothing to degrade to -- this is indistinguishable from
  // the pre-existing full-refusal cases above, and the two prior tests
  // ("...missing its payload fields" / "...seats is not an array of strings") already cover this
  // shape with a single bad entry; this one confirms it holds with more than one, all bad.
  it("refuses when every entry fails to parse, same as before", async () => {
    const answer = await fetchShelfState("http://x", "julian", ok({
      states: [
        { record: "margin", waiting: true, reason: { rule: "owed" } },
        { record: "roadmap", waiting: true, reason: { rule: "urgent" } },
      ],
    }));
    expect(answer.states).toEqual([]);
    expect(answer.error).toContain("unknown, not empty");
  });

  it("names the viewer in the query, because the answer is per-reader", async () => {
    let asked = "";
    const spy = (async (url: string) => {
      asked = url;
      return new Response(JSON.stringify({ states: [] }), { status: 200 });
    }) as unknown as typeof fetch;
    await fetchShelfState("http://x", "cc/gloss-review", spy);
    expect(asked).toContain("as=cc%2Fgloss-review");
  });
});

describe("stateSentence", () => {
  it("rule 1 puts the reader first and joins the rest", () => {
    expect(stateSentence({ rule: "here", seats: ["julian", "atlas", "rachel"] }, "julian"))
      .toBe("you, atlas and rachel are here");
  });

  it("rule 1 without the reader names only the others", () => {
    expect(stateSentence({ rule: "here", seats: ["atlas"] }, "julian")).toBe("atlas is here");
  });

  it("rule 2 names the counterpart", () => {
    expect(stateSentence({ rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 }, "julian"))
      .toBe("1 thread waiting on you — advisor/claude");
  });

  it("rule 2 counts the counterparts it does not name", () => {
    expect(stateSentence({ rule: "owed", count: 2, counterpart: "advisor/claude", others: 1 }, "julian"))
      .toBe("2 threads waiting on you — advisor/claude +1");
  });

  it("rule 4 says whose the open threads are not", () => {
    expect(stateSentence({ rule: "open", count: 3 }, "julian")).toBe("3 threads open, none yours");
  });

  it("rule 5 dates the silence", () => {
    expect(stateSentence({ rule: "quiet", since: "2026-08-12T09:00:00Z" }, "julian"))
      .toBe("quiet since 12 August");
  });

  // RULE 6 IS SILENCE, NOT A SHRUG. Null, so the view renders no element at all.
  it("rule 6 has no sentence", () => {
    expect(stateSentence({ rule: "silent" }, "julian")).toBeNull();
  });

  // ...and an unreadable record says so, rather than borrowing rule 5's calm.
  it("an unknown record does not sound quiet", () => {
    const said = stateSentence({ rule: "unknown", detail: "base.json is not JSON" }, "julian");
    expect(said).toContain("could not be read");
    expect(said).not.toContain("quiet");
  });
});


it("the desktop and top-bar waiting sentences exclude news", async () => {
  const { waitingSentence } = await import("./shelf-state.ts");
  expect(waitingSentence(3)).toBe("3 waiting on you");
  expect(waitingSentence(0)).toBe("Nothing waiting on you");
  expect(waitingSentence(null)).toBe("Colophon isn't reachable");
});


it("counts only the independent owed field and refuses absent or malformed debt", async () => {
  const { owedCount } = await import("./shelf-state.ts");
  const state = { record: "a", waiting: false, reason: { rule: "here" as const, seats: ["reader"] } };
  expect(owedCount({ states: [{ ...state, owed: { count: 3, counterpart: "advisor/one" } }, { ...state, record: "b", owed: { count: 2, counterpart: "advisor/two" } }] })).toBe(5);
  expect(owedCount({ states: [{ ...state, owed: null }] })).toBe(0);
  expect(owedCount({ states: [state] })).toBeNull();
  expect(owedCount({ states: [{ ...state, owed: { count: -1, counterpart: "advisor/one" } }] })).toBeNull();
  expect(owedCount({ states: [], error: "offline" })).toBeNull();
});
