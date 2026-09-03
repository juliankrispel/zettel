import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { expect, test } from "vitest";

const dir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const tokens = readFileSync(resolve(dir, "tokens.css"), "utf8");
const shell = readFileSync(resolve(dir, "shell.css"), "utf8");
const documentPath = resolve(dir, "document.css");
const documentCss = existsSync(documentPath) ? readFileSync(documentPath, "utf8") : "";
const ruledCss = `${shell}\n${documentCss}`;

const rule = (selector: string, css = ruledCss): string =>
  new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "s").exec(css)?.[1] ?? "";
const valuesOf = (property: string, css = ruledCss): string[] =>
  [...css.matchAll(new RegExp(`${property}:\\s*([^;]+);`, "g"))].map((match) => match[1]!.trim());

test("tokens.css is the shell's closed palette, radius scale and type system", () => {
  for (const declaration of [
    "--paper: #EFEBE0", "--ink: #1A1712", "--action: #2E6152",
    "--identity-human: #7A4A1F", "--obligation: #9E4A0F",
    "--warning: #8A5424", "--danger: #8A3324", "--danger-ink: #F6EFE4",
  ]) expect(tokens).toContain(declaration);
  expect(tokens).toMatch(/:root\[data-color-scheme="dark"\][^{]*\{[^}]*--paper:\s*#181613;[^}]*--ink:\s*#EEE8DC;[^}]*--danger:\s*#E18170;/s);

  const radii = [...tokens.matchAll(/--radius-[\w-]+:\s*([^;]+);/g)].map((match) => match[1]!.trim());
  expect(new Set(radii)).toEqual(new Set(["0", "3px", "5px", "999px"]));

  for (const font of [
    "literata-italic-400-700-latin-ext.woff2", "literata-italic-400-700-latin.woff2",
    "literata-normal-400-700-latin-ext.woff2", "literata-normal-400-700-latin.woff2",
    "inter-normal-400-700-latin-ext.woff2", "inter-normal-400-700-latin.woff2",
    "plex-mono-normal-400-latin-ext.woff2", "plex-mono-normal-400-latin.woff2",
    "plex-mono-normal-600-latin-ext.woff2", "plex-mono-normal-600-latin.woff2",
  ]) expect(tokens).toContain(`url("/.app/fonts/${font}")`);
  expect(tokens).toContain("--font-document: Literata");
  expect(tokens).toContain("--font-talk: Inter");
  expect(tokens).toContain('--font-address: "IBM Plex Mono"');
});

test("the shell styles can consume ruled roles but cannot mint a hue, radius or face", () => {
  expect(documentCss, "document.css must be a separate shipped stylesheet").not.toBe("");
  expect(ruledCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect(valuesOf("border-radius").every((value) => value.startsWith("var("))).toBe(true);
  expect(valuesOf("font-family").every((value) => value.startsWith("var("))).toBe(true);
  expect(rule('.seat-marker[data-seat-kind="human"]')).toContain("var(--identity-human)");
  expect(rule('.seat-marker[data-seat-kind="agent"]')).toContain("var(--action)");
  expect(rule(".obligation")).toContain("var(--obligation)");
  expect(rule(".refusal")).toMatch(/background:\s*var\(--danger\).*color:\s*var\(--danger-ink\)/s);
});

test("document.css owns the Paper measure and editor interaction states", () => {
  expect(rule("#document-region", documentCss)).toMatch(/width:\s*min\([^;]*660px\).*margin:\s*0 auto/s);
  expect(rule("#editor:focus", documentCss)).toContain("outline: none");
  expect(documentCss).toMatch(/#editor\s+(?:a|button|summary|input)[^}]*:focus-visible[^}]*\{[^}]*outline:\s*2px solid var\(--action\)/s);
  expect(rule("#editor ::selection", documentCss)).toContain("var(--action)");
  expect(rule("#editor .fig-media img", documentCss)).toMatch(/max-width:\s*100%.*height:\s*auto/s);
  expect(rule(".record-link:focus-visible", documentCss)).toContain("var(--action)");
  expect(documentCss).toMatch(/#editor \.z-option-tap,\s*#editor \.z-question-other,\s*#editor \.z-question-other-slot\s*\{[^}]*display:\s*none/s);
  expect(documentCss).not.toMatch(/var\(--(?:identity-human|obligation|danger(?:-deep|-ink)?)\)/);
});

test("every loud host has its ruled shell treatment", () => {
  expect(rule(".birth-receipt")).toMatch(/border:\s*1px solid var\(--action\).*background:\s*var\(--paper-raised\).*color:\s*var\(--ink\)/s);
  expect(shell).toMatch(/\.record-link-offer,\s*\.named-absences\s*\{[^}]*border:\s*1px solid var\(--action\);[^}]*background:\s*var\(--paper\);[^}]*color:\s*var\(--ink\);/s);
  expect(shell).toMatch(/#birth-receipt button,\s*#theme-toggle\s*\{[^}]*border-color:\s*var\(--action\);/s);
});
