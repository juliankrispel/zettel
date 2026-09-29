import { describe, expect, test } from "vitest";
import { createAllocator } from "@zettel/model";
import { shellPathFor } from "../../shelf.ts";
import { fetchKnownSeats, grantThenCatchUp, recordPathFor } from "./known-seats.ts";

// ROW 139, THE DEFECT ONLY A BROWSER SHOWED. The grant route is signed by the HOST as the sender's
// seat, so it spends one of that seat's counters in the record -- a counter the page's own
// allocator never saw. The reply that follows was then minted at a counter the record already
// holds, the butler refused it as a stale tab (412), and the send reported nothing while the
// reply never landed. Measured in the real-browser walk: `granted` gained the seat, the reply was
// absent from `read --comments`, and the console carried "412 (Precondition Failed)".
//
// The margin composer already closes this (`observeRecordCounters` after its grant); the zoom
// composer's grant must do the same before it resolves, or every "grant and mention" loses its
// reply.

interface Call { readonly url: string; readonly method: string; readonly body: unknown }

const stubFetch = (txnNames: readonly string[], grantStatus = 200) => {
  const calls: Call[] = [];
  const fetcher = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({ url, method, body: init?.body === undefined ? undefined : JSON.parse(String(init.body)) });
    if (url === "/.well-known/zettel/records/grant") {
      return new Response(JSON.stringify(grantStatus === 200 ? { granted: "cc/probe" } : { error: "cc/probe has not met this host" }), { status: grantStatus });
    }
    if (url.endsWith("/txns")) return new Response(JSON.stringify({ txns: txnNames.map((name) => ({ name })) }), { status: 200 });
    return new Response("not found", { status: 404 });
  }) as typeof fetch;
  return { fetcher, calls };
};

// ROW 180: THE `@` MENU IS THE ONE HIRING DOOR LEFT, so its seat list is the thing the staff
// page's retirement is not allowed to break. The reading it fetches no longer carries runners --
// there are none to carry -- and a host that still sends some (an older build, a stale cache) must
// not have them offered as colleagues this machine can summon.
const staffFetch = (body: unknown) => (async (input: RequestInfo | URL) => {
  if (String(input) === "/.well-known/zettel/staff") return new Response(JSON.stringify(body), { status: 200 });
  return new Response("not found", { status: 404 });
}) as typeof fetch;

// What `serve-verb.ts`'s `staff:` supplier actually sends, minus whatever the case under test omits.
const reading = (extra: Record<string, unknown>) => ({ running: [], runs: [], records: [], ...extra });

describe("fetchKnownSeats", () => {
  test("the @ menu offers introduced seats when the host has no runners at all", async () => {
    const seats = await fetchKnownSeats(staffFetch(reading({ introduced: [{ seat: "cc/brought", purpose: "review" }] })));
    expect(seats.map((s) => s.seat)).toEqual(["cc/brought"]);
    expect(seats.every((s) => s.source === "introduced")).toBe(true);
    expect(seats[0]!.purpose).toBe("review");
  });

  test("a snapshot that still carries runners does not offer them", async () => {
    const seats = await fetchKnownSeats(staffFetch(reading({
      // A FULLY VALID runner row, deliberately: a malformed one would be refused by the shape
      // check and prove only that the validator works, never that the mapping stopped.
      runners: [{ seat: "cc/old", hasResumeArgv: false, machine: { repos: [], egress: "none" } }],
      introduced: [],
    })));
    expect(seats).toEqual([]);
  });

  test("a host that answers no reading at all says so rather than offering nobody", async () => {
    const refusing = (async () => new Response(JSON.stringify({ error: "no staff reader" }), { status: 503 })) as typeof fetch;
    await expect(fetchKnownSeats(refusing)).rejects.toThrow("the staff reading answered 503");
  });
});

describe("grantThenCatchUp", () => {
  test("after the grant lands, the page's allocator is moved past the counter the host spent as this seat", async () => {
    const alloc = createAllocator("julian", 12);
    // The host signed the grant as julian.40 -- beyond anything this page minted.
    const { fetcher, calls } = stubFetch(["julian.0.json", "julian.1-39.json", "cc/opener.0.json", "julian.40.json"]);
    await grantThenCatchUp(fetcher, { record: () => "Colin from accounts", seat: "julian", alloc })("cc/probe");
    expect(calls.map((call) => `${call.method} ${call.url}`)).toEqual([
      "POST /.well-known/zettel/records/grant",
      "GET /Colin%20from%20accounts/txns",
    ]);
    expect(calls[0]!.body).toEqual({ record: "Colin from accounts", seat: "julian", grantee: "cc/probe" });
    expect(alloc.alloc(1)[0]).toEqual({ agent: "julian", counter: 41 });
  });

  test("another seat's counters never move this seat's allocator", async () => {
    const alloc = createAllocator("julian", 12);
    const { fetcher } = stubFetch(["julian.0-5.json", "cc/opener.0-900.json"]);
    await grantThenCatchUp(fetcher, { record: () => "notes", seat: "julian", alloc })("cc/probe");
    expect(alloc.alloc(1)[0]).toEqual({ agent: "julian", counter: 12 });
  });

  test("a refused grant throws the door's sentence and reads nothing further", async () => {
    const alloc = createAllocator("julian", 12);
    const { fetcher, calls } = stubFetch(["julian.40.json"], 403);
    await expect(grantThenCatchUp(fetcher, { record: () => "notes", seat: "julian", alloc })("cc/probe"))
      .rejects.toThrow("cc/probe has not met this host");
    expect(calls).toHaveLength(1);
    expect(alloc.alloc(1)[0]).toEqual({ agent: "julian", counter: 12 });
  });

  test("a record whose name has a segment separator reads its transactions under the same path the page uses", async () => {
    const alloc = createAllocator("julian", 0);
    const { fetcher, calls } = stubFetch(["julian.3.json"]);
    await grantThenCatchUp(fetcher, { record: () => "docs/margin", seat: "julian", alloc })("cc/probe");
    expect(calls[1]!.url).toBe("/docs/margin/txns");
  });

  test("the record is read when the grant runs, not when it is built: the page opens and swaps records after mounting its composer", async () => {
    const alloc = createAllocator("julian", 0);
    const { fetcher, calls } = stubFetch(["julian.3.json"]);
    let open = "";
    const grant = grantThenCatchUp(fetcher, { record: () => open, seat: "julian", alloc });
    open = "Colin from accounts";
    await grant("cc/probe");
    expect(calls[0]!.body).toEqual({ record: "Colin from accounts", seat: "julian", grantee: "cc/probe" });
    open = "Guru Board";
    await grant("cc/probe");
    expect(calls[2]!.body).toEqual({ record: "Guru Board", seat: "julian", grantee: "cc/probe" });
  });

  test("the record path is the page's own: identical to shellPathFor for every shape of name", () => {
    for (const name of ["notes", "Colin from accounts", "docs/margin", "Terradon/shelf", "a/b/c", "émigré & co", "100%"]) {
      expect(recordPathFor(name), name).toBe(shellPathFor(name));
    }
  });
});
