import { test, expect } from "vitest";
import { REGISTRY, NPM_USER, PUBLISHABLE, checkPublish } from "./publish-identity.mjs";

// A manifest that satisfies every condition; each test spoils exactly one field, so a
// failure names the condition that broke rather than "something is wrong".
const GOOD = {
  name: "zettel",
  version: "0.1.0",
  publishConfig: { registry: REGISTRY, access: "public" },
};

test("the real publishable manifest passes as the right user", () => {
  expect(checkPublish(GOOD, NPM_USER)).toEqual({ ok: true });
});

test("refuses a package that is not on the publishable list", () => {
  const verdict = checkPublish({ ...GOOD, name: "@zettel/model" }, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/not a publishable package/);
});

test("refuses the 0.0.0 workspace placeholder version", () => {
  const verdict = checkPublish({ ...GOOD, version: "0.0.0" }, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/0\.0\.0/);
});

test("refuses a manifest with no publishConfig at all", () => {
  const { publishConfig, ...noConfig } = GOOD;
  const verdict = checkPublish(noConfig, NPM_USER);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/publishConfig\.registry is absent/);
});

test("refuses a manifest pinned at some other registry", () => {
  const verdict = checkPublish(
    { ...GOOD, publishConfig: { registry: "https://example-corp-000000000000.d.codeartifact.us-east-1.amazonaws.com/npm/npm/" } },
    NPM_USER,
  );
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/codeartifact/i);
});

test("refuses the wrong npm account", () => {
  const verdict = checkPublish(GOOD, "some-other-handle");
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/expected "juliankrispel"/);
});

test("refuses when npm whoami failed entirely", () => {
  const verdict = checkPublish(GOOD, null);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons.join(" ")).toMatch(/not logged in/);
});

test("reports every broken condition at once, not just the first", () => {
  const verdict = checkPublish({ name: "@zettel/model", version: "0.0.0" }, null);
  expect(verdict.ok).toBe(false);
  expect(verdict.reasons).toHaveLength(4);
});

test("PUBLISHABLE holds exactly the one package this repo releases today", () => {
  expect([...PUBLISHABLE]).toEqual(["zettel"]);
});
