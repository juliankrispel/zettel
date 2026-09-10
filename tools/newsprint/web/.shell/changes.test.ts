// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Client } from "@zettel/collaboration";
import { doc, marker, pid, serialize, serializePositionId, text } from "@zettel/model";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { ChangeAct, ChangesView } from "../changes.ts";
import { mountChanges, peerBursts } from "./changes.ts";
import { mountMinimap, type MinimapMount } from "./minimap.ts";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/index.html"), "utf8");
const source = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/changes.ts"), "utf8");
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/changes.css"), "utf8");
const base = serialize(doc(
  marker(pid("seed", 0), "heading"), text(pid("seed", 1), "Title"),
  marker(pid("seed", 7), "paragraph"), text(pid("seed", 8), "Alpha"),
  marker(pid("seed", 14), "heading-2"), text(pid("seed", 15), "Two"),
  marker(pid("seed", 19), "paragraph"), text(pid("seed", 20), "Beta"),
  marker(pid("seed", 25), "heading-2"), text(pid("seed", 26), "Three"),
  marker(pid("seed", 32), "paragraph"), text(pid("seed", 33), "Gamma"),
));

const act = (
  file: string,
  seat: string,
  kind: ChangeAct["kind"] = "revision",
  block = "seed:7",
  claimedTime: number | null = 1_000,
): ChangeAct => ({
  file,
  seat,
  agentShaped: seat.includes("/"),
  kind,
  ...(claimedTime === null ? {} : { claimedTime }),
  logIndex: null,
  blocks: [{ key: block, handle: serializePositionId(pid("seed", Number(block.split(":")[1]))), heading: "Title", text: "Alpha" }],
});

const view = (acts: readonly ChangeAct[]): ChangesView => ({
  acts,
  groups: [],
  lit: new Set(acts.flatMap((item) => item.blocks.map(({ key }) => key))),
  unseen: acts.length > 0,
  since: { acts: acts.length, hands: new Set(acts.map(({ seat }) => seat)).size },
});

const addRenderedDocument = (): void => {
  document.getElementById("editor")!.innerHTML = `
    <h1 data-z="seed:0" id="${serializePositionId(pid("seed", 0))}">Title</h1>
    <p data-z="seed:7" id="${serializePositionId(pid("seed", 7))}">Alpha</p>
    <h2 data-z="seed:14" id="${serializePositionId(pid("seed", 14))}">Two</h2>
    <p data-z="seed:19" id="${serializePositionId(pid("seed", 19))}">Beta</p>
    <h2 data-z="seed:25" id="${serializePositionId(pid("seed", 25))}">Three</h2>
    <p data-z="seed:32" id="${serializePositionId(pid("seed", 32))}">Gamma</p>`;
};

let restoreRect: (() => void) | undefined;

beforeEach(() => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
  addRenderedDocument();
  const getRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = () => ({
    x: 0, y: 0, top: 0, right: 100, bottom: 24, left: 0, width: 100, height: 24,
    toJSON: () => ({}),
  });
  restoreRect = () => { HTMLElement.prototype.getBoundingClientRect = getRect; };
  Object.defineProperty(window, "requestAnimationFrame", { configurable: true, value: vi.fn(() => 1) });
  Object.defineProperty(window, "cancelAnimationFrame", { configurable: true, value: vi.fn() });
  const toggle = (element: HTMLElement, newState: "open" | "closed"): void => {
    if (newState === "open") element.dataset["popoverOpen"] = "";
    else delete element.dataset["popoverOpen"];
    const event = new Event("toggle");
    Object.defineProperty(event, "newState", { value: newState });
    element.dispatchEvent(event);
  };
  Object.defineProperty(HTMLElement.prototype, "showPopover", {
    configurable: true, value(this: HTMLElement) { toggle(this, "open"); },
  });
  Object.defineProperty(HTMLElement.prototype, "hidePopover", {
    configurable: true, value(this: HTMLElement) { toggle(this, "closed"); },
  });
});

afterEach(() => {
  restoreRect?.();
  vi.restoreAllMocks();
});

test("peer bursts split before the reader is removed and keep mixed activity together", () => {
  const acts = [
    act("a3", "cc/peer", "reply"),
    act("a2", "cc/peer", "revision"),
    act("mine", "reader"),
    act("a1", "cc/peer"),
    act("b1", "archivist/claude"),
    act("a0", "cc/peer"),
  ];
  expect(peerBursts(acts, "reader", new Set()).map((burst) => [burst.seat, burst.acts.map(({ file }) => file)]))
    .toEqual([
      ["cc/peer", ["a3", "a2"]],
      ["cc/peer", ["a1"]],
      ["archivist/claude", ["b1"]],
      ["cc/peer", ["a0"]],
    ]);
  expect(peerBursts(acts, "reader", new Set(["a3"])).at(0)?.acts.map(({ file }) => file)).toEqual(["a2"]);
});

test("byline, peer-only card and arrival reading are derived without writes or a second ledger", () => {
  const client = new Client("reader", base);
  const acts = [act("peer-reply", "cc/peer", "reply", "seed:7", null), act("peer-revision", "cc/peer"), act("mine", "reader")];
  const readFiles = new Set<string>();
  const watchPassage = vi.fn();
  const minimap: MinimapMount = {
    readFiles,
    watchPassage,
    changes: () => view(acts),
    refresh: vi.fn(),
    destroy: vi.fn(),
  };
  const before = client.files().length;

  const mounted = mountChanges({ client }, minimap, { document, now: () => 3_601_000 });

  expect(document.getElementById("changes-host")?.textContent).toBe("");
  expect(document.querySelector("#changes-host .changes-indicator")?.getAttribute("aria-label"))
    .toBe("2 unseen changes from other hands");
  expect(document.querySelector("head link[data-shell-changes]")?.getAttribute("href")).toBe("./changes.css");
  expect(document.querySelector(".changes-authors")?.textContent).toContain("seed");
  expect(document.querySelector(".changes-revised")?.textContent).toContain("1 passage new since your last visit");
  expect(document.querySelectorAll(".changes-card .changes-row")).toHaveLength(1);
  expect(document.querySelector(".changes-row-summary")?.textContent).toContain("1 reply");
  expect(document.querySelector(".changes-row-summary")?.textContent).toContain("1 revision in Title");
  expect(document.querySelector(".changes-row .changes-time")?.textContent).toBe("time unclaimed");
  expect(document.querySelector(".changes-row .changes-time")?.getAttribute("title")).toBe("time unclaimed");
  expect(document.querySelector(".changes-card")?.getAttribute("popover")).toBe("auto");
  expect(document.querySelector(".changes-own-note")?.textContent).toContain("your own 1 act is not news");
  expect(document.querySelector<HTMLElement>(".changes-arrival")?.hidden).toBe(false);
  expect(document.getElementById("editor")?.hidden).toBe(true);
  expect(document.querySelector(".changes-arrival [inert]")).not.toBeNull();
  expect(document.querySelector(".changes-arrival-label")?.textContent).not.toContain("reader");
  expect(document.querySelector(".changes-arrival-label")?.textContent).toContain("cc/peer");
  expect(watchPassage).toHaveBeenCalledWith(expect.any(HTMLElement), ["peer-reply", "peer-revision"]);

  document.querySelector<HTMLDetailsElement>(".changes-ink-disclosure")!.open = true;
  document.querySelector(".changes-ink-disclosure")!.dispatchEvent(new Event("toggle"));
  document.querySelector<HTMLButtonElement>(".changes-arrival-toggle")!.click();
  expect(client.files()).toHaveLength(before);
  expect(readFiles.size).toBe(0);
  expect(document.getElementById("editor")?.hidden).toBe(false);
  expect(document.querySelector<HTMLElement>(".changes-arrival")?.hidden).toBe(true);
  readFiles.add("peer-reply");
  readFiles.add("peer-revision");
  mounted!.refresh();
  expect(document.querySelector(".changes-revised")?.textContent).toBe("Revised time unclaimed");
  mounted!.destroy();
});

test("Changes dismisses to its exact opener and reopens without disclosure state", () => {
  const client = new Client("reader", base);
  const minimap: MinimapMount = {
    readFiles: new Set(),
    watchPassage: vi.fn(),
    changes: () => view([act("peer", "cc/peer")]),
    refresh: vi.fn(),
    destroy: vi.fn(),
  };
  const mounted = mountChanges({ client }, minimap, { document });
  const card = document.querySelector<HTMLElement>(".changes-card")!;
  const menuButton = document.querySelector<HTMLButtonElement>(".changes-menu-open")!;

  menuButton.click();
  card.showPopover();
  const disclosure = card.querySelector<HTMLDetailsElement>(".changes-ink-disclosure")!;
  disclosure.open = true;
  disclosure.dispatchEvent(new Event("toggle"));
  disclosure.querySelector("summary")!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  expect(card.dataset["popoverOpen"]).toBeUndefined();
  expect(document.activeElement).toBe(menuButton);

  menuButton.click();
  card.showPopover();
  expect(card.querySelector<HTMLDetailsElement>(".changes-ink-disclosure")?.open).toBe(false);
  card.hidePopover();
  const indicator = document.querySelector<HTMLButtonElement>(".changes-indicator")!;
  indicator.click();
  card.showPopover();
  card.hidePopover();
  expect(document.activeElement).toBe(document.querySelector(".changes-indicator"));
  mounted!.destroy();
});

test("an away arrival on three headings retires through the minimap's document-scoped dwell", async () => {
  let frame = 0;
  Object.defineProperty(window, "requestAnimationFrame", {
    configurable: true,
    value: vi.fn((callback: FrameRequestCallback) => {
      const id = ++frame;
      setTimeout(() => callback(0), 0);
      return id;
    }),
  });
  const observations: { element: Element; callback: (visible: boolean) => void; active: boolean }[] = [];
  const client = new Client("reader", base);
  const minimap = await mountMinimap({ client }, {
    document,
    indexedDB: null,
    record: "/three",
    dwellMs: 10,
    observe: (element, callback) => {
      const observation = { element, callback, active: true };
      observations.push(observation);
      return () => { observation.active = false; };
    },
    now: () => 2_000,
  });
  const peer = new Client("cc/peer", base);
  const peerFile = peer.insertText(9, "x", "test/peer", 1_000);
  client.integrate([peerFile]);
  document.querySelector<HTMLElement>('[data-z="seed:7"]')!.textContent = "Ax lpha";
  minimap!.refresh();
  const mounted = mountChanges({ client }, minimap, { document, now: () => 2_000 });

  expect(document.getElementById("minimap")?.hidden).toBe(true);
  expect(document.querySelector<HTMLElement>(".changes-arrival")?.hidden).toBe(false);
  await new Promise((resolve) => setTimeout(resolve, 20));
  const passage = observations.filter(({ element, active }) => active && element.matches(".changes-arrival-passage")).at(-1);
  expect(passage).toBeDefined();
  passage!.callback(true);
  await new Promise((resolve) => setTimeout(resolve, 15));
  expect(minimap!.readFiles.has(peerFile.name)).toBe(true);
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".changes-arrival")?.hidden).toBe(true));
  expect(document.getElementById("editor")?.hidden).toBe(false);
  expect(document.getElementById("changes-host")?.hidden).toBe(true);
  mounted!.destroy();
  minimap!.destroy();
});

test("newness and every seat keep the ruled token meanings", () => {
  expect(`${source}\n${css}`).not.toMatch(/--obligation|waiting on you/i);
  expect(source).not.toMatch(/openAttentionReadLedger|createVisibleReadTracker|createChangesLedger|createChangesView/);
  expect(css).toMatch(/\.changes-seat\s*\{[^}]*color:\s*var\(--identity\)/s);
  expect(css).not.toMatch(/\.changes-seat[^}]*var\(--action\)/s);
  expect(css).not.toMatch(/#[0-9a-f]{3,8}(?![0-9a-z_-])|rgba?\(/i);
  expect([...css.matchAll(/font-family:\s*([^;]+)/g)].map((match) => match[1]!.trim()))
    .toEqual(expect.arrayContaining(["var(--font-address)", "var(--font-document)", "var(--font-talk)"]));
  expect([...css.matchAll(/font-family:\s*([^;]+)/g)].every((match) => match[1]!.trim().startsWith("var("))).toBe(true);
});
