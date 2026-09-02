// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Editor } from "@zettel/editor";
import { doc, serialize } from "@zettel/model";
import { beforeEach, expect, test, vi } from "vitest";
import type { EditorMount } from "../editor-mount-contract.ts";
import { bootShell } from "./boot.ts";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/index.html"), "utf8");
const body = { base: JSON.parse(serialize(doc())), txns: [] };

const json = (value: unknown): Response => new Response(JSON.stringify(value), {
  status: 200,
  headers: { "content-type": "application/json" },
});

const fixture = (mount: EditorMount, posts: string[] = []) => bootShell(() => mount, {
  document,
  url: new URL("https://example.test/notes/demo/.shell/?as=cc%2Fshell"),
  fetch: vi.fn(async (input, init) => {
    const url = String(input);
    if (init?.method === "POST") {
      posts.push(String(init.body));
      return new Response("", { status: 201 });
    }
    if (url === "https://example.test/") {
      return json([{ name: "notes/demo", path: "/tmp/demo.zettel", root: "/tmp" }]);
    }
    if (url.endsWith("/doc")) return json(body);
    if (url.endsWith("/txns")) return json({ txns: [] });
    return new Response("missing", { status: 404 });
  }) as typeof fetch,
  openEventSource: () => ({ addEventListener: () => {}, close: () => {} }),
});

const editor = (overrides: Partial<Editor> = {}): Editor => ({
  isComposing: () => false,
  observeIds: () => {},
  setDoc: () => {},
  destroy: () => {},
  ...overrides,
} as Editor);

beforeEach(() => {
  const parsed = new DOMParser().parseFromString(html, "text/html");
  document.documentElement.replaceWith(document.importNode(parsed.documentElement, true));
  localStorage.clear();
});

test("an editor refusal uses the one alert and mints no write", async () => {
  const posts: string[] = [];
  let callbacks: Parameters<EditorMount>[2] | undefined;
  const shell = await fixture((_record, _element, value) => {
    callbacks = value;
    return editor();
  }, posts);
  const before = shell!.client.files().length;

  callbacks!.onRefusal("That edit cannot land");

  const alert = document.getElementById("refusal")!;
  expect(alert.hidden).toBe(false);
  expect(alert.getAttribute("role")).toBe("alert");
  expect(alert.textContent).toContain("That edit cannot land");
  expect(document.getElementById("connection")?.dataset["state"]).not.toBe("failed");
  expect(shell!.client.files()).toHaveLength(before);
  expect(posts).toHaveLength(0);
});

test("the persisted birth receipt dismisses reader-locally and mints no write", async () => {
  const posts: string[] = [];
  localStorage.setItem("newsprint:birth-receipt:notes/demo", "Your key lives at /tmp/key; keep it safe.");
  const shell = await fixture(() => editor(), posts);
  const before = shell!.client.files().length;

  const receipt = document.getElementById("birth-receipt")!;
  expect(receipt.hidden).toBe(false);
  expect(receipt.getAttribute("role")).toBe("status");
  expect(receipt.textContent).toContain("Your key lives at /tmp/key");
  document.getElementById("birth-receipt-dismiss")!.click();

  expect(receipt.hidden).toBe(true);
  expect(localStorage.getItem("newsprint:birth-receipt:notes/demo")).toBeNull();
  expect(shell!.client.files()).toHaveLength(before);
  expect(posts).toHaveLength(0);
});

test("a removed passage is named outside the editor and mints no write", async () => {
  const posts: string[] = [];
  let callbacks: Parameters<EditorMount>[2] | undefined;
  const shell = await fixture((_record, _element, value) => {
    callbacks = value;
    return editor({
      resolveBlockHandle: () => ({ position: 0, exact: false }),
      blockHandleAt: () => null,
    });
  }, posts);
  const before = shell!.client.files().length;

  callbacks!.onPassageArrival("0.removed", "hash");

  const absence = document.getElementById("named-absences")!;
  expect(absence.hidden).toBe(false);
  expect(absence.querySelector("[role='status']")?.textContent).toBe("This passage was removed.");
  expect(document.getElementById("editor")?.textContent).not.toContain("This passage was removed.");
  expect(shell!.client.files()).toHaveLength(before);
  expect(posts).toHaveLength(0);
});
