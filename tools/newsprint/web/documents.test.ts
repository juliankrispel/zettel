// @vitest-environment jsdom
//
// THE MODEL BEHIND THE LEFT PANE'S DOCUMENT LIST.
//
// Two questions, both answerable without a DOM: *what is on this server* and *which of them am I
// looking at*. They are separated from the view because the interesting failures are all here --
// a shelf that could not be read, a name that cannot be told from a pathname -- and a failure you
// can only observe by rendering it is a failure nobody writes a test for.
//
// THE HOUSE LAW THIS FILE EXISTS TO ENFORCE is "absence refuses; it never substitutes". A fetch
// that failed and a server with no documents are DIFFERENT FACTS, and the shape that loses the
// difference is `catch { return [] }` -- after which the pane confidently reports "no documents"
// about a server it never reached. So every failure gate below asserts the error sentence as well
// as the empty list: the list being empty is not the finding, the reason is.
import { describe, expect, test } from "vitest";
import { currentDocumentName, fetchDocuments, fetchArrangement, matchingDocuments } from "./documents.ts";

/**
 * A stub `fetch`, recording what it was asked for.
 *
 * Recording the URL is not decoration: `fetchDocuments` takes an ORIGIN and has to turn it into
 * the shelf's URL itself, and the way that goes wrong -- appending to a path instead of replacing
 * it, dropping the trailing slash -- produces a request that a stub returning a fixed body would
 * answer just as happily as the right one.
 */
const answering = (over: {
  readonly status?: number;
  readonly body?: unknown;
  readonly bodyThrows?: boolean;
  readonly rejects?: string;
} = {}): { readonly doFetch: typeof fetch; readonly urls: string[] } => {
  const urls: string[] = [];
  const status = over.status ?? 200;
  const doFetch = (async (input: unknown) => {
    urls.push(String(input));
    if (over.rejects !== undefined) throw new TypeError(over.rejects);
    return {
      ok: status >= 200 && status < 300,
      status,
      json: async () => {
        if (over.bodyThrows === true) throw new SyntaxError("Unexpected token < in JSON at position 0");
        return over.body;
      },
    } as unknown as Response;
  }) as unknown as typeof fetch;
  return { doFetch, urls };
};

const shelf = [
  { name: "margin", path: "/Users/j/notes/margin.zettel", root: "/Users/j/notes" },
  { name: "roadmap", path: "/Users/j/projects/roadmap.zettel", root: "/Users/j/projects" },
];

test("copy notices survive the wire boundary; malformed notices refuse", async () => {
  const body = [{ ...shelf[0], copies: ["snapshot"] }];
  const answer = await fetchDocuments("http://localhost:9388", answering({ body }).doFetch);
  expect(answer.docs[0]?.copies).toEqual(["snapshot"]);
  const bad = await fetchDocuments("http://localhost:9388", answering({ body: [{ ...shelf[0], copies: "snapshot" }] }).doFetch);
  expect(bad.error).toBeDefined();
});

describe("fetchDocuments", () => {
  test("asks the server root once and returns what the shelf listed", async () => {
    const { doFetch, urls } = answering({ body: shelf });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);

    // Cardinality on the CALL, not just the result: a retry loop or a double-invocation would
    // return an identical list while hammering the butler once per render.
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe("http://127.0.0.1:4321/");
    expect(got.error).toBeUndefined();
    expect(got.docs).toHaveLength(2);
    expect(got.docs.map((doc) => doc.name)).toEqual(["margin", "roadmap"]);
    expect(got.docs[0]!.path).toBe("/Users/j/notes/margin.zettel");
    expect(got.docs.map((doc) => doc.root)).toEqual(["/Users/j/notes", "/Users/j/projects"]);
  });

  test("an already-running older server is enriched from its handshake roots", async () => {
    const legacyShelf = shelf.map(({ name, path }) => ({ name, path }));
    const urls: string[] = [];
    const doFetch = (async (input: unknown) => {
      const url = String(input);
      urls.push(url);
      const body = url.endsWith("/.well-known/zettel")
        ? { roots: ["/Users/j/notes", "/Users/j/projects"] }
        : legacyShelf;
      return { ok: true, status: 200, json: async () => body } as Response;
    }) as typeof fetch;

    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(urls).toEqual([
      "http://127.0.0.1:4321/",
      "http://127.0.0.1:4321/.well-known/zettel",
    ]);
    expect(got.docs.map((doc) => doc.root)).toEqual(["/Users/j/notes", "/Users/j/projects"]);
  });

  test("an origin carrying a path still asks for the ROOT", async () => {
    // The editor page's own URL is `/<name>/`, so the natural mistake -- concatenating "/" onto
    // wherever we happen to be -- produces `/margin//`, which is a document sub-path, not the
    // shelf. This gate is the reason the origin is resolved rather than concatenated.
    const { doFetch, urls } = answering({ body: shelf });
    await fetchDocuments("http://127.0.0.1:4321/margin/", doFetch);
    expect(urls[0]).toBe("http://127.0.0.1:4321/");
  });

  test("a non-200 answer is a stated reason, never an empty shelf", async () => {
    const { doFetch } = answering({ status: 503, body: shelf });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    // The status is IN the sentence. "Something went wrong" is not a sentence a reader can act
    // on; "the server answered 503" tells them the butler is up and refusing, not gone.
    expect(got.error, "a non-200 must state its status").toContain("503");
    expect(got.error).toMatch(/[a-z]/);
  });

  test("a rejected fetch never throws, and says the server was not reached", async () => {
    const { doFetch } = answering({ rejects: "Failed to fetch" });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error, "the transport failure must reach the reader").toContain("Failed to fetch");
  });

  test("a body that is not JSON is a stated reason", async () => {
    // The butler answers `/` with HTML when the caller asks for `text/html`. If that negotiation
    // ever shifts, this is the shape the page sees: a 200 whose body will not parse.
    const { doFetch } = answering({ bodyThrows: true });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error, "an unparseable body must be stated").toBeDefined();
    expect(got.error).toContain("readable");
  });

  test("a JSON body of the wrong shape is a stated reason, not a silent empty list", async () => {
    // THIS IS THE HOUSE-LAW GATE. `{"error": "..."}` is a perfectly good JSON body, and code that
    // does `(await res.json()) as ShelfDocument[]` will hand the view an object it will iterate
    // to zero rows -- reporting "no documents" about a server that answered with a complaint.
    const { doFetch } = answering({ body: { error: "no roots configured" } });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error, "a non-list body must refuse, not substitute an empty list").toBeDefined();
  });

  test("entries that are not documents are refused rather than half-rendered", async () => {
    const { doFetch } = answering({ body: [{ name: "margin" }, 7] });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error).toBeDefined();
  });

  test("a genuinely empty shelf is an empty list with NO error", async () => {
    // The other half of the house law: refusing must stay distinguishable from succeeding at
    // nothing. If this gate ever reds alongside the failure gates, the two facts have merged.
    const { doFetch } = answering({ body: [] });
    const got = await fetchDocuments("http://127.0.0.1:4321", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error).toBeUndefined();
  });

  test("a malformed origin is refused rather than thrown", async () => {
    const { doFetch, urls } = answering({ body: shelf });
    const got = await fetchDocuments("not an origin", doFetch);
    expect(got.docs).toHaveLength(0);
    expect(got.error).toBeDefined();
    expect(urls, "a URL that cannot be built is never requested").toHaveLength(0);
  });
});

describe("fetchArrangement", () => {
  test("the arrangement is fetched, and a failure carries a sentence rather than an empty list", async () => {
    const groups = [{
      title: "Margins", level: 1, note: "", root: "/r",
      members: [{ name: "margin", outcome: "resolved", record: "margin" }],
    }];
    const unreadable = [{ root: "/broken", detail: "Unexpected end of JSON input" }];
    const ok = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({ groups, unreadable }), { status: 200 }));
    expect(ok.groups).toEqual(groups);
    // A ROOT WHOSE ARRANGEMENT WILL NOT LOAD SURVIVES THE FETCH. Dropping it here would put the
    // lie back one layer up: the pane would say "nothing arranged" about a root that IS arranged.
    expect(ok.unreadable).toEqual(unreadable);
    expect(ok.error).toBeUndefined();

    const bad = await fetchArrangement("http://x/", async () => { throw new Error("ECONNREFUSED"); });
    expect(bad.groups).toEqual([]);
    expect(bad.unreadable).toEqual([]);
    expect(bad.error, "an empty arrangement and a failed one are different answers")
      .toContain("ECONNREFUSED");
  });

  test("a bad origin is refused rather than thrown", async () => {
    const got = await fetchArrangement("not an origin");
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error, "a URL that cannot be built must be stated").toBeDefined();
    expect(got.error).toContain("unknown, not empty");
  });

  test("a non-200 answer is a stated reason, never an empty arrangement", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({ groups: [], unreadable: [] }), { status: 503 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error, "a non-200 must state its status").toContain("503");
    expect(got.error).toContain("unknown, not empty");
  });

  test("a body that is not JSON is a stated reason", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response("{broken", { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error, "an unparseable body must be stated").toBeDefined();
    expect(got.error).toContain("readable");
    expect(got.error).toContain("unknown, not empty");
  });

  test("a group with a missing level is refused, not silently substituted", async () => {
    // THE SHAPE IS CHECKED, NOT ASSERTED. A group that passes the envelope check but lacks
    // `level` would be handed back typed as ArrangedGroup[], silently vouching for data the
    // function never checked. The fix deepens the guard so this is refused.
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{ title: "x", note: "", root: "/r", members: [] }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error, "a group without a level must be refused, not returned").toBeDefined();
    expect(got.error).toContain("unknown, not empty");
  });

  test("a member that is not a valid member is refused, not silently substituted", async () => {
    // A member that is 42 would pass the old shallow guard (it is *some* array element) but
    // violates the contract. This proves the deepened isMember guard is enforced.
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{
          title: "x", level: 1, note: "", root: "/r",
          members: [42],
        }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error, "a malformed member must be refused").toBeDefined();
    expect(got.error).toContain("unknown, not empty");
  });

  test("a member with an invalid outcome is refused", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{
          title: "x", level: 1, note: "", root: "/r",
          members: [{ name: "m", outcome: "invalid" }],
        }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error).toBeDefined();
  });

  test("a member with optional record present but wrong type is refused", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{
          title: "x", level: 1, note: "", root: "/r",
          members: [{ name: "m", outcome: "resolved", record: 123 }],
        }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error).toBeDefined();
  });

  test("a member with optional candidates that is not a string array is refused", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{
          title: "x", level: 1, note: "", root: "/r",
          members: [{ name: "m", outcome: "resolved", candidates: ["a", 123] }],
        }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error).toBeDefined();
  });

  test("a group with an invalid level is refused", async () => {
    const got = await fetchArrangement("http://x/", async () =>
      new Response(JSON.stringify({
        groups: [{ title: "x", note: "", root: "/r", level: 4, members: [] }],
        unreadable: [],
      }), { status: 200 }));
    expect(got.groups).toEqual([]);
    expect(got.unreadable).toEqual([]);
    expect(got.error).toBeDefined();
  });
});

describe("currentDocumentName", () => {
  test("the editor's own pathname names the document it is showing", () => {
    expect(currentDocumentName("/margin/")).toBe("margin");
    expect(currentDocumentName("/margin")).toBe("margin");
  });

  test("a multi-segment name survives, because names really do carry slashes", () => {
    // `shelve()` lengthens a name to `notes/margin` when two documents answer to `margin`. A
    // reader that took only the first segment would mark the WRONG row as current on exactly the
    // shelves where telling them apart matters.
    expect(currentDocumentName("/notes/margin/")).toBe("notes/margin");
  });

  test("a percent-encoded pathname decodes to the name the shelf published", () => {
    // `location.pathname` is encoded; shelf names are not. Comparing them undecoded silently
    // fails to mark the current row for every document with a space in its name.
    expect(currentDocumentName("/my%20notes/")).toBe("my notes");
  });

  test("the shelf root is not a document", () => {
    expect(currentDocumentName("/")).toBeNull();
    expect(currentDocumentName("")).toBeNull();
  });

  test("a pathname that cannot be decoded is null, not a guess", () => {
    expect(currentDocumentName("/%zz/")).toBeNull();
  });
});

describe("matchingDocuments", () => {
  const docs = [
    { name: "roadmap", path: "/Users/j/projects/roadmap.zettel", root: "/Users/j/projects" },
    { name: "notes/roadmap", path: "/Users/j/notes/archive/roadmap.zettel", root: "/Users/j/notes" },
    { name: "margin", path: "/Users/j/notes/margin.zettel", root: "/Users/j/notes" },
    { name: "weekly-review", path: "/Users/j/journal/weekly-review.zettel", root: "/Users/j/journal" },
  ] as const;

  test("an empty query preserves the shelf's own order", () => {
    expect(matchingDocuments(docs, "").map((doc) => doc.name))
      .toEqual(["roadmap", "notes/roadmap", "margin", "weekly-review"]);
    expect(matchingDocuments(docs, "   ").map((doc) => doc.name))
      .toEqual(["roadmap", "notes/roadmap", "margin", "weekly-review"]);
  });

  test("exact and prefix name matches outrank nested, substring, and path matches", () => {
    expect(matchingDocuments(docs, "roadmap").map((doc) => doc.name))
      .toEqual(["roadmap", "notes/roadmap"]);
    expect(matchingDocuments(docs, "road").map((doc) => doc.name))
      .toEqual(["roadmap", "notes/roadmap"]);
    expect(matchingDocuments(docs, "journal").map((doc) => doc.name))
      .toEqual(["weekly-review"]);
  });

  test("matching is case-insensitive and tolerates a sparse nested-name query", () => {
    expect(matchingDocuments(docs, "WEEK").map((doc) => doc.name))
      .toEqual(["weekly-review"]);
    expect(matchingDocuments(docs, "weekly review").map((doc) => doc.name))
      .toEqual(["weekly-review"]);
    expect(matchingDocuments(docs, "nrm").map((doc) => doc.name))
      .toEqual(["notes/roadmap"]);
  });

  test("documents that do not match any shelf identity are absent", () => {
    expect(matchingDocuments(docs, "there-is-no-such-document")).toEqual([]);
  });
});
