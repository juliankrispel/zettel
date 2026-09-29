// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createAllocator } from "@zettel/model";
import { chooseMentionHire, sessionInstructions } from "./hire.ts";

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
afterEach(() => { document.body.replaceChildren(); delete document.documentElement.dataset["host"]; localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); Reflect.deleteProperty(HTMLDialogElement.prototype, "close"); });

const modalStubs = () => {
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } });
};

// The reading `serve-verb.ts` actually serves: no runner table, no hiring offer, introduced seats.
const reading = (introduced: readonly { seat: string; purpose: string }[] = []) =>
  ({ running: [], runs: [], records: [], introduced });

const stubFetch = (order: string[], introduced?: readonly { seat: string; purpose: string }[]) =>
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("staff")) return new Response(JSON.stringify(reading(introduced)));
    if (url.endsWith("hire")) { order.push(JSON.parse(init!.body as string).check ? "check" : "prepare"); return new Response("{}"); }
    if (url.endsWith("grant")) { order.push("grant"); return new Response("{}"); }
    order.push("counters"); return new Response(JSON.stringify({ txns: [{ name: "julian.18.json" }] }));
  }));

test("hiring names a session seat, asks the native shell for nothing, and prepares once before granting", async () => {
  // DESKTOP, DELIBERATELY. The retired path was gated on `data-host="desktop"` plus a Tauri bridge,
  // so a browser run could not have shown whether it was still reachable. This asserts the bridge is
  // never touched on the one surface that has one.
  document.documentElement.dataset["host"] = "desktop";
  const invoke = vi.fn(async () => true);
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  modalStubs();
  const order: string[] = [];
  stubFetch(order);
  const alloc = createAllocator("julian");
  const selecting = chooseMentionHire(document, { record: () => "notes", seat: "julian", alloc })("edith");
  await flush();
  const dialog = document.querySelector("dialog")!;
  expect(dialog.querySelector("h2")!.textContent).toBe("Bring edith to this record");
  // NO CHOOSER, because there is nothing left to choose between.
  expect(dialog.querySelectorAll("input[name='holder']")).toHaveLength(0);
  expect(dialog.querySelector("fieldset")).toBeNull();
  // The instructions are open rather than folded away: they are the whole of what the person does next.
  expect(dialog.querySelector<HTMLDetailsElement>("details")!.open).toBe(true);
  expect(dialog.querySelector("p")!.textContent).toBe(
    "When you send, your message is the mention they answer, and its first line becomes what this seat says it is for.");

  dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  const plan = (await selecting)!;
  expect(plan.seat).toBe("edith/session");
  await plan.prepare("@edith/session keep it plain");
  expect(order).toEqual(["check", "prepare", "grant", "counters"]);
  expect(invoke).not.toHaveBeenCalled();
  expect(alloc.alloc(1)[0]!.counter).toBeGreaterThan(18);

  // A retry costs nothing beyond the grant catch-up: the seat is already prepared.
  await plan.prepare("@edith/session keep it plain");
  expect(order.filter(item => item === "prepare")).toHaveLength(1);
});

test("cancelling writes nothing at all", async () => {
  modalStubs();
  const order: string[] = [];
  stubFetch(order);
  const selecting = chooseMentionHire(document, { record: () => "notes", seat: "julian", alloc: createAllocator("julian") })("edith");
  await flush();
  const cancel = [...document.querySelectorAll<HTMLButtonElement>("dialog button")].find(b => b.textContent === "Cancel")!;
  cancel.click();
  expect(await selecting).toBeNull();
  expect(order).toEqual([]);
  expect(document.querySelector("dialog")).toBeNull();
});

test("a name the host has already met is refused before any dialog opens", async () => {
  modalStubs();
  stubFetch([], [{ seat: "edith/session", purpose: "the VAT briefing" }]);
  await expect(chooseMentionHire(document, { record: () => "notes", seat: "julian", alloc: createAllocator("julian") })("edith"))
    .rejects.toThrow("edith already exists. Choose its full seat in the @ menu.");
  expect(document.querySelector("dialog")).toBeNull();
});

test("the pasteable instructions promise only what this host does", () => {
  const text = sessionInstructions("http://127.0.0.1:9388", "edith/session", "notes");
  expect(text).toContain("claude mcp add --transport http colophon http://127.0.0.1:9388/.well-known/zettel/mcp");
  expect(text).toContain("Use seat edith/session in record \"notes\".");
  expect(text).toContain("Call zettel_introduce with your seat and a one-line purpose.");
  // THE TWO SENTENCES THAT WENT. A first wait carried a notebook until the memory abstraction
  // retired, and a configured runner was named as the fallback until there were no runners. An
  // agent pasted either would be told to read something never sent, or to rely on nobody.
  expect(text).not.toMatch(/notebook/i);
  expect(text).not.toMatch(/runner/i);
  expect(text).toContain("a mention of a seat nobody is holding is reported by name and waits");
});
