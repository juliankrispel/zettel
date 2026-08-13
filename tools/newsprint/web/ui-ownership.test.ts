import { readFileSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const webDir = resolve(process.cwd(), "tools/newsprint/web");

test("Preact view modules do not construct or mutate DOM imperatively", () => {
  const viewFiles = readdirSync(webDir)
    .filter((file) => file.endsWith("-view.tsx"))
    .sort();

  expect(viewFiles.length, "the ownership convention must cover real UI modules").toBeGreaterThan(8);
  for (const file of viewFiles) {
    const source = readFileSync(resolve(webDir, file), "utf8");
    expect(source, `${file} constructs DOM directly`).not.toMatch(/\bcreateElement(?:NS)?\s*\(/);
    expect(source, `${file} replaces a Preact-owned subtree directly`).not.toMatch(/\.replaceChildren\s*\(/);
    expect(source, `${file} writes HTML directly`).not.toMatch(/\.innerHTML\s*=/);
    expect(source, `${file} writes text directly`).not.toMatch(/\.textContent\s*=/);
  }
});

test("opaque editor hosts remain named at the Preact boundary", () => {
  const composer = readFileSync(resolve(webDir, "composer-view.tsx"), "utf8");
  const pane = readFileSync(resolve(webDir, "pane-view.tsx"), "utf8");
  expect(composer).toMatch(/className="composer-input"/);
  expect(composer).not.toMatch(/className="composer-input"[^>]*>\s*[^<\s]/s);
  expect(pane).toMatch(/TURN_EDIT_HOST_CLASS/);
});
