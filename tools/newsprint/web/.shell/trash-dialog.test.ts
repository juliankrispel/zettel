// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { desktopTrash } from "./desktop-host.ts";

const preview = { name: "notes", path: "/records/notes.zettel", recordId: "signed-record", linkingRecords: 2 };
const flush = async () => { for (let i = 0; i < 15; i++) await Promise.resolve(); };
let invoke: ReturnType<typeof vi.fn>;
beforeEach(() => {
  document.documentElement.dataset["host"] = "desktop";
  document.body.innerHTML = '<button id="opener">Move to Trash…</button>';
  document.querySelector<HTMLButtonElement>("button")!.focus();
  invoke = vi.fn(async () => {});
  vi.stubGlobal("__TAURI__", { core: { invoke } });
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(preview))));
  Object.defineProperty(HTMLDialogElement.prototype, "showModal", { configurable: true, value: function () { this.open = true; this.querySelector('[autofocus]')?.focus(); } });
  Object.defineProperty(HTMLDialogElement.prototype, "close", { configurable: true, value: function () { this.open = false; } });
});
afterEach(() => {
  document.querySelector<HTMLDialogElement>("dialog")?.dispatchEvent(new Event("cancel", { cancelable: true }));
  document.body.replaceChildren(); delete document.documentElement.dataset["host"];
  vi.unstubAllGlobals(); vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLDialogElement.prototype, "showModal"); Reflect.deleteProperty(HTMLDialogElement.prototype, "close");
});

test("Trash stays in-app and asks native only after confirming the displayed record", async () => {
  desktopTrash(window)!(); await flush();
  expect(document.querySelector("h2")!.textContent).toContain("notes");
  expect(document.querySelector("code")!.textContent).toBe(preview.path);
  expect(document.activeElement!.textContent).toBe("Cancel");
  expect(invoke).not.toHaveBeenCalled();
  document.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true })); await flush();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("request_trash", { confirmed: preview });
  expect(document.querySelector("dialog")).toBeNull();
});

test("Escape cancels and restores focus; a failed preview cannot confirm", async () => {
  desktopTrash(window)!(); await flush();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.querySelector("dialog")).toBeNull(); expect(invoke).not.toHaveBeenCalled();
  expect(document.activeElement!.id).toBe("opener");
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Record moved" }), { status: 409 })));
  desktopTrash(window)!(); await flush();
  expect(document.querySelector('[role="status"]')!.textContent).toBe("Record moved");
  expect(document.querySelector<HTMLButtonElement>('[type="submit"]')!.disabled).toBe(true);
  expect(invoke).not.toHaveBeenCalled();
});

test("cancelling while the preview loads prevents a late confirmation, and browsers have no Trash door", async () => {
  let respond!: (r: Response) => void;
  vi.stubGlobal("fetch", vi.fn(() => new Promise<Response>(r => respond = r)));
  desktopTrash(window)!();
  document.querySelector<HTMLButtonElement>('[type="button"]')!.click();
  respond(new Response(JSON.stringify(preview))); await flush();
  expect(document.querySelector("dialog")).toBeNull(); expect(invoke).not.toHaveBeenCalled();
  delete document.documentElement.dataset["host"];
  expect(desktopTrash(window)).toBeNull();
});
