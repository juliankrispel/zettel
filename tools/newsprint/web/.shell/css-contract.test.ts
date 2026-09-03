import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium } from "@playwright/test";
import { expect, test } from "vitest";

const dir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const tokens = readFileSync(resolve(dir, "tokens.css"), "utf8");
const shell = readFileSync(resolve(dir, "shell.css"), "utf8");
const documentPath = resolve(dir, "document.css");
const documentCss = existsSync(documentPath) ? readFileSync(documentPath, "utf8") : "";
const ruledCss = `${shell}\n${documentCss}`;
const html = readFileSync(resolve(dir, "index.html"), "utf8");

const CONTRACT = {
  "--ink": "#1A1712",
  "--ink-strong": "#0E0C09",
  "--ink-soft": "#4A4137",
  "--ink-muted": "#8D867A",
  "--paper": "#EFEBE0",
  "--paper-chrome": "#F4F0E6",
  "--paper-soft": "#F7F3E9",
  "--paper-raised": "#FFFDF8",
  "--hairline": "rgb(26 23 18 / 16%)",
  "--action": "#2E6152",
  "--action-ink": "#F2EFE7",
  "--identity": "#7A4A1F",
  "--obligation": "#9E4A0F",
  "--warning": "#8A5424",
  "--danger": "#8A3324",
  "--danger-deep": "#7A1F14",
  "--highlight": "rgb(241 188 38 / 30%)",
  "--font-document": "Literata, 'Iowan Old Style', Charter, Georgia, serif",
  "--font-talk": "Inter, system-ui, sans-serif",
  "--font-address": "'IBM Plex Mono', 'SF Mono', Menlo, monospace",
  "--size-kicker": "10.5px",
  "--size-meta": "11px",
  "--size-ui": "12.5px",
  "--size-masthead": "14.5px",
  "--size-body": "17px",
  "--size-h2": "24px",
  "--size-title": "38px",
  "--leading-body": "162%",
  "--leading-ui": "150%",
  "--masthead-h": "52px",
  "--measure-doc": "660px",
  "--measure-margin": "400px",
  "--gap-columns": "40px",
  "--pad-card": "14px",
  "--radius-paper": "0px",
  "--radius-sheet": "3px",
  "--radius-control": "5px",
  "--radius-pill": "999px",
} as const;

const rule = (selector: string, css = ruledCss): string =>
  new RegExp(`${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*\\{([^}]*)\\}`, "s").exec(css)?.[1] ?? "";
const valuesOf = (property: string, css = ruledCss): string[] =>
  [...css.matchAll(new RegExp(`${property}:\\s*([^;]+);`, "g"))].map((match) => match[1]!.trim());

test("tokens.css is the exact Paper contract", () => {
  const light = /:root\s*\{([^}]*)\}/s.exec(tokens)?.[1] ?? "";
  const declarations = Object.fromEntries(
    [...light.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1]!, match[2]!.trim()]),
  );
  expect(declarations).toEqual(CONTRACT);
  expect(tokens).toMatch(/:root\[data-color-scheme="dark"\][^{]*\{[^}]*--paper:\s*#181613;[^}]*--ink:\s*#EEE8DC;[^}]*--danger:\s*#E18170;/s);

  for (const font of [
    "literata-italic-400-700-latin-ext.woff2", "literata-italic-400-700-latin.woff2",
    "literata-normal-400-700-latin-ext.woff2", "literata-normal-400-700-latin.woff2",
    "inter-normal-400-700-latin-ext.woff2", "inter-normal-400-700-latin.woff2",
    "plex-mono-normal-400-latin-ext.woff2", "plex-mono-normal-400-latin.woff2",
    "plex-mono-normal-600-latin-ext.woff2", "plex-mono-normal-600-latin.woff2",
  ]) expect(tokens).toContain(`url("/.app/fonts/${font}")`);
});

test("rendered shell hosts resolve the Paper contract", async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.setContent(html
      .replace(/<link rel="stylesheet" href="\.\/tokens\.css">/, `<style>${tokens}</style>`)
      .replace(/<link rel="stylesheet" href="\.\/shell\.css">/, `<style>${shell}</style>`)
      .replace(/<link rel="stylesheet" href="\.\/document\.css">/, `<style>${documentCss}</style>`)
      .replace(/<script type="module"[^>]*><\/script>/, ""));
    const resolved = await page.evaluate((names) => {
      const root = getComputedStyle(document.documentElement);
      const masthead = getComputedStyle(document.getElementById("masthead")!);
      const title = getComputedStyle(document.getElementById("record-name")!);
      const documentRegionElement = document.getElementById("document-region")!;
      const editorElement = document.getElementById("editor")!;
      const documentRegion = getComputedStyle(documentRegionElement);
      const editor = getComputedStyle(editorElement);
      const connectionElement = document.getElementById("connection")!;
      const connectionSummary = connectionElement.querySelector("summary")!;
      const seat = getComputedStyle(document.getElementById("seat")!);
      const resolveColor = (name: string): string => {
        const probe = document.createElement("span");
        probe.style.color = `var(${name})`;
        document.body.append(probe);
        const value = getComputedStyle(probe).color;
        probe.remove();
        return value;
      };
      connectionElement.dataset["state"] = "connecting";
      const connecting = getComputedStyle(connectionSummary).color;
      connectionElement.dataset["state"] = "degraded";
      const degraded = getComputedStyle(connectionSummary).color;
      connectionElement.dataset["state"] = "connected";
      return {
        tokens: Object.fromEntries(names.map((name) => [name, root.getPropertyValue(name).trim()])),
        masthead: {
          background: masthead.backgroundColor,
          border: masthead.borderBottomColor,
          height: masthead.height,
        },
        title: {
          family: title.fontFamily,
          size: title.fontSize,
          weight: title.fontWeight,
          underline: title.textDecorationLine,
        },
        connection: {
          connecting,
          warning: resolveColor("--warning"),
          degraded,
          danger: resolveColor("--danger"),
          healthyDisplay: getComputedStyle(connectionElement).display,
        },
        seat: {
          width: seat.width,
          height: seat.height,
          ring: seat.borderTopColor,
          identity: resolveColor("--identity"),
        },
        document: {
          width: documentRegion.width,
          left: documentRegionElement.getBoundingClientRect().left,
          editorWidth: editor.width,
          editorLeft: editorElement.getBoundingClientRect().left,
        },
      };
    }, Object.keys(CONTRACT));
    expect(resolved.tokens).toEqual(CONTRACT);
    expect(resolved.masthead).toEqual({
      background: "rgb(244, 240, 230)",
      border: "rgba(26, 23, 18, 0.16)",
      height: "52px",
    });
    expect(resolved.title).toEqual({
      family: 'Literata, "Iowan Old Style", Charter, Georgia, serif',
      size: "14.5px",
      weight: "600",
      underline: "none",
    });
    expect(resolved.connection).toEqual({
      connecting: resolved.connection.warning,
      warning: "rgb(138, 84, 36)",
      degraded: resolved.connection.danger,
      danger: "rgb(138, 51, 36)",
      healthyDisplay: "none",
    });
    expect(resolved.seat).toEqual({
      width: "26px",
      height: "26px",
      ring: resolved.seat.identity,
      identity: "rgb(122, 74, 31)",
    });
    expect(resolved.document).toEqual({
      width: "1100px",
      left: 170,
      editorWidth: "660px",
      editorLeft: 170,
    });
  } finally {
    await browser.close();
  }
});

test("the shell styles can consume ruled roles but cannot mint a hue, radius or face", () => {
  expect(documentCss, "document.css must be a separate shipped stylesheet").not.toBe("");
  expect(ruledCss).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect(valuesOf("border-radius").every((value) => value.startsWith("var("))).toBe(true);
  expect(valuesOf("font-family").every((value) => value.startsWith("var("))).toBe(true);
  expect(rule("[data-seat]")).toContain("var(--identity)");
  expect(rule(".obligation")).toContain("var(--obligation)");
  expect(rule(".refusal")).toMatch(/background:\s*var\(--danger-deep\).*color:\s*var\(--action-ink\)/s);
});

test("document.css owns the Paper measure and editor interaction states", () => {
  expect(rule("#document-region", documentCss)).toMatch(/width:\s*min\([^;]*var\(--measure-doc\)[^;]*var\(--gap-columns\)[^;]*var\(--measure-margin\)\).*margin:\s*0 auto/s);
  expect(rule("#editor", documentCss)).toMatch(/width:\s*min\(100%,\s*var\(--measure-doc\)\)/);
  expect(rule("#editor:focus", documentCss)).toContain("outline: none");
  expect(documentCss).toMatch(/#editor\s+(?:a|button|summary|input)[^}]*:focus-visible[^}]*\{[^}]*outline:\s*2px solid var\(--action\)/s);
  expect(rule("#editor ::selection", documentCss)).toContain("var(--action)");
  expect(rule("#editor .fig-media img", documentCss)).toMatch(/max-width:\s*100%.*height:\s*auto/s);
  expect(rule(".record-link:focus-visible", documentCss)).toContain("var(--action)");
  expect(documentCss).toMatch(/#editor \.z-option-tap,\s*#editor \.z-question-other,\s*#editor \.z-question-other-slot\s*\{[^}]*display:\s*none/s);
  expect(documentCss).not.toMatch(/var\(--(?:identity|obligation|danger(?:-deep)?)\)/);
});

test("every loud host has its ruled shell treatment", () => {
  expect(rule(".birth-receipt")).toMatch(/border:\s*1px solid var\(--action\).*background:\s*var\(--paper-raised\).*color:\s*var\(--ink\)/s);
  expect(shell).toMatch(/\.record-link-offer,\s*\.named-absences\s*\{[^}]*border:\s*1px solid var\(--action\);[^}]*background:\s*var\(--paper\);[^}]*color:\s*var\(--ink\);/s);
  expect(shell).toMatch(/#birth-receipt button,\s*#theme-toggle\s*\{[^}]*border-color:\s*var\(--action\);/s);
});
