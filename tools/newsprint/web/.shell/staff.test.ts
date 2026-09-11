// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { mountStaff } from "./staff.js";

const shell = resolve(process.cwd(), "tools/newsprint/web/.shell");
const staffHtml = readFileSync(resolve(shell, "staff.html"), "utf8");
const staffJs = readFileSync(resolve(shell, "staff.js"), "utf8");
const sources = ["staff.html", "staff.js", "staff.css"].map((name) => readFileSync(resolve(shell, name), "utf8")).join("\n");

const snapshot = {
  runners: [
    { seat: '<img src=x onerror="alert(1)">', machine: { repos: ["/work/zettel"], egress: "none" }, hasResumeArgv: true },
    { seat: "cc/fresh", machine: { repos: [], egress: "internet" }, hasResumeArgv: false },
  ],
  running: [{ seat: '<img src=x onerror="alert(1)">', pid: 44, record: "notes", started: "2026-09-03T11:58:30.000Z" }],
  runs: [
    { seat: '<img src=x onerror="alert(1)">', temperature: "cold", durationMs: 750, code: 0, signal: null, timedOut: false, logDir: "/state/runs/one" },
    { seat: '<img src=x onerror="alert(1)">', temperature: "resume", durationMs: 1250, code: null, signal: "SIGTERM", timedOut: true, logDir: "/state/runs/two" },
  ],
  records: [
    {
      name: "signed-notes", signed: true, founder: "julian",
      granted: ['<img src=x onerror="alert(1)">', "julian"], revoked: [],
    },
    { name: "scratch", signed: false },
  ],
};

beforeEach(() => {
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.documentElement.removeAttribute("data-staff-page");
  document.body.innerHTML = `
    <a id="staff-back"></a><span id="staff-viewer"></span><p id="staff-count"></p>
    <p id="staff-refusal" hidden></p><section id="staff-list"></section>`;
});

const response = (body: unknown) => Promise.resolve({
  ok: true,
  status: 200,
  headers: new Headers({ etag: '"staff"' }),
  json: () => Promise.resolve(body),
} as Response);

test("renders sourced staff facts safely and refreshes with GET", async () => {
  const fetcher = vi.fn(() => response(snapshot));
  let refresh: (() => Promise<void>) | undefined;
  const cancel = vi.fn();
  const dispose = mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html?as=julian" },
    fetcher,
    every: (callback: () => Promise<void>, delay: number) => { expect(delay).toBe(5_000); refresh = callback; return 7; },
    cancel,
    now: () => Date.parse("2026-09-03T12:00:00.000Z"),
  });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-card")).toHaveLength(2));

  const text = document.body.textContent ?? "";
  expect(text).toContain('<img src=x onerror="alert(1)">');
  expect(document.querySelector("img")).toBeNull();
  expect(text.match(/<img src=x onerror="alert\(1\)">/g)).toHaveLength(1);
  expect(text).toContain("answers in minutes");
  expect(text).toContain("fresh mind each time");
  expect(text).toContain("no internet");
  expect(text).toContain("/work/zettel");
  expect(text).toContain("running now · notes · 1m 30s");
  expect(text).toContain("signed-notes — granted");
  expect(text).toContain("scratch — unsigned — runner entry alone governs");
  expect(text).toContain("resumed · 1s · stopped by SIGTERM at timeout");
  expect(text).toContain("cold · 1s · exit 0");
  expect(text).toContain("/state/runs/two");
  const last = document.querySelector<HTMLElement>(".staff-last-run")!;
  expect(last.dataset).toMatchObject({
    temperature: "resume", durationMs: "1250", code: "null", signal: "SIGTERM",
    timedOut: "true", logDir: "/state/runs/two",
  });
  expect(last.title).toBe("temperature=resume · durationMs=1250 · code=null · signal=SIGTERM · timedOut=true · logDir=/state/runs/two");
  expect([...document.querySelectorAll<HTMLElement>(".staff-history-run")].at(-1)?.dataset).toMatchObject({
    temperature: "cold", durationMs: "750", code: "0", signal: "null",
    timedOut: "false", logDir: "/state/runs/one",
  });
  expect(document.querySelector<HTMLAnchorElement>(".staff-summon")?.getAttribute("href"))
    .toBe("./?as=julian#margin");
  expect(fetcher).toHaveBeenLastCalledWith("/.well-known/zettel/staff", { method: "GET" });

  await refresh?.();
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(fetcher).toHaveBeenLastCalledWith("/.well-known/zettel/staff", {
    method: "GET",
    headers: { "If-None-Match": '"staff"' },
  });
  dispose();
  expect(cancel).toHaveBeenCalledWith(7);
});

test("signed record rows use the ruled three-line fold and give revoked its own dead-end word", async () => {
  const runner = (seat: string) => ({ seat, machine: { repos: [], egress: "none" }, hasResumeArgv: true });
  const reading = {
    runners: [runner("cc/new"), runner("cc/live"), runner("cc/revoked"), runner("zz/blocked")],
    running: [], runs: [],
    records: [{
      name: "signed", signed: true, founder: "julian",
      granted: ["nik", "cc/live", "cc/revoked"], revoked: ["cc/revoked"],
    }],
  };
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/r/staff.html?as=nik" },
    fetcher: () => response(reading),
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-card")).toHaveLength(4));
  const card = (seat: string) => [...document.querySelectorAll<HTMLElement>(".staff-card")]
    .find((node) => node.querySelector("h2")?.textContent === seat)!;
  expect(card("cc/new").querySelector(".staff-record-action")?.textContent).toBe("not granted");
  expect(card("cc/live").querySelector(".staff-records")?.textContent).toBe("Records signed — granted · Revoke");
  expect(card("cc/revoked").querySelector(".staff-record-state")?.textContent).toBe("revoked");
  expect(card("cc/revoked").querySelector("button")).toBeNull();
  expect(card("zz/blocked").querySelector(".staff-record-list")?.textContent).toBe("no grants in this reading");
});

test("staff grant and revoke use one MCP confirm door, exact irreversible copy, and retryable refusal", async () => {
  const runner = { seat: "cc/fresh", machine: { repos: [], egress: "none" }, hasResumeArgv: true };
  const record = (granted: readonly string[]) => ({
    runners: [runner], running: [], runs: [],
    records: [{ name: "signed", signed: true, founder: "julian", granted, revoked: [] }],
  });
  const refusalSentence = "revoke: the record changed before confirmation";
  let reading = record(["julian"]);
  const fetcher = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return response(reading);
    const call = JSON.parse(init?.body as string);
    if (call.params.name === "zettel_grant") {
      reading = record(["julian", "cc/fresh"]);
      return response({ result: { isError: false, content: [{ type: "text", text: "{}" }] } });
    }
    return response({ result: { isError: true, content: [{ type: "text", text: refusalSentence }] } });
  });
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/r/staff.html?as=julian" },
    fetcher,
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")?.textContent).toBe("not granted"));
  let trigger = document.querySelector(".staff-record-action") as HTMLButtonElement;
  trigger.click();
  expect(document.querySelector(".staff-confirm-title")?.textContent).toBe("Grant cc/fresh on this document?");
  expect(document.querySelector(".staff-confirm")?.getAttribute("role")).toBe("dialog");
  expect(document.querySelector(".staff-confirm-body")?.textContent).toBe(
    "The grant is a signed act in this record, written under your seat. cc/fresh can then read this document and answer here. You can revoke it later from the staff page.",
  );
  expect(document.activeElement?.textContent).toBe("Grant");
  (document.activeElement as HTMLElement).dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  expect(document.querySelector(".staff-confirm")).toBeNull();
  expect(document.activeElement).toBe(trigger);

  trigger.click();
  (document.querySelector(".staff-confirm-cancel") as HTMLButtonElement).click();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(trigger);

  trigger.click();
  (document.querySelector(".staff-confirm-action") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")?.textContent).toBe("Revoke"));
  expect(fetcher).toHaveBeenCalledTimes(3);
  let rpc = JSON.parse(fetcher.mock.calls[1]![1]!.body as string);
  expect(rpc).toMatchObject({
    jsonrpc: "2.0", method: "tools/call",
    params: { name: "zettel_grant", arguments: { record: "signed", seat: "julian", grantee: "cc/fresh" } },
  });

  trigger = document.querySelector(".staff-record-action") as HTMLButtonElement;
  trigger.click();
  expect(document.querySelector(".staff-confirm-title")?.textContent).toBe("Revoke cc/fresh on this document?");
  expect(document.querySelector(".staff-confirm-body")?.textContent).toBe(
    "The revocation is a signed act in this record, written under your seat. cc/fresh can no longer answer here. Reading is not revoked — and this seat name can never be granted on this document again.",
  );
  expect([...document.querySelectorAll(".staff-confirm-actions button")].map((node) => node.textContent))
    .toEqual(["Cancel", "Revoke"]);
  (document.querySelector(".staff-confirm-action") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(document.getElementById("staff-refusal")?.textContent).toBe(refusalSentence));
  expect(document.querySelector(".staff-confirm")).not.toBeNull();
  expect((document.querySelector(".staff-confirm-action") as HTMLButtonElement).disabled).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(4);
  rpc = JSON.parse(fetcher.mock.calls[3]![1]!.body as string);
  expect(rpc).toMatchObject({
    jsonrpc: "2.0", method: "tools/call",
    params: { name: "zettel_revoke", arguments: { record: "signed", seat: "julian", target: "cc/fresh" } },
  });

  const css = readFileSync(resolve(shell, "staff.css"), "utf8");
  expect(css).toMatch(/\.staff-confirm-cancel\s*\{[^}]*color:\s*var\(--action\);[^}]*background:\s*transparent/s);
  expect(css).toMatch(/\.staff-confirm-action\.is-revoke\s*\{[^}]*border-color:\s*var\(--danger\);[^}]*color:\s*var\(--action-ink\);[^}]*background:\s*var\(--danger\)/s);
});

test("staff polling sends no hidden requests and refreshes once visible", async () => {
  let tick = (): void => {};
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(snapshot), { status: 200, headers: { etag: '"staff"' } }))
    .mockResolvedValue(new Response(null, { status: 304, headers: { etag: '"staff"' } }));
  const dispose = mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html?as=julian" },
    fetcher,
    every: (callback: () => void) => { tick = callback; return 7; },
  });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-card")).toHaveLength(2));

  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  document.dispatchEvent(new Event("visibilitychange"));
  tick();
  tick();
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledOnce();

  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(fetcher).toHaveBeenLastCalledWith("/.well-known/zettel/staff", {
    method: "GET",
    headers: { "If-None-Match": '"staff"' },
  });
  dispose();
});

test("a polling repaint dismisses a confirm and returns focus to the recreated trigger", async () => {
  const runner = { seat: "cc/fresh", machine: { repos: [], egress: "none" }, hasResumeArgv: true };
  const reading = {
    runners: [runner], running: [], runs: [],
    records: [{ name: "signed", signed: true, founder: "julian", granted: ["julian"], revoked: [] }],
  };
  let poll: (() => Promise<void>) | undefined;
  const dispose = mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/r/staff.html?as=julian" },
    fetcher: () => response(reading),
    every: (callback: () => Promise<void>) => { poll = callback; return 1; },
  });
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")).not.toBeNull());
  const oldTrigger = document.querySelector<HTMLButtonElement>(".staff-record-action")!;
  oldTrigger.click();
  expect(document.querySelector(".staff-confirm")).not.toBeNull();

  await poll?.();
  const newTrigger = document.querySelector<HTMLButtonElement>(".staff-record-action")!;
  expect(newTrigger).not.toBe(oldTrigger);
  expect(document.querySelector(".staff-confirm")).toBeNull();
  expect(document.activeElement).toBe(newTrigger);
  newTrigger.click();
  expect(document.querySelectorAll(".staff-confirm")).toHaveLength(1);
  dispose();
});

test("a missing seat refuses before any read", () => {
  const fetcher = vi.fn();
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html" },
    fetcher,
    every: vi.fn(),
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(document.getElementById("staff-refusal")?.hidden).toBe(false);
  expect(document.getElementById("staff-refusal")?.textContent).toContain("?as=");
});

test("an empty staff reading says where runners are configured", async () => {
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html?as=julian" },
    fetcher: () => response({ runners: [], running: [], runs: [], records: [] }),
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.querySelector(".staff-empty")?.textContent).toBe(
    "No runner is configured in $XDG_CONFIG_HOME/zettel/runners.json (or ~/.config/zettel/runners.json when XDG_CONFIG_HOME is unset).",
  ));
  expect(document.getElementById("staff-count")?.textContent).toBe("0 staff · 0 running now");
});

test("an invalid row refuses the whole reading instead of rendering a partial roster", async () => {
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html?as=julian" },
    fetcher: () => response({ ...snapshot, runs: [{ seat: "cc/x" }] }),
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.getElementById("staff-refusal")?.hidden).toBe(false));
  expect(document.querySelectorAll(".staff-card")).toHaveLength(0);
});

test("staff sources stay inside the read-only and token fences", () => {
  expect(sources).not.toMatch(/\b(?:New agent|Stop|brief|notebook)\b/i);
  expect(staffJs).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB)\b/);
  expect(sources).not.toMatch(/\bargv\b/i);
  expect(sources).not.toMatch(/\b(?:awaiting response|your turn|action required|pending on you|you owe|blocked on you)\b/i);

  const preflight = staffHtml.indexOf('localStorage.getItem("newsprint:theme")');
  expect(preflight).toBeGreaterThan(-1);
  expect(preflight).toBeLessThan(staffHtml.indexOf('<link rel="stylesheet" href="./tokens.css">'));

  const css = readFileSync(resolve(shell, "staff.css"), "utf8");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  expect(css.match(/font-family:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--font-")));
  expect(css.match(/font-size:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--size-")));
  expect(css.match(/line-height:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--leading-")));
  expect(css.match(/border-radius:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--radius-")));
});


test("polish: independent Staff returns to the originating zoom record and seat", () => {
  const stop = mountStaff({ location: { href: "http://127.0.0.1/.staff/staff.html?as=julian&view=zoom&record=notes%2Fr" },
    fetcher: vi.fn(async () => new Response(JSON.stringify(snapshot))), every: vi.fn(), cancel: vi.fn() });
  expect(document.querySelector<HTMLAnchorElement>("#staff-back")!.getAttribute("href")).toBe("/notes/r/zoom/?as=julian");
  stop();
});


test.each(["//evil.example", "../outside", "notes/../outside", "notes\\outside"])("independent Staff refuses unsafe return record %s", record => {
  const stop = mountStaff({ location: { href: `http://127.0.0.1/.staff/staff.html?as=julian&view=zoom&record=${encodeURIComponent(record)}` },
    fetcher: vi.fn(async () => new Response(JSON.stringify(snapshot))), every: vi.fn(), cancel: vi.fn() });
  expect(document.querySelector<HTMLAnchorElement>("#staff-back")!.getAttribute("href")).toBe("/?as=julian");
  stop();
});
