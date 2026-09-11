// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { chromium } from "@playwright/test";
import { afterEach, expect, test } from "vitest";
import { mountDesktopTitlebar } from "./desktop-host.ts";

const read = (path: string): string => readFileSync(path, "utf8");
const init = new Function("document", "location", "MutationObserver",
  read("apps/desktop/src/desktop-init.js"));
const loopback = new URL("http://127.0.0.1:9388/record/zoom/");
const css = read("tools/newsprint/web/.shell/zoom.css");
const desktopBlock = /\/\* ---- DESKTOP TITLE BAR[\s\S]*?\/\* ---- END DESKTOP TITLE BAR ---- \*\//;
const scene = '<aside id="zoom-sidebar"><div class="zoom-sidebar-body">Records</div></aside>'
  + '<div id="zoom-frame"><header id="zoom-topbar"><nav class="zoom-crumb">'
  + '<button id="zoom-nav-toggle" class="zoom-nav-toggle">☰</button>'
  + '<button class="zoom-crumb-record">Record</button></nav><button>Owed</button></header></div>';

afterEach(() => {
  delete document.documentElement.dataset["host"];
  document.body.innerHTML = "";
});

test("the app marks each loopback document, including before HTML exists", async () => {
  init(document, new URL("https://example.com/"), MutationObserver);
  expect(document.documentElement.dataset["host"]).toBeUndefined();
  init(document, loopback, MutationObserver);
  expect(document.documentElement.dataset["host"]).toBe("desktop");
  delete document.documentElement.dataset["host"];
  const root = document.documentElement;
  root.remove();
  try { init(document, loopback, MutationObserver); }
  finally { document.append(root); }
  await Promise.resolve();
  expect(root.dataset["host"]).toBe("desktop");
});

test("the page hook leaves browser DOM intact and marks only desktop bands for dragging", () => {
  document.body.innerHTML = scene;
  const topbar = document.getElementById("zoom-topbar")!;
  const sidebar = document.getElementById("zoom-sidebar")!;
  const before = document.body.innerHTML;
  mountDesktopTitlebar(topbar, sidebar);
  expect(document.body.innerHTML).toBe(before);
  init(document, loopback, MutationObserver);
  mountDesktopTitlebar(topbar, sidebar);
  expect(topbar.getAttribute("data-tauri-drag-region")).toBe("deep");
  expect(sidebar.firstElementChild?.className).toBe("zoom-sidebar-titlebar");
  expect(sidebar.firstElementChild?.getAttribute("data-tauri-drag-region")).toBe("deep");
  expect(document.querySelector("button[data-tauri-drag-region]")).toBeNull();
});

test("every desktop CSS selector requires the app's document mark", () => {
  const block = desktopBlock.exec(css)?.[0];
  expect(block).toBeTruthy();
  const rules = block!.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{[^}]*\}/g);
  for (const rule of rules) {
    for (const selector of rule[1]!.split(",")) {
      expect(selector.trim().startsWith('html[data-host="desktop"] ')).toBe(true);
    }
  }
});

test("desktop CSS leaves every browser computed style unchanged, open and closed", async () => {
  const block = desktopBlock.exec(css)![0];
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    for (const nav of ["open", "closed"]) {
      await page.setContent(`<style>${css.replace(desktopBlock, "")}</style><body data-nav="${nav}">${scene}</body>`);
      const styles = () => page.evaluate(() => [...document.body.querySelectorAll("*")].map((el) => {
        const style = getComputedStyle(el);
        return [...style].map((name) => [name, style.getPropertyValue(name)]);
      }));
      const before = await styles();
      await page.addStyleTag({ content: block! });
      expect(await styles()).toEqual(before);
      await page.evaluate(() => {
        document.documentElement.dataset["host"] = "desktop";
        const band = document.createElement("div");
        band.className = "zoom-sidebar-titlebar";
        document.getElementById("zoom-sidebar")!.prepend(band);
      });
      expect(await page.locator("#zoom-topbar").evaluate((el) => getComputedStyle(el).paddingLeft))
        .toBe(nav === "open" ? "24px" : "78px");
      expect(await page.locator(".zoom-sidebar-titlebar").evaluate((el) => el.getBoundingClientRect().height))
        .toBe(53);
    }
  } finally { await browser.close(); }
});
