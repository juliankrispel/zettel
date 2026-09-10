// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, test } from "vitest";

const dir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const html = readFileSync(resolve(dir, "index.html"), "utf8");
const css = readFileSync(resolve(dir, "shell.css"), "utf8");
const boot = readFileSync(resolve(dir, "boot.ts"), "utf8");
const changes = readFileSync(resolve(dir, "changes.ts"), "utf8");
const suggestions = readFileSync(resolve(dir, "suggestions.ts"), "utf8");
const main = readFileSync(resolve(dir, "main.ts"), "utf8");
const ALLOWED_ROWS = new Set([1, 2, 3, 6, 10, 12, 13, 14, 15, 21, 22, 28, 32]);

beforeEach(() => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
});

test("the static shell is fenced to the ruled rows", () => {
  const rows = [...document.querySelectorAll<HTMLElement>("[data-audit-row]")]
    .map((element) => Number(element.dataset["auditRow"]));
  expect(new Set(rows)).toEqual(ALLOWED_ROWS);
  expect(rows.every((row) => ALLOWED_ROWS.has(row))).toBe(true);
  expect(document.querySelector('[data-audit-row="5"], [data-audit-row="11"], #invite-agent, #new-document')).toBeNull();
  expect(document.body.textContent).not.toMatch(/invite agent|new document/i);

  for (const id of ["presence-host", "changes-host", "comments-host", "obligations-host"]) {
    const host = document.getElementById(id)!;
    expect(host.hidden, id).toBe(true);
    expect(host.childElementCount, id).toBe(0);
  }
  expect(document.querySelector("[contenteditable]")).toBeNull();
  expect(html).not.toMatch(/\bsealed\b/i); // The regime is learned from the record, never static chrome.
  expect(html).toContain('<link rel="stylesheet" href="./document.css">');
  expect(html).toContain('<link rel="stylesheet" href="./toolbar.css">');
  expect(html).toContain('<link rel="stylesheet" href="./minimap.css">');
  expect(html).toContain('<link rel="stylesheet" href="./margin.css">');
  expect(html).not.toContain('<link rel="stylesheet" href="./changes.css">');
  expect(changes).toMatch(/link\.href\s*=\s*"\.\/changes\.css"/);
  expect(html).not.toContain('<link rel="stylesheet" href="./suggestions.css">');
  expect(suggestions).toMatch(/link\.href\s*=\s*"\.\/suggestions\.css"/);
  expect(main).toMatch(/changes = mountChanges\(\{ client \}, mounted\)/);
  expect(main).toMatch(/withShellMargin\(createEditorMount\)/);
  expect(html).not.toMatch(/newsprint\.css/);
  expect(document.querySelector(".floating-toolbar, .floating-toolbar-shell")).toBeNull();
});

test("landmarks, loud hosts and essential doors work before the bundle", () => {
  expect(document.querySelector("header a[data-audit-row='1'][href='/']")).not.toBeNull();
  expect(document.querySelector("main[data-audit-row='21']#document-region")).not.toBeNull();
  expect(document.querySelector("#minimap[data-audit-row='22'][role='scrollbar'][hidden]")).not.toBeNull();
  expect(document.querySelector("#minimap[aria-controls='document-region'][aria-orientation='vertical'][aria-valuenow='0']")).not.toBeNull();
  expect(document.querySelector("main > #margin[data-audit-row='32'][aria-label='Conversations'][tabindex='0']")).not.toBeNull();
  expect(document.querySelector("#refusal[role='alert'][data-audit-row='15']")).not.toBeNull();
  expect(document.querySelector("#birth-receipt[role='status'][data-audit-row='15']")).not.toBeNull();
  expect(document.querySelector("#record-link-offer[role='status'][data-audit-row='15']")).not.toBeNull();
  expect(document.querySelector("#named-absences[data-audit-row='28']")).not.toBeNull();
  expect(document.querySelector("#loud-chrome[tabindex='-1']")).not.toBeNull();
  expect(document.querySelector("#boot-status[role='status']")?.textContent).toMatch(/opening/i);

  for (const control of document.querySelectorAll<HTMLElement>("button, a, summary")) {
    expect(
      control.getAttribute("aria-label") ?? control.textContent?.trim(),
      control.outerHTML,
    ).toBeTruthy();
  }
  expect(css).toMatch(/a:focus-visible[^{]*,[^{]*button:focus-visible[^{]*,[^{]*summary:focus-visible\s*\{[^}]*var\(--action\)/s);
  expect(css).toMatch(/#region-skip\s*\{[^}]*position:\s*fixed;/s);
  expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)/);
  expect(document.querySelector('#settings[data-audit-row="12"] > #theme-control-host')).not.toBeNull();
  expect(document.getElementById("documents")?.nextElementSibling?.id).toBe("go-back");
  expect(document.getElementById("go-back")?.hasAttribute("hidden")).toBe(true);
  const documentsIcon = document.querySelector("#documents > svg")!;
  expect([documentsIcon.getAttribute("width"), documentsIcon.getAttribute("height"), documentsIcon.getAttribute("viewBox")])
    .toEqual(["18", "18", "0 0 20 20"]);
  expect(documentsIcon.querySelector("path")?.getAttribute("d")).toBe("M3 5h14M3 10h14M3 15h9");
  expect(documentsIcon.querySelector("path")?.getAttribute("stroke")).toBe("var(--ink-soft)");
  expect(document.querySelectorAll("#settings:not([open]) > summary svg circle")).toHaveLength(3);
  const settingsIcon = document.querySelector("#settings > summary > svg")!;
  expect([settingsIcon.getAttribute("width"), settingsIcon.getAttribute("height"), settingsIcon.getAttribute("viewBox")])
    .toEqual(["17", "17", "0 0 20 20"]);
  expect([...settingsIcon.querySelectorAll("circle")].map((circle) => [
    circle.getAttribute("cx"), circle.getAttribute("cy"), circle.getAttribute("r"),
    circle.getAttribute("fill"), circle.getAttribute("stroke"), circle.getAttribute("stroke-width"),
  ])).toEqual([
    ["4.5", "10", "1.1", "none", "var(--ink-muted)", "1.6"],
    ["10", "10", "1.1", "none", "var(--ink-muted)", "1.6"],
    ["15.5", "10", "1.1", "none", "var(--ink-muted)", "1.6"],
  ]);
  expect(document.querySelector("#settings > summary")?.textContent).not.toMatch(/[☀☼]/);
  expect([...document.querySelector(".masthead-controls")!.children].map((element) => element.id))
    .toEqual(["seat", "comments-host", "settings"]);
  expect(document.querySelector("#seat .seat-marker")).toBeNull();
  expect(document.querySelector("#connection > summary")?.textContent).toMatch(/connecting/i);
  expect(document.querySelector("#connection > summary")?.textContent).not.toContain("●");
  expect(document.querySelector("#connection > #connection-text")?.textContent).toMatch(/record/i);
  expect(css).not.toMatch(/#record-path-disclosure\s*>\s*summary\s*\{[^}]*border-bottom/s);
  expect(css).toMatch(/#record-path-disclosure\s*>\s*summary\s*\{[^}]*text-decoration:\s*none/s);
});

test("saved theme selection precedes every stylesheet", () => {
  const preflight = html.indexOf('localStorage.getItem("newsprint:theme")');
  expect(preflight).toBeGreaterThan(-1);
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./tokens.css">'));
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./shell.css">'));
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./document.css">'));
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./toolbar.css">'));
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./minimap.css">'));
  expect(preflight).toBeLessThan(html.indexOf('<link rel="stylesheet" href="./margin.css">'));
});
