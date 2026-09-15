// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { desktopHire } from "./desktop-host.ts";
import { parseAvailability } from "./seat-availability.ts";
import { mountStaff as mount, mountStaffView, type Hire } from "./staff.ts";

const disposals: (() => void)[] = [];
const mountStaff: typeof mount = options => { const stop = mount(options); disposals.push(stop); return stop; };
afterEach(() => { disposals.splice(0).forEach(stop => stop()); });

const shell = resolve(process.cwd(), "tools/newsprint/web/.shell");
const staffHtml = readFileSync(resolve(shell, "staff.html"), "utf8");
const staffJs = readFileSync(resolve(shell, "staff.ts"), "utf8");
// A GATE THAT GREPS SOURCE IS FOOLED BY ITS OWN SUBJECT. These fences are about what the page
// SAYS to a reader, not about what its authors wrote to each other: a comment explaining why the
// hire door does not work like rename would trip a fence on the word "rename" and teach the next
// author to stop explaining things. Comments are stripped before the copy fences run; the token
// and storage fences below still read the whole file, because an import or a localStorage call
// inside a comment is dead either way.
const codeOf = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");
const readShell = (name: string) => readFileSync(resolve(shell, name), "utf8");
const sources = ["staff.html", "staff.ts", "staff.css"].map(readShell).join("\n");
const sourceCode = ["staff.html", "staff.ts", "staff.css"].map((name) => codeOf(readShell(name))).join("\n");

const snapshot = {
  runners: [
    { seat: '<img src=x onerror="alert(1)">', machine: { repos: ["/work/zettel"], egress: "none" }, hasResumeArgv: true },
    { seat: "cc/fresh", machine: { repos: [], egress: "internet" }, hasResumeArgv: false },
  ],
  running: [{ seat: '<img src=x onerror="alert(1)">', pid: 44, record: "notes", started: "2026-09-03T11:58:30.000Z" }],
  runs: [
    { seat: '<img src=x onerror="alert(1)">', exited: "2026-09-03T09:00:00Z", record: "notes", thread: "first", temperature: "cold", durationMs: 750, code: 0, signal: null, timedOut: false, logDir: "/state/runs/one" },
    { seat: '<img src=x onerror="alert(1)">', exited: "2026-09-03T10:00:00Z", record: "notes", thread: "second", temperature: "resume", durationMs: 1250, code: null, signal: "SIGTERM", timedOut: true, logDir: "/state/runs/two" },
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
  document.body.innerHTML = staffHtml.split("<body>")[1]!.split("</body>")[0]!;
});

const response = (body: unknown) => Promise.resolve({
  ok: true,
  status: 200,
  headers: new Headers({ etag: '"staff"' }),
  json: () => Promise.resolve(body),
} as Response);

test("the two staff pages render one snapshot safely, with hash routes and GET refresh", async () => {
  const fetcher = vi.fn(() => response(snapshot));
  const location = { href: "http://127.0.0.1/notes/staff.html?as=julian" };
  let refresh: (() => Promise<void>) | undefined;
  const cancel = vi.fn();
  const dispose = mountStaff({ doc: document, location, fetcher,
    every: (callback, delay) => { expect(delay).toBe(5_000); refresh = callback; return 7; }, cancel,
    now: () => Date.parse("2026-09-03T12:00:00Z"),
  });
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  expect(document.querySelector("h1")?.textContent).toBe("Staff");
  expect(document.body.textContent).toContain("They answer when you name them in a document.");
  expect(document.querySelector(".staff-row")?.textContent).toContain('Answering now');
  expect(document.querySelectorAll(".staff-row")[1]?.textContent).toContain("No answer in the recent ledger");
  expect(document.querySelectorAll(".staff-disc")[1]?.textContent).toBe("C");
  expect(document.querySelector(".staff-row")?.getAttribute("href")).toBe(`#${encodeURIComponent(snapshot.runners[0]!.seat)}`);
  expect(document.querySelector("img")).toBeNull();
  expect(document.body.textContent).not.toMatch(/people behind the records|Summon|unsigned|no internet|signed-notes/i);

  location.href += `#${encodeURIComponent(snapshot.runners[0]!.seat)}`;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(fetcher).toHaveBeenCalledOnce();
  expect(document.querySelector(".staff-seat")?.textContent).toBe(snapshot.runners[0]!.seat);
  expect(document.querySelector(".staff-intro")?.textContent).toBe("Runs on this Mac · answering now");
  expect(document.querySelector(".staff-record-list")?.textContent).toBe("signed-notesrevoke");
  expect(document.querySelector(".staff-open-documents")?.textContent).toBe("Every other document is open to any staff on this Mac. Only signed documents are listed here.");
  expect(document.querySelector<HTMLDetailsElement>(".staff-details")?.open).toBe(false);
  const details = document.querySelector(".staff-details")!;
  expect(details.textContent).toContain("no internet · /work/zettel");
  expect(details.textContent).toContain("resume command configured");
  expect(details.textContent).toContain("resumed · 1s · stopped by SIGTERM at timeout");
  expect(details.textContent).toContain("/state/runs/two");
  const last = document.querySelector<HTMLElement>(".staff-last-run")!;
  expect(last.dataset).toMatchObject({ temperature: "resume", durationMs: "1250", code: "null", signal: "SIGTERM", timedOut: "true", logDir: "/state/runs/two" });
  expect([...document.querySelectorAll<HTMLElement>(".staff-history-run")].at(-1)?.dataset).toMatchObject({
    temperature: "cold", durationMs: "750", code: "0", signal: "null", timedOut: "false", logDir: "/state/runs/one",
  });
  expect(details.textContent).toContain("cold · 1s · exit 0");
  expect(last.title).toBe("temperature=resume · durationMs=1250 · code=null · signal=SIGTERM · timedOut=true · logDir=/state/runs/two");
  expect(document.querySelector("img")).toBeNull();
  expect(document.body.textContent).not.toMatch(/people behind the records|Summon|unsigned/i);
  await refresh?.();
  expect(fetcher).toHaveBeenLastCalledWith("/.well-known/zettel/staff", { method: "GET", headers: { "If-None-Match": '\"staff\"' } });
  location.href = location.href.split("#")[0]! + "#cc%2Ffresh";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(document.querySelector("h1")?.textContent).toBe("Cc");
  expect(document.querySelector(".staff-seat")?.textContent).toBe("cc/fresh");
  expect(document.querySelector(".staff-intro")?.textContent).toBe("Runs on this Mac · no answer in the recent ledger");
  expect(document.querySelector(".staff-details")?.textContent).toContain("no resume command configured");
  location.href = location.href.split("#")[0]! + "#missing%2Fseat";
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(document.querySelector(".staff-availability")?.textContent).toBe("No runner is configured for this seat.");
  expect(document.querySelector("#staff-refusal")?.hasAttribute("hidden")).toBe(true);
  expect(document.querySelector(".staff-card")).toBeNull();
  location.href = location.href.split("#")[0]!;
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(document.querySelector("h1")?.textContent).toBe("Staff");
  dispose();
  expect(cancel).toHaveBeenCalledWith(7);
});

test("signed records retain grant authority and revoked's dead end on the staff detail page", async () => {
  const runner = (seat: string) => ({ seat, machine: { repos: [], egress: "none" }, hasResumeArgv: true });
  const reading = { runners: [runner("cc/new"), runner("cc/live"), runner("cc/revoked"), runner("zz/blocked")], running: [], runs: [],
    records: [{ name: "signed", signed: true, founder: "julian", granted: ["nik", "cc/live", "cc/revoked"], revoked: ["cc/revoked"] }],
  };
  const location = { href: "http://127.0.0.1/r/staff.html?as=nik#cc/new" };
  mountStaff({ doc: document, location, fetcher: () => response(reading), every: () => 1 });
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")?.textContent).toBe("grant"));
  expect(document.querySelector(".staff-grant summary")?.textContent).toBe("grant…");
  const go = (seat: string) => { location.href = location.href.split("#")[0]! + "#" + seat; window.dispatchEvent(new HashChangeEvent("hashchange")); };
  go("cc/live");
  expect(document.querySelector(".staff-record-list")?.textContent).toBe("signedrevoke");
  go("cc/revoked");
  expect(document.querySelector(".staff-record-state")?.textContent).toBe("revoked");
  expect(document.querySelector(".staff-record-action")).toBeNull();
  go("zz/blocked");
  expect(document.querySelector(".staff-record-list")?.textContent).toBe("");
});

test("staff grant and revoke use one confirm door onto the butler's routes, exact irreversible copy, and retryable refusal", async () => {
  const runner = { seat: "cc/fresh", machine: { repos: [], egress: "none" }, hasResumeArgv: true };
  const record = (granted: readonly string[]) => ({
    runners: [runner], running: [], runs: [],
    records: [{ name: "signed", signed: true, founder: "julian", granted, revoked: [] }],
  });
  const refusalSentence = "revoke: the record changed before confirmation";
  let reading = record(["julian"]);
  // The page acts through the butler's grant and revoke ROUTES, never the MCP door: a plain JSON
  // body under the person's seat, a 200 receipt, or the door's sentence in `{error}` with a 403.
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    if ((init?.method ?? "GET") === "GET") return response(reading);
    if (String(url).endsWith("/records/grant")) {
      reading = record(["julian", "cc/fresh"]);
      return response({});
    }
    expect(String(url)).toMatch(/\/records\/revoke$/);
    return Promise.resolve({ ok: false, status: 403, headers: new Headers(), json: () => Promise.resolve({ error: refusalSentence }) } as Response);
  });
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/r/staff.html?as=julian#cc/fresh" },
    fetcher,
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")?.textContent).toBe("grant"));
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
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")?.textContent).toBe("revoke"));
  expect(fetcher).toHaveBeenCalledTimes(3);
  expect(String(fetcher.mock.calls[1]![0])).toBe("/.well-known/zettel/records/grant");
  expect(JSON.parse(fetcher.mock.calls[1]![1]!.body as string)).toEqual({ record: "signed", seat: "julian", grantee: "cc/fresh" });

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
  expect(String(fetcher.mock.calls[3]![0])).toBe("/.well-known/zettel/records/revoke");
  expect(JSON.parse(fetcher.mock.calls[3]![1]!.body as string)).toEqual({ record: "signed", seat: "julian", target: "cc/fresh" });

  (document.querySelector(".staff-confirm-action") as HTMLButtonElement).click();
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(5));
  await vi.waitFor(() => expect((document.querySelector(".staff-confirm-action") as HTMLButtonElement).disabled).toBe(false));
  expect(document.getElementById("staff-refusal")?.textContent).toBe(refusalSentence);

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
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));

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
    location: { href: "http://127.0.0.1/r/staff.html?as=julian#cc/fresh" },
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
  expect(document.querySelector<HTMLDetailsElement>(".staff-grant")?.open).toBe(true);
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

test("an empty staff reading says nobody works here, and offers the door", async () => {
  mountStaff({
    doc: document,
    location: { href: "http://127.0.0.1/notes/staff.html?as=julian" },
    fetcher: () => response({ runners: [], running: [], runs: [], records: [] }),
    every: () => 1,
  });
  await vi.waitFor(() => expect(document.querySelector(".staff-empty")?.textContent).toBe(
    "Nobody works here yet.",
  ));
  expect(document.getElementById("staff-count")).toBeNull();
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
  // "Hire someone" LEFT this list on 2026-09-13 because it was built (row 115), and that is the
  // only way a word may leave it. The rest stay: they name surfaces this page still does not have
  // ("Let go" is row 114's other half, "Summon" was retired in favour of naming someone in a
  // document) or copy that was retired as false ("the people behind the records").
  expect(sourceCode).not.toMatch(/\b(?:New agent|Stop|brief|notebook|Let go|Summon|people behind the records)\b/i);
  expect(staffJs).not.toMatch(/\b(?:localStorage|sessionStorage|indexedDB)\b/);
  // The page may OPEN a hire, and must never spell what it runs: the command line is composed by
  // the CLI from a fixed template, and row 130's law is that the trusted door owns it.
  expect(sourceCode).not.toMatch(/\bargv\b/i);
  expect(sourceCode).not.toMatch(/\b(?:awaiting response|your turn|action required|pending on you|you owe|blocked on you)\b/i);

  expect(staffHtml).toContain('<script type="module" src="./dist/staff.js"></script>');
  const preflight = staffHtml.indexOf('localStorage.getItem("newsprint:theme")');
  expect(preflight).toBeGreaterThan(-1);
  expect(preflight).toBeLessThan(staffHtml.indexOf('<link rel="stylesheet" href="./tokens.css">'));

  const css = readFileSync(resolve(shell, "staff.css"), "utf8");
  expect(css).not.toMatch(/\b\d+(?:\.\d+)?(?:ms|s)\b/);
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


test.each(["cc/fresh", "missing/seat"])("a direct hash opens or refuses the named seat %s", async seat => {
  mountStaff({ location: { href: `http://127.0.0.1/.staff/staff.html?as=julian#${encodeURIComponent(seat)}` },
    fetcher: () => response(snapshot), every: () => 1 });
  if (seat === "cc/fresh") {
    await vi.waitFor(() => expect(document.querySelector("h1")?.textContent).toBe("Cc"));
    expect(document.querySelector(".staff-seat")?.textContent).toBe(seat);
    expect(document.querySelector("#staff-crumb")?.textContent).toBe("Staff›Cc");
  } else {
    await vi.waitFor(() => expect(document.querySelector("h1")?.textContent).toBe(seat));
    expect(document.querySelector(".staff-availability")?.textContent).toContain("No runner is configured");
    expect(document.querySelector(".staff-card")).toBeNull();
  }
});

test("sealed revocation retains its exact irreversible confirmation", async () => {
  mountStaff({ location: { href: "http://127.0.0.1/.staff/staff.html?as=julian#cc/fresh" },
    fetcher: () => response({ ...snapshot, records: [{ name: "signed", signed: true, regime: "sealed",
      founder: "julian", granted: ["julian", "cc/fresh"], revoked: [] }] }), every: () => 1 });
  await vi.waitFor(() => expect(document.querySelector(".staff-record-action")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-record-action")!.click();
  expect(document.querySelector(".staff-confirm-body")?.textContent).toBe(
    "The revocation is a signed act in this record, written under your seat. cc/fresh can no longer answer here. Past history stays readable; future sealed writes close to this seat — and this seat name can never be granted on this document again.",
  );
});

// THE APP DRAWS ITS WINDOW CONTROLS OVER THIS PAGE, and this page was written before it had any:
// in Colophon the first crumb segment sat underneath the red, yellow and green buttons.
const mountAt = (host: string | null, hash = "") => {
  if (host === null) delete document.documentElement.dataset["host"];
  else document.documentElement.dataset["host"] = host;
  return mountStaff({
    doc: document,
    location: { href: `http://127.0.0.1/notes/staff.html?as=julian${hash}` },
    fetcher: vi.fn(() => response(snapshot)),
    every: () => 7, cancel: vi.fn(), now: () => Date.parse("2026-09-03T12:00:00Z"),
  });
};

test("in the app the masthead makes room for the window controls and can drag the window", async () => {
  mountAt("desktop");
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  expect(document.querySelector(".staff-masthead")?.getAttribute("data-tauri-drag-region")).toBe("deep");
  // The room itself is the stylesheet's, and it is the SAME 78px the zoom shell already reserves:
  // one number in two files is a drift waiting to happen, so this asserts they agree.
  const staffCss = readFileSync(resolve(shell, "staff.css"), "utf8");
  const zoomCss = readFileSync(resolve(shell, "zoom.css"), "utf8");
  expect(staffCss).toMatch(/html\[data-host="desktop"\] \.staff-masthead \{ padding-left: 78px; \}/);
  expect(zoomCss).toContain("padding-left: 78px;");
});

test("in a browser it stays a browser page: no drag region", async () => {
  mountAt(null);
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  expect(document.querySelector(".staff-masthead")?.getAttribute("data-tauri-drag-region")).toBeNull();
});

test("the machine line says what it is — a declaration, not a confinement", async () => {
  mountAt(null, `#${encodeURIComponent(snapshot.runners[0]!.seat)}`);
  await vi.waitFor(() => expect(document.querySelector(".staff-machine")).not.toBeNull());
  // `machine.egress` confines nothing (runners-config.ts says so in its own source); the runner entry's command line is
  // the boundary. "no internet" beside a staff's name would read as a guarantee this host has not
  // made, which is the false-copy class row 114 exists to retire.
  expect(document.querySelector(".staff-machine")?.textContent).toContain("declares no internet");
});

// ---- the hire door (row 115) ---------------------------------------------------------------

const hiring = {
  runners: [
    { kind: "claude", label: "Claude Code", installed: true, hireable: true },
    { kind: "codex", label: "Codex", installed: true, hireable: false, instead: "Codex runs as a hosted session (zettel attend)." },
  ],
};
const emptyShelf = { runners: [], running: [], runs: [], records: [], hiring };

const mountHiring = (body: unknown, hire?: Hire) => {
  const fetcher = vi.fn(() => response(body));
  mountStaff({
    doc: document, location: { href: "http://127.0.0.1/notes/staff.html?as=julian" }, fetcher,
    every: () => 7, cancel: vi.fn(), now: () => Date.parse("2026-09-03T12:00:00Z"),
    ...(hire === undefined ? {} : { hire }),
  });
  return fetcher;
};

test("an empty shelf offers a door instead of naming a config file to edit by hand", async () => {
  mountHiring(emptyShelf, null);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  expect(document.body.textContent).toContain("Nobody works here yet.");
  // The sentence this replaces named a file, a path and an environment variable, and left the
  // person to compose an absolute command line by hand.
  expect(document.body.textContent).not.toContain("runners.json");
  expect(document.body.textContent).not.toContain("XDG_CONFIG_HOME");
});

test("the door is offered beside an existing roster too, not only when nobody works here", async () => {
  mountHiring({ ...snapshot, hiring });
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  expect(document.querySelector(".staff-hire-open")).not.toBeNull();
});

test("a runner that is not installed is shown and refused, never silently omitted", async () => {
  mountHiring({ ...emptyShelf, hiring: { runners: [
    { kind: "claude", label: "Claude Code", installed: false, hireable: true },
    ...hiring.runners.slice(1),
  ] } }, null);
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-hire-runner")).toHaveLength(2));
  const labels = [...document.querySelectorAll(".staff-hire-runner")].map((el) => el.textContent);
  expect(labels[0]).toContain("not installed on this Mac");
  expect(labels[1]).toContain("hosted session");
  // "Nobody is listed" and "the tool is missing" are different problems with different fixes.
  expect([...document.querySelectorAll<HTMLInputElement>(".staff-hire-runner input")].every((r) => r.disabled)).toBe(true);
});

test("the permanent seat is shown before the act, not reported after it", async () => {
  mountHiring(emptyShelf, vi.fn());
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "The Archivist";
  field.dispatchEvent(new Event("input"));
  expect(document.querySelector(".staff-hire-seat")?.textContent)
    .toBe("Their seat will be the-archivist/claude, permanently.");
});

test("the act crosses the bridge with the name and the runner", async () => {
  const hire = vi.fn();
  mountHiring(emptyShelf, hire);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "Archivist";
  field.dispatchEvent(new Event("input"));
  document.querySelector<HTMLButtonElement>(".staff-hire-act")!.click();
  expect(hire).toHaveBeenCalledWith("Archivist", "claude");
});

test("a nameless hire cannot be performed", async () => {
  const hire = vi.fn();
  mountHiring(emptyShelf, hire);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  expect(document.querySelector<HTMLButtonElement>(".staff-hire-act")!.disabled).toBe(true);
  document.querySelector<HTMLButtonElement>(".staff-hire-act")!.click();
  expect(hire).not.toHaveBeenCalled();
});

// A browser has no trusted door. A control that looks live and does nothing is worse than one
// that says why it cannot act and names what does.
test("in a browser the act points to the native app", async () => {
  mountHiring(emptyShelf, null);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "Archivist";
  field.dispatchEvent(new Event("input"));
  expect(document.querySelector<HTMLButtonElement>(".staff-hire-act")!.disabled).toBe(true);
  expect(document.querySelector(".staff-hire-note")?.textContent).toContain("Colophon app");
});

// An older host sends no hiring offer. The page must say what is missing rather than draw a door
// that cannot open, and must not blank the roster over a field it does not have.
test("a host too old to offer hiring says so, and the roster still renders", async () => {
  mountHiring(snapshot);
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  expect(document.querySelector(".staff-hire-open")).toBeNull();
  expect(document.querySelector(".staff-hire-unavailable")?.textContent).toContain("Update Colophon");
});

test("the panel keeps what was typed when the roster repaints underneath it", async () => {
  const hire = vi.fn();
  mountHiring(emptyShelf, hire);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "Half typed na";
  field.dispatchEvent(new Event("input"));

  // A repaint happens whenever the reading changes — an unrelated staff finishing a run is enough.
  window.dispatchEvent(new CustomEvent("colophon:hire-refused", { detail: { reason: "x" } }));
  const again = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  expect(again.value).toBe("Half typed na");
  expect(document.querySelector<HTMLElement>(".staff-hire-panel")!.hidden).toBe(false);
});

test("a refusal from the trusted door is shown on the page, in its own words", async () => {
  mountHiring(emptyShelf, vi.fn());
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  window.dispatchEvent(new CustomEvent("colophon:hire-refused",
    { detail: { reason: "archivist/claude already works here — pick another name." } }));
  expect(document.querySelector(".staff-hire-note")?.textContent)
    .toBe("archivist/claude already works here — pick another name.");
});

test("a completed hire closes the panel instead of leaving it saying Hiring…", async () => {
  const hire = vi.fn();
  mountHiring(emptyShelf, hire);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "Archivist";
  field.dispatchEvent(new Event("input"));
  document.querySelector<HTMLButtonElement>(".staff-hire-act")!.click();
  expect(document.querySelector(".staff-hire-note")?.textContent).toContain("Hiring Archivist…");

  window.dispatchEvent(new CustomEvent("colophon:hired", { detail: { name: "Archivist" } }));
  await vi.waitFor(() => expect(document.querySelector<HTMLElement>(".staff-hire-panel")!.hidden).toBe(true));
  expect(document.querySelector(".staff-hire-note")?.textContent).toBe("");
});

// ---- the account a staff answers from (2026-09-14) --------------------------------------------

const accounts = [
  { label: "default", dir: "/Users/someone/.claude", default: true },
  { label: "work", dir: "/Users/someone/.claude-work", default: false },
];

test("with more than one account on this Mac, the hire door offers them with the default preselected", async () => {
  mountHiring({ ...emptyShelf, hiring: { ...hiring, accounts } }, vi.fn());
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const select = document.querySelector<HTMLSelectElement>(".staff-hire-account")!;
  expect(select).not.toBeNull();
  expect([...select.options].map((o) => o.textContent)).toEqual(["default", "work"]);
  expect(select.value).toBe("default");
});

test("with one account there is nothing to choose, so no account control is drawn", async () => {
  mountHiring({ ...emptyShelf, hiring: { ...hiring, accounts: accounts.slice(0, 1) } }, vi.fn());
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  expect(document.querySelector(".staff-hire-account")).toBeNull();
});

test("the chosen account crosses the bridge with the name and the runner", async () => {
  const hire = vi.fn();
  mountHiring({ ...emptyShelf, hiring: { ...hiring, accounts } }, hire);
  await vi.waitFor(() => expect(document.querySelector(".staff-hire-open")).not.toBeNull());
  document.querySelector<HTMLButtonElement>(".staff-hire-open")!.click();
  const field = document.querySelector<HTMLInputElement>(".staff-hire-name")!;
  field.value = "Editor";
  field.dispatchEvent(new Event("input"));
  const select = document.querySelector<HTMLSelectElement>(".staff-hire-account")!;
  select.value = "work";
  select.dispatchEvent(new Event("change"));
  document.querySelector<HTMLButtonElement>(".staff-hire-act")!.click();
  expect(hire).toHaveBeenCalledWith("Editor", "claude", "work");
});

test("a staff row says which account it answers from when it is not the default", async () => {
  const runner = (seat: string, account?: string) =>
    ({ seat, machine: { repos: [], egress: "none" }, hasResumeArgv: true, ...(account === undefined ? {} : { account }) });
  mountHiring({ ...emptyShelf, runners: [runner("editor/claude", "work"), runner("archivist/claude")] });
  await vi.waitFor(() => expect(document.querySelectorAll(".staff-row")).toHaveLength(2));
  const rows = [...document.querySelectorAll(".staff-row")].map((el) => el.textContent ?? "");
  expect(rows[0]).toContain("answers from: work");
  expect(rows[1]).not.toContain("answers from");
});


test("an absent seat offers exact-seat hiring, reconnect status, and a return to ask here", async () => {
  const hire = vi.fn();
  const askHere = vi.fn();
  let availability = [{ seat: "cc/perf", available: false, lastListening: 1_700_000_000_000 }];
  const view = mountStaffView({
    list: document.getElementById("staff-list")!, refusal: document.getElementById("staff-refusal")!,
    viewer: "julian", selectedSeat: () => "cc/perf", hrefForSeat: seat => `#${seat}`, setTrail: vi.fn(),
    availability: () => availability, askHere, hire,
    fetcher: () => response({ runners: [], running: [], runs: [], records: [],
      hiring: { runners: [{ kind: "claude", label: "Claude Code", installed: true, hireable: true }] } }),
    every: () => 1, cancel: () => {},
  });
  disposals.push(view.destroy);
  await vi.waitFor(() => expect(document.querySelector(".staff-availability")?.textContent).toContain("Away · last listening"));
  const open = document.querySelector<HTMLButtonElement>(".staff-hire-open")!;
  expect(open.textContent).toBe("Staff this seat");
  open.click();
  expect(document.querySelector<HTMLInputElement>(".staff-hire-name")!.readOnly).toBe(true);
  expect(document.querySelector(".staff-hire-seat")!.textContent).toBe("Their seat stays cc/perf.");
  document.querySelector<HTMLButtonElement>(".staff-hire-act")!.click();
  expect(hire).toHaveBeenCalledWith("cc/perf", "claude", undefined, "cc/perf");
  document.querySelector<HTMLButtonElement>(".staff-ask-here")!.click();
  expect(askHere).toHaveBeenCalledWith();
  availability = [{ ...availability[0]!, available: true }];
  view.render();
  expect(document.querySelector(".staff-availability")?.textContent).toBe("cc/perf is available.");
  expect(document.body.textContent).not.toContain("zettel staff hire");
});


test("the native hire request carries the exact seat and availability rejects malformed frames", () => {
  const invoke = vi.fn();
  const win = { document: { documentElement: { dataset: { host: "desktop" } } }, __TAURI__: { core: { invoke } } } as unknown as Window;
  desktopHire(win)!("Advisor", "claude", "work", "cc/perf");
  expect(invoke).toHaveBeenCalledWith("request_hire", { name: "Advisor", runner: "claude", account: "work", seat: "cc/perf" });
  expect(parseAvailability('[{"seat":"cc/perf","available":false,"lastListening":123}]')).toEqual([
    { seat: "cc/perf", available: false, lastListening: 123 },
  ]);
  for (const malformed of ["null", "{}", "[null]", '[{"seat":"cc/perf","available":"yes"}]', '[{"seat":"cc/perf","available":false,"lastListening":1e999}]']) {
    expect(parseAvailability(malformed)).toBeNull();
  }
});
