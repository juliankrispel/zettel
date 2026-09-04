// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, test, vi } from "vitest";
import { mountStaff } from "./staff.js";

const shell = resolve(process.cwd(), "tools/newsprint/web/.shell");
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
    { name: "signed-notes", signed: true, granted: ['<img src=x onerror="alert(1)">'] },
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
    location: { href: "http://127.0.0.1/notes/.shell/staff.html?as=julian" },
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

test("staff polling sends no hidden requests and refreshes once visible", async () => {
  let tick = (): void => {};
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(snapshot), { status: 200, headers: { etag: '"staff"' } }))
    .mockResolvedValue(new Response(null, { status: 304, headers: { etag: '"staff"' } }));
  const dispose = mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/.shell/staff.html?as=julian" },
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

test("a missing seat refuses before any read", () => {
  const fetcher = vi.fn();
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/.shell/staff.html" },
    fetcher,
    every: vi.fn(),
  });
  expect(fetcher).not.toHaveBeenCalled();
  expect(document.getElementById("staff-refusal")?.hidden).toBe(false);
  expect(document.getElementById("staff-refusal")?.textContent).toContain("?as=");
});

test("an invalid row refuses the whole reading instead of rendering a partial roster", async () => {
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/.shell/staff.html?as=julian" },
    fetcher: () => response({ ...snapshot, runs: [{ seat: "cc/x" }] }),
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.getElementById("staff-refusal")?.hidden).toBe(false));
  expect(document.querySelectorAll(".staff-card")).toHaveLength(0);
});

test("staff sources stay inside the read-only and token fences", () => {
  expect(sources).not.toMatch(/\b(?:New agent|Stop|brief|notebook)\b/i);
  expect(sources).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB)\b/);
  expect(sources).not.toMatch(/\bargv\b/i);
  expect(sources).not.toMatch(/\b(?:awaiting response|your turn|action required|pending on you|you owe|blocked on you)\b/i);

  const css = readFileSync(resolve(shell, "staff.css"), "utf8");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|\brgba?\(|\bhsla?\(/i);
  expect(css.match(/font-family:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--font-")));
  expect(css.match(/font-size:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--size-")));
  expect(css.match(/line-height:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--leading-")));
  expect(css.match(/border-radius:\s*([^;]+)/g) ?? []).toSatisfy((rows: string[]) => rows.every((row) => row.includes("var(--radius-")));
});
