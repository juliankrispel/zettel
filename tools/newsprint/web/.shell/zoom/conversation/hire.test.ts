// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createAllocator } from "@zettel/model";
import { chooseMentionHire } from "./hire.ts";

const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
afterEach(() => { document.body.replaceChildren(); delete document.documentElement.dataset["host"]; localStorage.clear(); vi.unstubAllGlobals(); vi.restoreAllMocks(); Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); Reflect.deleteProperty(HTMLDialogElement.prototype, "close"); });

test("native cancellation writes nothing; retry prepares once, then catches up counters", async () => {
  document.documentElement.dataset["host"] = "desktop";
  const order: string[] = [];
  const invoke = vi.fn(async () => { order.push("native"); return invoke.mock.calls.length > 1; });
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function (this: HTMLDialogElement) { this.open = true; } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function (this: HTMLDialogElement) { this.open = false; } });
  vi.stubGlobal("fetch", vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("staff")) return new Response(JSON.stringify({ runners: [], running: [], runs: [], records: [], hiring: { runners: [{ kind: "claude", label: "Claude Code", installed: true, hireable: true }] } }));
    if (url.endsWith("hire")) { order.push(JSON.parse(init!.body as string).check ? "check" : "prepare"); return new Response("{}"); }
    if (url.endsWith("grant")) { order.push("grant"); return new Response("{}"); }
    order.push("counters"); return new Response(JSON.stringify({ txns: [{ name: "julian.18.json" }] }));
  }));
  const alloc = createAllocator("julian");
  const selecting = chooseMentionHire(document, { record: () => "notes", seat: "julian", alloc })("edith");
  await flush();
  expect(document.querySelectorAll("input:checked")).toHaveLength(0);
  const radio = document.querySelector<HTMLInputElement>('input[value="claude"]')!; radio.checked = true;
  document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
  const plan = (await selecting)!;
  await expect(plan.prepare("@edith/claude keep it plain")).rejects.toThrow("cancelled");
  expect(order).toEqual(["check", "native"]);
  await plan.prepare("@edith/claude keep it plain");
  expect(order).toEqual(["check", "native", "check", "native", "prepare", "grant", "counters"]);
  expect(invoke).toHaveBeenLastCalledWith("request_mention_hire", { name: "edith" });
  expect(localStorage.getItem("colophon.hire-holder")).toBe("claude");
  await plan.prepare("@edith/claude keep it plain");
  expect(order.filter(item => item === "prepare")).toHaveLength(1);
  expect(alloc.alloc(1)[0]!.counter).toBeGreaterThan(18);
});
