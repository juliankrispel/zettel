import { test, expect } from "vitest";
import { createEphemeralPost } from "./ephemeral-post.ts";

const settle = () => new Promise((r) => { setTimeout(r, 0); });

test("a refused presence post is warned about, naming the status and the path", async () => {
  const warnings: string[] = [];
  const post = createEphemeralPost({
    butler: () => "http://butler.test",
    fetch: async () => new Response("{}", { status: 400 }),
    warn: (m) => warnings.push(m),
  });
  post("/selection", { seat: "cc/a" });
  await settle();
  expect(warnings).toHaveLength(1);
  expect(warnings[0]).toContain("400");
  expect(warnings[0]).toContain("/selection");
});

test("a successful presence post says nothing", async () => {
  const warnings: string[] = [];
  const post = createEphemeralPost({
    butler: () => "http://butler.test",
    fetch: async () => new Response("{\"ok\":true}", { status: 200 }),
    warn: (m) => warnings.push(m),
  });
  post("/selection", { seat: "cc/a" });
  await settle();
  expect(warnings).toEqual([]);
});

// The quiet branch is deliberate rather than forgotten, so it is pinned as a deliberate branch:
// a butler restart drops frames by the dozen and a warning per frame would train the reader to
// stop reading the channel. A REFUSAL is different in kind -- the butler was there and said no.
test("a transport failure stays quiet -- it is self-correcting, unlike a refusal", async () => {
  const warnings: string[] = [];
  const post = createEphemeralPost({
    butler: () => "http://butler.test",
    fetch: async () => { throw new TypeError("Failed to fetch"); },
    warn: (m) => warnings.push(m),
  });
  post("/selection", { seat: "cc/a" });
  await settle();
  expect(warnings).toEqual([]);
});

test("a rejected post never throws into the caller's gesture", async () => {
  const post = createEphemeralPost({
    butler: () => "http://butler.test",
    fetch: async () => { throw new TypeError("Failed to fetch"); },
    warn: () => {},
  });
  expect(() => post("/selection/clear", { seat: "cc/a" })).not.toThrow();
  await settle();
});
