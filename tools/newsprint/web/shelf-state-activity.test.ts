// Task 2 of the change-awareness slice-1 plan, client half: `activity` crosses the wire only when
// every field of it is the right shape.
//
// THE TAG IS NOT THE PAYLOAD, the same discipline `isReason` carries: a half-shaped summary would
// render as a mark nobody can explain ("changed by undefined"), and a mark is a claim about
// somebody's work. A row keeps its state and loses only its activity when the summary is wrong.
import { describe, expect, it } from "vitest";
import { fetchShelfState } from "./shelf-state.ts";

const answer = (activity: unknown) => {
  const body = { states: [{ record: "notes", waiting: false, reason: { rule: "silent" }, activity }] };
  return async () => new Response(JSON.stringify(body), { status: 200 }) as unknown as Response;
};

const whole = {
  edits: [{ file: "alex.4-9.json", seat: "alex" }],
  truncated: false,
  retitledBy: null,
  createdBy: "julian",
};

describe("shelf state · activity", () => {
  it("keeps a whole summary", async () => {
    const { states } = await fetchShelfState("http://127.0.0.1:9388", "julian", answer(whole) as typeof fetch);
    expect(states[0]?.activity).toEqual(whole);
  });

  it("drops a summary whose edit has no seat, and keeps the row", async () => {
    const holed = { ...whole, edits: [{ file: "alex.4-9.json" }] };
    const { states } = await fetchShelfState("http://127.0.0.1:9388", "julian", answer(holed) as typeof fetch);
    expect(states).toHaveLength(1);
    expect(states[0]?.activity ?? null).toBeNull();
  });

  it("drops a summary whose truncated is not a boolean", async () => {
    const holed = { ...whole, truncated: "no" };
    const { states } = await fetchShelfState("http://127.0.0.1:9388", "julian", answer(holed) as typeof fetch);
    expect(states[0]?.activity ?? null).toBeNull();
  });

  it("reads a record with no activity as null, not as an empty summary", async () => {
    const { states } = await fetchShelfState("http://127.0.0.1:9388", "julian", answer(null) as typeof fetch);
    expect(states).toHaveLength(1);
    expect(states[0]?.activity ?? null).toBeNull();
  });

  it("accepts a server that does not send activity at all", async () => {
    const body = { states: [{ record: "notes", waiting: false, reason: { rule: "silent" } }] };
    const doFetch = (async () => new Response(JSON.stringify(body), { status: 200 })) as unknown as typeof fetch;
    const { states } = await fetchShelfState("http://127.0.0.1:9388", "julian", doFetch);
    expect(states).toHaveLength(1);
    expect(states[0]?.activity ?? null).toBeNull();
  });
});
