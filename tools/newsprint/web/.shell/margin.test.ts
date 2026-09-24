// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Editor } from "@zettel/editor";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  apply, createAllocator, doc, marker, pid, spliceAt, text, tx,
  type Allocator, type Doc, type Op, type Transaction,
} from "@zettel/model";
import {
  buildComment, buildRecordThread, buildReplyRich, buildResolve, buildRetractThread, mentionedSeats, readThreads,
  type ReplyInputBlock,
} from "@zettel/marginalia";
import * as marginalia from "@zettel/marginalia";
import * as unanswered from "../../../zettel-cli/src/unanswered.ts";
import { afterEach, beforeAll, beforeEach, expect, test, vi } from "vitest";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { resetSurfaceRegistry } from "../surfaces.ts";
import { classFor } from "../thread-class.ts";
import {
  animateMarginChange,
  bindMarginClaims,
  clusterMarginRows,
  MARGIN_REFLOW_MS,
  MARGIN_REVEAL_MS,
  MARGIN_STATE_MS,
  marginCommentCallback,
  openMarginThreads,
  positionMarginAnchors,
  resetMarginStaff,
  setMarginWorking,
  solveMarginRows,
  withShellMargin,
} from "./margin.ts";
import { withShellToolbar } from "./toolbar.ts";

const source = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/margin.ts"), "utf8");
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/margin.css"), "utf8");
// End-marker is the FULL declaration, not a prefix: `indexOf("const choose")` matched the
// first `const choose*` in the file, so adding `chooseOption` above silently inverted this
// slice and the gate began reading the wrong region.
const mentionSource = source.slice(source.indexOf("const mentionOptions"), source.indexOf("const choose = (seat: string)"));
const paragraph = (value: string): ReplyInputBlock => ({ kind: "paragraph", text: value, spans: [] });
const BASE = doc(
  marker(pid("seed", 0), "paragraph"),
  text(pid("seed", 1), "Alpha passage. Beta passage. Gamma passage. Delta passage. Epsilon passage."),
);

test("margin motion reveals new content and moves stable rows from their previous seats", () => {
  const host = document.createElement("aside");
  const old = document.createElement("div");
  old.dataset["marginMotionKey"] = "stable";
  old.getBoundingClientRect = () => ({ left: 10, top: 20, width: 100, height: 34 } as DOMRect);
  host.append(old);
  const moved = document.createElement("div");
  moved.dataset["marginMotionKey"] = "stable";
  moved.getBoundingClientRect = () => ({ left: 10, top: 80, width: 100, height: 34 } as DOMRect);
  const entered = document.createElement("div");
  entered.dataset["marginMotionKey"] = "new";
  entered.getBoundingClientRect = () => ({ left: 10, top: 40, width: 100, height: 34 } as DOMRect);
  const state = document.createElement("div");
  state.dataset["marginMotionKey"] = "state";
  state.dataset["marginMotionState"] = "";
  state.getBoundingClientRect = () => ({ left: 10, top: 120, width: 100, height: 34 } as DOMRect);
  const movedAnimation = vi.fn();
  const enteredAnimation = vi.fn();
  const stateAnimation = vi.fn();
  moved.animate = movedAnimation;
  entered.animate = enteredAnimation;
  state.animate = stateAnimation;

  animateMarginChange(host, () => host.replaceChildren(moved, entered, state), false);

  expect(movedAnimation).toHaveBeenCalledWith(
    [{ transform: "translate(0px, -60px)" }, { transform: "translate(0, 0)" }],
    { duration: MARGIN_REFLOW_MS, easing: "cubic-bezier(.2,.8,.2,1)" },
  );
  expect(enteredAnimation).toHaveBeenCalledWith(
    [{ opacity: 0, transform: "translateY(-4px)" }, { opacity: 1, transform: "translateY(0)" }],
    { duration: MARGIN_REVEAL_MS, easing: "cubic-bezier(.2,.8,.2,1)" },
  );
  expect(stateAnimation).toHaveBeenCalledWith(
    [{ opacity: 0 }, { opacity: 1 }],
    { duration: MARGIN_STATE_MS, easing: "cubic-bezier(.2,.8,.2,1)" },
  );
  movedAnimation.mockClear();
  animateMarginChange(host, () => undefined, true);
  expect(movedAnimation).not.toHaveBeenCalled();
});

beforeAll(() => registerCommentIsland());
beforeEach(() => history.replaceState({}, "", "/r/?as=reader"));

const staffReading = (
  runners: readonly string[],
  record: Record<string, unknown> = { name: "r", signed: false },
) => ({ runners: runners.map((seat) => ({ seat })), running: [], runs: [], records: [record] });

const addThread = (
  current: Doc,
  alloc: Allocator,
  scope: "record" | "anchored",
  body: readonly ReplyInputBlock[],
  from = 1,
  to = 6,
): { readonly doc: Doc; readonly handle: string } => {
  const opened = scope === "record"
    ? buildRecordThread(current, alloc.agent, alloc)
    : buildComment(current, alloc.agent, alloc, from, to);
  const filed = apply(current, opened.txn);
  return {
    doc: apply(filed, buildReplyRich(filed, alloc.agent, alloc, opened.handle, body)),
    handle: opened.handle,
  };
};

interface FakeMount {
  editor: Editor;
  readonly commits: Transaction[];
  failDispatch: boolean;
}

const fakeMount = (initial: Doc, agent: string, callbacks: Parameters<EditorMount>[2]): FakeMount => {
  let current = initial;
  const listeners = new Set<() => void>();
  const commits: Transaction[] = [];
  const mounted: FakeMount = { editor: null as unknown as Editor, commits, failDispatch: false };
  mounted.editor = {
    agent,
    get doc() { return current; },
    dispatchRoot(ops: Op | readonly Op[]) {
      if (mounted.failDispatch) throw new Error("the post door refused");
      const committed = tx({ origin: "test", agent }, ...(Array.isArray(ops) ? ops : [ops]));
      current = apply(current, committed);
      commits.push(committed);
      callbacks.onCommit(committed, { origin: "dispatch" });
      for (const listener of [...listeners]) listener();
    },
    subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
    selectionOffsets: () => ({ from: 1, to: 6 }),
    bold: vi.fn(),
    destroy: vi.fn(),
  } as unknown as Editor;
  return mounted;
};

const scene = (initial: Doc = BASE, toolbar = false, alloc: Allocator = createAllocator("reader", 1_000)) => {
  document.body.innerHTML = '<main id="document-region"><div id="editor"></div><aside id="margin" tabindex="0"></aside></main>';
  const refusals: (string | undefined)[] = [];
  let fake: FakeMount | null = null;
  const create = vi.fn((_session: EditorMountSession): EditorMount => (record, _host, callbacks) => {
    fake = fakeMount(record, "reader", callbacks);
    return fake.editor;
  });
  const adapter = toolbar
    ? withShellToolbar(withShellMargin(create), marginCommentCallback)
    : withShellMargin(create);
  const mounted = adapter({ agent: "reader", alloc, shelf: () => null })(
    initial,
    document.getElementById("editor")!,
    { onCommit: vi.fn(), onPassageArrival: vi.fn(), onRefusal: (reason) => refusals.push(reason) },
  );
  return {
    mounted,
    margin: document.getElementById("margin")!,
    editorHost: document.getElementById("editor")!,
    get fake(): FakeMount { return fake!; },
    refusals,
  };
};

const input = (element: HTMLTextAreaElement, value: string): void => {
  element.value = value;
  element.setSelectionRange(value.length, value.length);
  element.dispatchEvent(new Event("input", { bubbles: true }));
};

const openReply = (margin: HTMLElement): HTMLTextAreaElement => {
  (margin.querySelector(".margin-reply-door") as HTMLButtonElement).click();
  return margin.querySelector(".margin-reply-input") as HTMLTextAreaElement;
};

const submit = (form: HTMLFormElement): void => {
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
};

afterEach(() => {
  resetMarginStaff();
  document.body.replaceChildren();
  resetSurfaceRegistry();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("the @ menu joins fresh staff runners to in-document humans by seat and promises only what it knows", async () => {
  let current = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("human testimony")]).doc;
  current = addThread(current, createAllocator("agent/ghost", 200), "record", [paragraph("old agent testimony")]).doc;
  current = addThread(current, createAllocator("runner/overlap", 300), "record", [paragraph("runner testimony")]).doc;
  const fetcher = vi.fn(async () => ({
    ok: true,
    json: async () => staffReading(["runner/only", "runner/overlap"]),
  } as Response));
  vi.stubGlobal("fetch", fetcher);

  const mounted = scene(current);
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@");

  await vi.waitFor(() => expect([...mounted.margin.querySelectorAll(".margin-mention-option")]
    .some((option) => option.textContent?.includes("runner/only"))).toBe(true));
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher).toHaveBeenCalledWith("/.well-known/zettel/staff", { method: "GET" });
  const options = [...mounted.margin.querySelectorAll<HTMLElement>(".margin-mention-option")];
  const rows = new Map(options.map((option) => [
    option.querySelector(".margin-mention-seat")?.textContent,
    option.querySelector(".margin-mention-promise")?.textContent,
  ]));
  expect(rows.get("runner/only")).toBe("answers in minutes");
  expect(rows.get("runner/overlap")).toBe("answers in minutes");
  expect(rows.get("zoe")).toBe("sees it next time they read");
  expect(rows.has("agent/ghost")).toBe(false);
  expect(options.find((option) => option.textContent?.includes("runner/only"))?.getAttribute("aria-label"))
    .toBe("runner/only — answers in minutes");
  expect(options.every((option) => option.getAttribute("role") === "option")).toBe(true);
  expect(mounted.margin.querySelector(".margin-mention-menu")?.getAttribute("role")).toBe("listbox");

  input(compose, "@over");
  expect(mounted.margin.querySelectorAll(".margin-mention-option")).toHaveLength(1);
  expect(fetcher).toHaveBeenCalledTimes(1);
  const escapedPast = vi.fn();
  mounted.margin.addEventListener("keydown", escapedPast);
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();
  expect(compose.value).toBe("@over");
  expect(mounted.margin.querySelector(".margin-compose-input")).toBe(compose);
  expect(escapedPast).not.toHaveBeenCalled();
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  const composeDoor = mounted.margin.querySelector<HTMLElement>(".margin-compose-door")!;
  expect(document.activeElement).toBe(composeDoor);
  expect(escapedPast).not.toHaveBeenCalled();
  composeDoor.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(escapedPast).not.toHaveBeenCalled();
  composeDoor.click();
  const restored = mounted.margin.querySelector<HTMLTextAreaElement>(".margin-compose-input")!;
  expect(restored.value).toBe("@over");
  expect(restored.selectionStart).toBe(restored.value.length);
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.fake.editor.dispatchRoot(buildRecordThread(
    mounted.fake.editor.doc, "peer", createAllocator("peer", 900),
  ).txn.ops);
  expect(mounted.fake.commits).toHaveLength(1);
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();
  mounted.mounted.destroy();
});

test("document and reply composers dismiss to clean presentation while preserving authored drafts", () => {
  const threaded = addThread(BASE, createAllocator("cc/asker", 100), "record", [paragraph("Opening")]);
  const mounted = scene(threaded.doc);

  const composeDoor = mounted.margin.querySelector<HTMLElement>(".margin-compose-door")!;
  composeDoor.click();
  let compose = mounted.margin.querySelector<HTMLTextAreaElement>(".margin-compose-input")!;
  input(compose, "Document draft");
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(mounted.margin.querySelector(".margin-compose-input")).toBeNull();
  expect(document.activeElement).toBe(mounted.margin.querySelector(".margin-compose-door"));
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  compose = mounted.margin.querySelector<HTMLTextAreaElement>(".margin-compose-input")!;
  expect(compose.value).toBe("Document draft");
  expect(compose.selectionStart).toBe(compose.value.length);
  (mounted.margin.querySelector(".margin-compose-form .margin-cancel") as HTMLElement).click();
  expect(document.activeElement).toBe(mounted.margin.querySelector(".margin-compose-door"));

  openMarginThreads([threaded.handle]);
  let reply = openReply(mounted.margin);
  input(reply, "Reply draft");
  reply.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  let replyDoor = mounted.margin.querySelector<HTMLButtonElement>(".margin-reply-door")!;
  expect(document.activeElement).toBe(replyDoor);
  expect(replyDoor.getAttribute("aria-label")).toBe("Reply to this conversation");
  replyDoor.click();
  reply = mounted.margin.querySelector<HTMLTextAreaElement>(".margin-reply-input")!;
  expect(reply.value).toBe("Reply draft");
  expect(reply.selectionStart).toBe(reply.value.length);
  (mounted.margin.querySelector(".margin-reply-form .margin-cancel") as HTMLElement).click();
  replyDoor = mounted.margin.querySelector<HTMLButtonElement>(".margin-reply-door")!;
  expect(document.activeElement).toBe(replyDoor);
  replyDoor.click();
  expect(mounted.margin.querySelector<HTMLTextAreaElement>(".margin-reply-input")?.value).toBe("Reply draft");
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("a pending prime paints record seats, then one staff answer survives a record remount", async () => {
  const current = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("human testimony")]).doc;
  let answer: ((response: Response) => void) | undefined;
  const fetcher = vi.fn(() => new Promise<Response>((resolve) => { answer = resolve; }));
  vi.stubGlobal("fetch", fetcher);
  // window.setInterval returns a number in the DOM lib, but this tsconfig's `types: ["node"]`
  // also brings in the Node ambient global whose setInterval returns NodeJS.Timeout -- the two
  // globals merge and `vi.spyOn` picks up the wider signature. The cast reflects the real DOM
  // return type as it is genuinely used everywhere else in this file (a bare number id).
  const interval = vi.spyOn(window, "setInterval").mockReturnValue(7 as unknown as ReturnType<typeof window.setInterval>);

  const first = scene(current);
  (first.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const inputOne = first.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(inputOne, "@");
  expect(first.margin.textContent).toContain("zoe");
  expect(first.margin.textContent).toContain("sees it next time they read");
  document.dispatchEvent(new Event("visibilitychange"));
  expect(fetcher).toHaveBeenCalledOnce();

  answer!(new Response(JSON.stringify(staffReading(["runner/fresh"])), {
    status: 200, headers: { "content-type": "application/json", etag: '"staff"' },
  }));
  await vi.waitFor(() => expect(first.margin.textContent).toContain("runner/fresh"));
  first.mounted.destroy();

  const second = scene(current);
  (second.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  input(second.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement, "@");
  expect(second.margin.textContent).toContain("runner/fresh");
  expect(fetcher).toHaveBeenCalledOnce();
  expect(interval).toHaveBeenCalledOnce();
  second.mounted.destroy();
});

test("staff primes once, menus read it synchronously, and visible revalidation is conditional", async () => {
  const current = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("human testimony")]).doc;
  const fetcher = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify(staffReading(["runner/fresh"])), {
      status: 200, headers: { "content-type": "application/json", etag: '"staff"' },
    }))
    .mockResolvedValueOnce(new Response(null, { status: 304, headers: { etag: '"staff"' } }));
  vi.stubGlobal("fetch", fetcher);
  let tick: (() => void) | undefined;
  vi.spyOn(window, "setInterval").mockImplementation(((callback: () => void) => {
    tick = callback;
    return 7;
  }) as typeof window.setInterval);
  const mounted = scene(current);
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@");
  await vi.waitFor(() => expect(mounted.margin.textContent).toContain("runner/fresh"));
  expect(fetcher).toHaveBeenCalledTimes(1);
  const option = mounted.margin.querySelector(".margin-mention-option");

  Object.defineProperty(document, "hidden", { configurable: true, value: true });
  tick?.();
  await Promise.resolve();
  expect(fetcher).toHaveBeenCalledTimes(1);
  Object.defineProperty(document, "hidden", { configurable: true, value: false });
  document.dispatchEvent(new Event("visibilitychange"));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(fetcher).toHaveBeenLastCalledWith("/.well-known/zettel/staff", {
    method: "GET", headers: { "If-None-Match": '"staff"' },
  });
  expect(mounted.margin.querySelector(".margin-mention-option")).toBe(option);
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("signed runner promises follow live grant, grantable absence, rank, and revocation", async () => {
  const signed = {
    name: "r",
    signed: true,
    founder: "julian",
    granted: ["reader", "runner/live", "runner/revoked"],
    revoked: ["runner/revoked"],
  };
  const runners = ["cc/needed", "runner/live", "runner/revoked", "zz/blocked"];
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => staffReading(runners, signed) } as Response)));
  let mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  let compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@");
  await vi.waitFor(() => expect(mounted.margin.querySelectorAll(".margin-mention-option")).toHaveLength(3));
  const rows = new Map([...mounted.margin.querySelectorAll<HTMLElement>(".margin-mention-option")].map((option) => [
    option.querySelector(".margin-mention-seat")?.textContent,
    option.querySelector(".margin-mention-promise")?.textContent,
  ]));
  expect(rows).toEqual(new Map([
    ["cc/needed", "not yet granted on this document"],
    ["runner/live", "answers in minutes"],
    ["seed", "sees it next time they read"],
  ]));
  expect(mounted.margin.textContent).not.toContain("runner/revoked");
  expect(mounted.margin.textContent).not.toContain("zz/blocked");
  expect(mentionSource).toContain('"not yet granted on this document"');
  expect(mentionSource).not.toMatch(/awaiting grant|grant pending|needs permission/iu);
  mounted.mounted.destroy();

  resetMarginStaff();
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => staffReading(runners, { ...signed, granted: ["runner/live", "runner/revoked"] }),
  } as Response)));
  mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@");
  await vi.waitFor(() => expect(mounted.margin.querySelectorAll(".margin-mention-option")).toHaveLength(2));
  expect(mounted.margin.textContent).toContain("runner/live");
  expect(mounted.margin.textContent).not.toContain("cc/needed");
  mounted.mounted.destroy();
});

test.each(["compose", "reply"])("%s: bare @ leaves Enter/Tab alone until an arrow activates a row", async (kind) => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => staffReading(["runner/alpha", "runner/beta"]) } as Response)));
  const seeded = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("hello")]);
  const mounted = scene(seeded.doc);
  if (kind === "compose") (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  else { openMarginThreads([seeded.handle]); openReply(mounted.margin); }
  const field = mounted.margin.querySelector("textarea")!;
  input(field, "@");
  await vi.waitFor(() => expect(mounted.margin.querySelectorAll(".margin-mention-option")).toHaveLength(4));
  expect(mounted.margin.querySelector('[aria-selected="true"]')).toBeNull();
  expect(field.hasAttribute("aria-activedescendant")).toBe(false);
  for (const value of ["@", "@alpha"]) for (const key of ["Enter", "Tab"]) {
    input(field, value);
    field.setSelectionRange(1, 1);
    field.dispatchEvent(new Event("selectionchange"));
    expect(mounted.margin.querySelector('[aria-selected="true"]')).toBeNull();
    expect(field.hasAttribute("aria-activedescendant")).toBe(false);
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    expect(event.defaultPrevented).toBe(false);
    expect(field.value).toBe(value);
  }
  input(field, "@");
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true }));
  expect(mounted.margin.querySelector('[aria-selected="true"]')?.textContent).toContain("zoe");
  input(field, "@");
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true }));
  field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  expect(field.value).toBe("@runner/alpha ");
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test.each(["compose", "reply"])("%s: selection only inserts; Send grants in mention order before dispatch", async (kind) => {
  const signed = { name: "r", signed: true, founder: "reader", granted: ["reader"], revoked: [] };
  const calls: string[] = [];
  const fetcher = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const href = String(url);
    if (href.endsWith("/staff")) {
      calls.push("staff");
      return { ok: true, json: async () => staffReading(["runner/alpha", "runner/beta"], signed) } as Response;
    }
    if (href.endsWith("/records/grant")) {
      // The page grants through the butler's own route, never the MCP door: a plain JSON body,
      // no tools/call envelope, and the person's seat as the granter.
      expect(init!.method).toBe("POST");
      const asked = JSON.parse(init!.body as string);
      expect(asked).toMatchObject({ record: "r", seat: "reader" });
      calls.push(asked.grantee);
      return { ok: true, status: 200, json: async () => ({ granted: asked.grantee, by: "reader" }) } as Response;
    }
    calls.push("counters");
    return { ok: true, json: async () => ({ txns: [{ name: "reader.1200.json" }] }) } as Response;
  });
  vi.stubGlobal("fetch", fetcher);
  const baseAlloc = createAllocator("reader", 1000);
  const observe = vi.fn(baseAlloc.observe);
  const seeded = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("hello")]);
  const mounted = scene(seeded.doc, false, { ...baseAlloc, observe });
  mounted.fake.editor.subscribe(() => calls.push("send"));
  if (kind === "compose") (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  else { openMarginThreads([seeded.handle]); openReply(mounted.margin); }
  const field = mounted.margin.querySelector("textarea")!;
  for (const name of ["beta", "alpha"]) {
    input(field, field.value + `@${name}`);
    await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
    (mounted.margin.querySelector(".margin-mention-option") as HTMLElement).click();
  }
  expect(field.value).toBe("@runner/beta @runner/alpha ");
  expect(calls).toEqual(["staff"]);
  expect(mounted.fake.commits).toHaveLength(0);
  expect(mounted.margin.querySelector('[role="dialog"]')).toBeNull();
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-grant-note")?.textContent).toBe(
    "runner/beta and runner/alpha are not yet granted on this document. Sending grants them — a signed act under your seat, revocable from the staff page.",
  ));
  const form = field.closest("form")!;
  expect(form.classList.contains("has-pending-grant")).toBe(true);
  const send = form.querySelector<HTMLElement>(".margin-send, .margin-reply")!;
  expect(send.textContent).toBe("Grant and send");
  send.click();
  form.requestSubmit(); // A second submit during the grant must not post twice.
  await vi.waitFor(() => expect(mounted.fake.commits).toHaveLength(1));
  expect(calls).toEqual(["staff", "runner/beta", "runner/alpha", "staff", "counters", "send"]);
  expect(observe).toHaveBeenCalledWith({ agent: "reader", counter: 1200 });
  expect(mentionedSeats(mounted.fake.commits[0])).toEqual(["runner/beta", "runner/alpha"]);
  mounted.mounted.destroy();
});

test("deleting a selected mention removes its note, dress and grant; cancel preserves chosen ranges", async () => {
  const fetcher = vi.fn(async () => ({ ok: true, json: async () => staffReading(["runner/needed"], {
    name: "r", signed: true, founder: "reader", granted: ["reader"], revoked: [],
  }) } as Response));
  vi.stubGlobal("fetch", fetcher);
  const mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  let field = mounted.margin.querySelector("textarea")!;
  input(field, "Keep @needed");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  (mounted.margin.querySelector(".margin-mention-option") as HTMLElement).click();
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-grant-note")?.textContent).toBe(
    "runner/needed is not yet granted on this document. Sending grants them — a signed act under your seat, revocable from the staff page.",
  ));
  (mounted.margin.querySelector(".margin-cancel") as HTMLElement).click();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  field = mounted.margin.querySelector("textarea")!;
  expect(field.value).toBe("Keep @runner/needed ");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-grant-note")).not.toBeNull());
  input(field, "Keep ");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-grant-note")).toBeNull());
  expect(field.closest("form")!.classList.contains("has-pending-grant")).toBe(false);
  const send = mounted.margin.querySelector<HTMLElement>(".margin-send")!;
  expect(send.textContent).toBe("Send");
  send.click();
  expect(mounted.fake.commits).toHaveLength(1);
  expect(mentionedSeats(mounted.fake.commits[0])).toEqual([]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  mounted.mounted.destroy();
});

test.each(["compose", "reply"])("%s: grant refusal preserves inserted text and enables retry", async (kind) => {
  const refusal = "grant: the record changed before sending";
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => String(url).endsWith("/staff")
    ? ({ ok: true, json: async () => staffReading(["runner/needed"], {
      name: "r", signed: true, founder: "reader", granted: ["reader"], revoked: [],
    }) } as Response)
    : ({ ok: false, status: 403, json: async () => ({ error: refusal }) } as Response)));
  const seeded = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("hello")]);
  const mounted = scene(seeded.doc);
  if (kind === "compose") (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  else { openMarginThreads([seeded.handle]); openReply(mounted.margin); }
  const field = mounted.margin.querySelector("textarea")!;
  input(field, "Keep @needed");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  (mounted.margin.querySelector(".margin-mention-option") as HTMLElement).click();
  const send = field.closest("form")!.querySelector<HTMLElement>(".margin-send, .margin-reply")!;
  send.click();
  await vi.waitFor(() => expect(mounted.refusals.at(-1)).toBe(refusal));
  expect(field.value).toBe("Keep @runner/needed ");
  expect(send.getAttribute("aria-disabled")).not.toBe("true");
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("post-grant counter read failure preserves the draft and retries the read before send", async () => {
  let granted = false;
  let failCounters = true;
  const calls: string[] = [];
  vi.stubGlobal("fetch", vi.fn(async (url: string | URL | Request) => {
    const href = String(url);
    calls.push(href);
    if (href.endsWith("/staff")) return { ok: true, json: async () => staffReading(["runner/needed"], {
      name: "r", signed: true, founder: "reader", granted: granted ? ["reader", "runner/needed"] : ["reader"], revoked: [],
    }) } as Response;
    if (href.endsWith("/records/grant")) {
      granted = true;
      return { ok: true, status: 200, json: async () => ({ granted: "runner/needed", by: "reader" }) } as Response;
    }
    return { ok: !failCounters, status: 500, json: async () => ({ txns: [] }) } as Response;
  }));
  const mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  const field = mounted.margin.querySelector("textarea")!;
  input(field, "Keep @needed");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  (mounted.margin.querySelector(".margin-mention-option") as HTMLElement).click();
  const send = mounted.margin.querySelector<HTMLElement>(".margin-send")!;
  send.click();
  await vi.waitFor(() => expect(mounted.refusals.at(-1)).toBe("/r/txns answered 500"));
  expect(field.value).toBe("Keep @runner/needed ");
  expect(mounted.fake.commits).toHaveLength(0);
  failCounters = false;
  send.click();
  await vi.waitFor(() => expect(mounted.fake.commits).toHaveLength(1));
  expect(calls.filter((url) => url.endsWith("/records/grant"))).toHaveLength(1);
  expect(calls.filter((url) => url.endsWith("/mcp"))).toHaveLength(0);
  expect(calls.filter((url) => url.endsWith("/txns"))).toHaveLength(2);
  mounted.mounted.destroy();
});

test("the native textarea menu chooses by keyboard or pointer and dismisses without changing text", async () => {
  const seeded = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("hello")]);
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => staffReading(["runner/alpha", "runner/beta"]),
  } as Response)));
  const mounted = scene(seeded.doc);

  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  const replace = vi.spyOn(compose, "setRangeText");
  input(compose, "Ask @runner/");
  await vi.waitFor(() => expect(mounted.margin.querySelectorAll(".margin-mention-option")).toHaveLength(2));
  expect(compose.getAttribute("role")).toBe("combobox");
  expect(compose.getAttribute("aria-haspopup")).toBe("listbox");
  expect(compose.getAttribute("aria-controls")).toBe("margin-compose-mention-menu");
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowUp", bubbles: true, cancelable: true }));
  expect(mounted.margin.querySelector("[role='option'][aria-selected='true']")?.textContent).toContain("runner/beta");
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  expect(replace).toHaveBeenCalledWith("@runner/beta ", 4, 12, "end");
  expect(compose.value).toBe("Ask @runner/beta ");
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();

  openMarginThreads([seeded.handle]);
  const reply = openReply(mounted.margin);
  input(reply, "@alpha");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  const option = mounted.margin.querySelector(".margin-mention-option") as HTMLButtonElement;
  expect(option.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }))).toBe(false);
  option.click();
  expect(reply.value).toBe("@runner/alpha ");
  expect(document.activeElement).toBe(reply);

  input(reply, "leave @beta");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-menu")).not.toBeNull());
  reply.dispatchEvent(new FocusEvent("blur"));
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();
  expect(reply.value).toBe("leave @beta");
  mounted.mounted.destroy();
});

test("only an intact menu-chosen range bootstraps a runner mention and it survives a refused write", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => staffReading(["runner/fresh"]),
  } as Response)));
  const mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  let compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@fresh");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  input(compose, `${compose.value}and manually @runner/fresh`);

  mounted.fake.failDispatch = true;
  submit(mounted.margin.querySelector(".margin-compose-form")!);
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.fake.failDispatch = false;
  submit(mounted.margin.querySelector(".margin-compose-form")!);
  expect(mentionedSeats(mounted.fake.commits[0])).toEqual(["runner/fresh"]);
  const first = readThreads(mounted.fake.editor.doc)[0]!.replies[0]!;
  expect(first.text).toBe("@runner/fresh and manually @runner/fresh");
  expect(first.blocks[0]?.objects).toEqual([{ offset: 0, seat: "runner/fresh" }]);

  const reply = openReply(mounted.margin);
  input(reply, "@fresh");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  (mounted.margin.querySelector(".margin-mention-option") as HTMLButtonElement).click();
  submit(mounted.margin.querySelector(".margin-reply-form")!);
  expect(mentionedSeats(mounted.fake.commits[1])).toEqual(["runner/fresh"]);

  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@fresh");
  await vi.waitFor(() => expect(mounted.margin.querySelector(".margin-mention-option")).not.toBeNull());
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
  input(compose, "@runner/fresx ");
  submit(mounted.margin.querySelector(".margin-compose-form")!);
  expect(mentionedSeats(mounted.fake.commits[2])).toEqual([]);
  expect(readThreads(mounted.fake.editor.doc)[1]!.replies[0]!.text).toBe("@runner/fresx");
  mounted.mounted.destroy();
});

test("one fresh derivation paints record threads first, exact-range clusters, and canonical obligation copy", () => {
  const alloc = createAllocator("cc/asker", 100);
  let current = BASE;
  const recordOne = addThread(current, alloc, "record", [paragraph("@reader please review the record")]);
  current = recordOne.doc;
  current = addThread(current, alloc, "record", [paragraph("A quiet record note")]).doc;
  current = addThread(current, alloc, "anchored", [paragraph("First exact-range thread")], 1, 6).doc;
  current = addThread(current, alloc, "anchored", [paragraph("Second exact-range thread")], 1, 6).doc;
  current = addThread(current, alloc, "anchored", [paragraph("Beta")], 16, 20).doc;
  current = addThread(current, alloc, "anchored", [paragraph("Gamma")], 30, 35).doc;
  current = addThread(current, alloc, "anchored", [paragraph("Delta")], 45, 50).doc;

  const mounted = scene(current);
  expect([...mounted.margin.querySelectorAll(".margin-register-title")].map((node) => node.textContent))
    .toEqual(["TO THIS DOCUMENT"]);
  expect(mounted.margin.querySelectorAll(".margin-register-record .margin-row")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-cluster")?.textContent).toContain("2 threads on this passage");
  expect(mounted.margin.querySelector(".margin-show-all, .margin-filter-head")).toBeNull();
  expect(source).not.toMatch(/state\.(filter|showAll)|open the pane|Back to all conversations/);
  expect(mounted.margin.querySelectorAll(".margin-waiting")).toHaveLength(1);
  expect(mounted.margin.textContent).toContain("waiting on you");
  expect(mounted.margin.textContent).not.toMatch(/your turn|needs you|awaits/i);
  // ONE derivation on the PAINT path, plus one deliberate cold-path re-read: the Choose tap
  // re-reads at MINT time on purpose, because two hosts may race an edit to a still-un-ruled
  // question against a ruling on another ordinal, and the only text that write may honour is
  // the record's own, then. Reusing the painted threads there would reintroduce exactly that
  // race. This gate counts source occurrences, so it cannot tell a repaint from a click —
  // hence the count is stated with its reason rather than raised silently.
  expect((source.match(/readThreads\(editor\.doc\)/g) ?? [])).toHaveLength(2);
  expect(source.slice(source.indexOf("const tapOptionToRule"), source.indexOf("marginHost.addEventListener(\"click\", tapOptionToRule)")))
    .toContain("readThreads(editor.doc)");
  expect((source.match(/unansweredFor\(editor\.doc/g) ?? [])).toHaveLength(1);
  expect(css).toMatch(/\.margin-seat,[^}]*color:\s*var\(--identity\)/s);
  expect(css).not.toMatch(/\.margin-seat[^}]*var\(--action\)/s);
  expect(css).toMatch(/\.margin-compose-form,[\s\S]*?\.margin-reply-form\s*\{[^}]*position:\s*relative/s);
  expect(css).toMatch(/\.margin-mention-menu\s*\{[^}]*position:\s*absolute/s);
  expect(css).toMatch(/\.margin-mention-seat\s*\{[^}]*font-family:\s*var\(--font-address\)/s);
  expect(css).toMatch(/\.margin-mention-promise\s*\{[^}]*font-family:\s*var\(--font-talk\)/s);
  expect(mentionSource).not.toMatch(/here now|fresh mind|\baway\b|\blater\b|\bonline\b|waiting on you/iu);
  expect(mentionSource).not.toMatch(/\broster\b|\bworking\b|\bpresence\b/iu);

  const before = mounted.fake.commits.length;
  expect(openMarginThreads([recordOne.handle])).toBe(true);
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${recordOne.handle}"]`)).not.toBeNull();
  expect(mounted.fake.commits).toHaveLength(before);
  mounted.mounted.destroy();
});

test("anchored rows cluster only beyond the collision tolerance and solve top to bottom", () => {
  const seats = [
    { key: "a", top: 20, height: 20 },
    { key: "b", top: 35, height: 20 },
    { key: "c", top: 64, height: 20 },
  ];
  expect(clusterMarginRows(seats, 8, 12).map((group) => group.map(({ key }) => key)))
    .toEqual([["a", "b"], ["c"]]);
  expect(clusterMarginRows([{ ...seats[0]!, top: 20 }, { ...seats[1]!, top: 36 }], 8, 12))
    .toHaveLength(2);
  expect(solveMarginRows([
    { key: "a", top: 20, height: 20 },
    { key: "b", top: 35, height: 60 },
    { key: "c", top: 64, height: 20 },
  ], 8)).toEqual([
    { key: "a", top: 20 },
    { key: "b", top: 48 },
    { key: "c", top: 116 },
  ]);
});

test("a shared measurement frame anchors rows without replacing the record register", () => {
  const alloc = createAllocator("cc/asker", 100);
  const record = addThread(BASE, alloc, "record", [paragraph("Record note")]);
  const first = addThread(record.doc, alloc, "anchored", [paragraph("Alpha thread")], 1, 6);
  const second = addThread(first.doc, alloc, "anchored", [paragraph("Beta thread")], 16, 20);
  const mounted = scene(second.doc);
  const register = mounted.margin.querySelector(".margin-register-record");

  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("margin-anchored-field")) return DOMRect.fromRect({ y: 100, height: 0, width: 400 });
    if (this.classList.contains("margin-row") || this.classList.contains("margin-row-holder")) {
      return DOMRect.fromRect({ height: 20, width: 400 });
    }
    return DOMRect.fromRect({ width: 400 });
  };
  try {
    positionMarginAnchors({
      threads: [
        { handle: first.handle, top: 140 },
        { handle: second.handle, top: 220 },
      ],
      blocks: [],
    });
    const field = mounted.margin.querySelector<HTMLElement>(".margin-anchored-field")!;
    expect(field.classList).toContain("is-positioned");
    expect([...field.querySelectorAll<HTMLElement>("[data-margin-row]")].map((row) => row.style.top))
      .toEqual(["40px", "120px"]);
    expect(field.style.height).toBe("140px");
    expect(mounted.margin.querySelector(".margin-register-record")).toBe(register);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    mounted.mounted.destroy();
  }
});

test("an open card pushes later rows, closing reverses it, and crowded rows become one truthful cluster", () => {
  const alloc = createAllocator("cc/asker", 100);
  const first = addThread(BASE, alloc, "anchored", [{
    kind: "paragraph",
    text: "please answer",
    spans: [],
    objects: [{ offset: 0, seat: "reader" }],
  }], 1, 6);
  const second = addThread(first.doc, alloc, "anchored", [paragraph("Beta thread")], 16, 20);
  const mounted = scene(second.doc);
  const originalRect = HTMLElement.prototype.getBoundingClientRect;
  HTMLElement.prototype.getBoundingClientRect = function () {
    if (this.classList.contains("margin-anchored-field")) return DOMRect.fromRect({ y: 100, width: 400 });
    if (this.classList.contains("margin-row")) return DOMRect.fromRect({ height: 20, width: 400 });
    if (this.classList.contains("margin-row-holder")) {
      return DOMRect.fromRect({ height: this.querySelector(".margin-card") === null ? 20 : 100, width: 400 });
    }
    if (this.classList.contains("margin-cluster")) return DOMRect.fromRect({ height: 20, width: 400 });
    return DOMRect.fromRect({ width: 400 });
  };
  const publish = (secondTop: number): void => {
    positionMarginAnchors({
      threads: [{ handle: first.handle, top: 140 }, { handle: second.handle, top: secondTop }],
      blocks: [],
    });
  };
  try {
    publish(190);
    const firstDoor = mounted.margin.querySelector<HTMLButtonElement>(`.margin-row[data-thread="${first.handle}"]`)!;
    firstDoor.click();
    publish(190);
    expect([...mounted.margin.querySelectorAll<HTMLElement>("[data-margin-row]")].map((row) => row.style.top))
      .toEqual(["40px", "149px"]);

    mounted.margin.querySelector<HTMLButtonElement>(`.margin-row[data-thread="${first.handle}"]`)!.click();
    publish(190);
    expect([...mounted.margin.querySelectorAll<HTMLElement>("[data-margin-row]")].map((row) => row.style.top))
      .toEqual(["40px", "90px"]);

    publish(155);
    const cluster = mounted.margin.querySelector<HTMLButtonElement>(".margin-cluster-holder .margin-cluster")!;
    expect(cluster.textContent).toContain("2 threads here");
    expect(cluster.textContent).toContain("one is waiting on you — fan them out here");
    const before = mounted.fake.commits.length;
    cluster.click();
    expect(mounted.margin.querySelector(".margin-cluster")?.getAttribute("aria-expanded")).toBe("true");
    expect(mounted.fake.commits).toHaveLength(before);
  } finally {
    HTMLElement.prototype.getBoundingClientRect = originalRect;
    mounted.mounted.destroy();
  }
});

test("resolved and passage-gone threads live once in the footer; record scope and hidden passages do not", () => {
  const alloc = createAllocator("cc/asker", 100);
  const record = addThread(BASE, alloc, "record", [paragraph("Record note")]);
  const anchored = addThread(record.doc, alloc, "anchored", [paragraph("Done")], 1, 6);
  const gone = addThread(anchored.doc, alloc, "anchored", [paragraph("Testimony")], 16, 20);
  const both = addThread(gone.doc, alloc, "anchored", [paragraph("Done testimony")], 16, 20);
  const hidden = addThread(both.doc, alloc, "anchored", [paragraph("Hidden but alive")], 30, 35);
  const retired = addThread(hidden.doc, alloc, "record", [paragraph("Retracted")]);
  const doneRecord = addThread(retired.doc, alloc, "record", [paragraph("Done record")]);
  let current = apply(doneRecord.doc, buildRetractThread(doneRecord.doc, alloc.agent, alloc, retired.handle));
  current = apply(current, buildResolve(current, alloc.agent, alloc, doneRecord.handle));
  current = apply(current, buildResolve(hidden.doc, alloc.agent, alloc, anchored.handle));
  current = apply(current, buildResolve(current, alloc.agent, alloc, both.handle));
  // Delete the actual passage, through the model, not a fabricated blank quote.
  current = apply(current, tx({ agent: "zz/editor", origin: "test" }, spliceAt(current, 16, 4, [], undefined, undefined, pid("zz/editor", 10000))));
  const mounted = scene(current);
  expect(mounted.margin.querySelectorAll(".margin-footer")).toHaveLength(1);
  expect(mounted.margin.querySelector(".margin-footer-summary")?.textContent).toBe("3 resolved · 1 whose passage is gone");
  const footer = mounted.margin.querySelector<HTMLDetailsElement>(".margin-footer")!;
  expect([...footer.querySelectorAll<HTMLElement>(".margin-row")].map((row) => row.dataset["thread"]))
    .toEqual(expect.arrayContaining([anchored.handle, gone.handle, both.handle, doneRecord.handle]));
  expect(footer.querySelectorAll(".margin-row")).toHaveLength(4);
  expect(mounted.margin.querySelector(`.margin-row[data-thread="${retired.handle}"]`)).toBeNull();
  expect(mounted.margin.querySelector(`.margin-register-record .margin-row[data-thread="${record.handle}"]`)).not.toBeNull();
  expect(mounted.margin.querySelector(`.margin-anchored-field .margin-row[data-thread="${hidden.handle}"]`)).not.toBeNull();
  footer.open = true;
  footer.querySelector<HTMLElement>(`.margin-row[data-thread="${anchored.handle}"]`)!.click();
  expect(mounted.margin.querySelector(".margin-footer .margin-card")).not.toBeNull();
  expect(mounted.margin.querySelector(".margin-resolve")).toBeNull();
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("a folded anchor frame seats at each visible summary and re-seats without rebuilding drafts", () => {
  const alloc = createAllocator("cc/asker", 100);
  const first = addThread(BASE, alloc, "anchored", [paragraph("Alpha")], 1, 6);
  const mounted = scene(first.doc);
  mounted.editorHost.innerHTML = `<details><summary>Outer</summary><details><summary>Inner</summary><span class="${classFor(first.handle)}">Alpha</span></details></details>`;
  const [outer, inner] = [...mounted.editorHost.querySelectorAll("details")];
  const rect = vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (this: HTMLElement) {
    if (mounted.editorHost.contains(this)) throw new Error("the margin measured the editor");
    return DOMRect.fromRect({ y: 100, height: 34, width: 400 });
  });
  try {
    const frame = (top: number, resolvedByAncestor: boolean) => ({
      threads: [{ handle: first.handle, top, resolvedByAncestor }], blocks: [],
    });
    positionMarginAnchors(frame(140, true));
    const top = () => mounted.margin.querySelector<HTMLElement>("[data-margin-row]")!.style.top;
    expect(top()).toBe("40px");
    outer!.open = true;
    positionMarginAnchors(frame(240, true));
    expect(top()).toBe("140px");
    inner!.open = true;
    positionMarginAnchors(frame(340, false));
    expect(top()).toBe("240px");
    openMarginThreads([first.handle]);
    const reply = openReply(mounted.margin);
    input(reply, "draft retained");
    inner!.open = false;
    outer!.open = false;
    positionMarginAnchors(frame(140, true));
    expect(top()).toBe("40px");
    expect(mounted.margin.querySelector(".margin-reply-input")).toBe(reply);
    expect(reply.value).toBe("draft retained");
    expect(mounted.margin.querySelector(".margin-footer")).toBeNull();
    expect(mounted.fake.commits).toHaveLength(0);
  } finally { rect.mockRestore(); mounted.mounted.destroy(); }
});

test("an open anchored card and its passage share owed and pointer association without adding a tab stop", () => {
  const anchored = addThread(BASE, createAllocator("cc/asker", 100), "anchored", [{
    kind: "paragraph",
    text: "please answer",
    spans: [],
    objects: [{ offset: 0, seat: "reader" }],
  }], 1, 6);
  const record = addThread(anchored.doc, createAllocator("cc/poster", 200), "record", [paragraph("record note")]);
  const mounted = scene(record.doc);
  const anchor = document.createElement("span");
  anchor.className = classFor(anchored.handle);
  anchor.textContent = "Alpha";
  mounted.editorHost.append(anchor);

  openMarginThreads([anchored.handle]);
  const card = mounted.margin.querySelector<HTMLElement>(`.margin-card[data-thread="${anchored.handle}"]`)!;
  card.blur();
  expect(anchor.classList).toContain("zthread-active");
  expect(anchor.dataset["marginOwed"]).toBe("");
  expect(anchor.hasAttribute("tabindex")).toBe(false);

  card.dispatchEvent(new MouseEvent("mouseenter"));
  expect(anchor.classList).toContain("is-margin-associated");
  card.dispatchEvent(new MouseEvent("mouseleave"));
  expect(anchor.classList).not.toContain("is-margin-associated");
  card.focus();
  expect(anchor.classList).toContain("is-margin-associated");
  card.blur();
  expect(anchor.classList).not.toContain("is-margin-associated");

  anchor.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(card.classList).toContain("is-anchor-associated");
  anchor.dispatchEvent(new MouseEvent("mouseout", { bubbles: true }));
  expect(card.classList).not.toContain("is-anchor-associated");

  openMarginThreads([record.handle]);
  expect(mounted.editorHost.querySelectorAll(".zthread-active")).toHaveLength(0);
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${record.handle}"]`)).not.toBeNull();
  mounted.mounted.destroy();
  expect(anchor.hasAttribute("data-margin-owed")).toBe(false);
  expect(anchor.hasAttribute("tabindex")).toBe(false);
});

test("click and Enter at a decorated caret open anchored threads without moving the caret, scrolling, or writing", () => {
  const alloc = createAllocator("cc/asker", 100);
  const first = addThread(BASE, alloc, "anchored", [paragraph("Alpha thread")], 1, 6);
  const second = addThread(first.doc, alloc, "anchored", [paragraph("Beta thread")], 16, 20);
  const overlapOne = addThread(second.doc, alloc, "anchored", [paragraph("First overlap")], 30, 35);
  const overlapTwo = addThread(overlapOne.doc, alloc, "anchored", [paragraph("Second overlap")], 30, 35);
  const mounted = scene(overlapTwo.doc);
  const span = (value: string, ...handles: string[]): HTMLSpanElement => {
    const element = document.createElement("span");
    element.className = handles.map(classFor).join(" ");
    element.textContent = value;
    mounted.editorHost.append(element);
    return element;
  };
  const alpha = span("Alpha", first.handle);
  const beta = span("Beta", second.handle);
  const overlap = span("Gamma", overlapOne.handle, overlapTwo.handle);
  const plain = span(" plain");
  const selection = window.getSelection()!;
  const putCaret = (element: HTMLElement, offset = 1): void => {
    const range = document.createRange();
    range.setStart(element.firstChild!, offset);
    range.collapse(true);
    selection.removeAllRanges();
    selection.addRange(range);
    mounted.editorHost.focus();
  };
  mounted.margin.scrollIntoView = vi.fn();

  putCaret(alpha, 2);
  alpha.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${first.handle}"]`)).not.toBeNull();
  expect(alpha.classList).toContain("zthread-active");
  expect(selection.anchorNode).toBe(alpha.firstChild);
  expect(selection.anchorOffset).toBe(2);

  putCaret(plain, 2);
  plain.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${first.handle}"]`)).not.toBeNull();

  putCaret(beta, 2);
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  mounted.editorHost.dispatchEvent(enter);
  expect(enter.defaultPrevented).toBe(true);
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${second.handle}"]`)).not.toBeNull();
  expect(beta.classList).toContain("zthread-active");
  expect(selection.anchorNode).toBe(beta.firstChild);
  expect(selection.anchorOffset).toBe(2);

  putCaret(overlap, 2);
  overlap.dispatchEvent(new MouseEvent("click", { bubbles: true, button: 0 }));
  expect(mounted.margin.querySelector(".margin-cluster")?.getAttribute("aria-expanded")).toBe("true");
  expect(mounted.margin.querySelectorAll(".margin-row").length).toBeGreaterThanOrEqual(2);
  expect(mounted.editorHost.querySelectorAll(".zthread[tabindex]")).toHaveLength(0);
  expect(mounted.margin.scrollIntoView).not.toHaveBeenCalled();
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("open cards contract long histories by default and offer a Choose door on an undecided question", () => {
  const alloc = createAllocator("cc/asker", 200);
  const seeded = addThread(BASE, alloc, "record", [paragraph("first turn")]);
  let current = seeded.doc;
  const thread = seeded.handle;
  const first = readThreads(current).find((row) => row.handle === thread)!.replies[0]!.handle;
  current = apply(current, buildReplyRich(current, alloc.agent, alloc, thread, [paragraph("branch one")], first));
  const branch = readThreads(current).find((row) => row.handle === thread)!.replies.at(-1)!.handle;
  current = apply(current, buildReplyRich(current, alloc.agent, alloc, thread, [paragraph("deep branch")], branch));
  current = apply(current, buildReplyRich(current, alloc.agent, alloc, thread, [paragraph("latest root")]));
  const question = addThread(current, alloc, "anchored", [
    { kind: "question", text: "Ship now or wait?", spans: [] },
    { kind: "option", text: "Ship now", spans: [] },
    { kind: "option", text: "Wait", spans: [], recommended: true },
  ], 16, 20);

  const mounted = scene(question.doc);
  openMarginThreads([thread]);
  const disclose = mounted.margin.querySelector<HTMLAnchorElement>(".margin-turns-disclose")!;
  expect(disclose.textContent).toBe("Show 2 hidden turns");
  expect(mounted.margin.querySelectorAll(".margin-turn")).toHaveLength(2);
  disclose.click();
  expect(mounted.margin.querySelectorAll(".margin-turn")).toHaveLength(4);
  expect(mounted.margin.querySelectorAll(".margin-turn.is-branch")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-turns-disclose")?.textContent).toBe("Hide 2 earlier turns");
  (mounted.margin.querySelector(".margin-turns-disclose") as HTMLAnchorElement).click();
  expect(mounted.margin.querySelectorAll(".margin-turn")).toHaveLength(2);

  openMarginThreads([question.handle]);
  expect(mounted.margin.textContent).toContain("Ship now or wait?");
  expect(mounted.margin.querySelectorAll(".margin-option")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-option-recommended")?.textContent).toBe("Recommended");
  // The shell shipped without this door: `renderOptionsFor` returned `decided: true` on every
  // path, so the tap was retired for cards that had never been decided. Julian, 2026-09-23:
  // "clicking choose on one of those doesnt work" — there was nothing to click.
  expect(mounted.margin.querySelectorAll("[data-margin-option-tap]")).toHaveLength(2);
  expect([...mounted.margin.querySelectorAll("button")].filter((node) => node.textContent === "Choose")).toHaveLength(2);
  mounted.mounted.destroy();
});

test("open cards abbreviate long anchor text without losing the full passage", () => {
  const passage = "A long passage should identify the conversation without becoming a paragraph of chrome above the conversation itself.";
  const base = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), passage));
  const threaded = addThread(base, createAllocator("cc/asker", 200), "anchored", [paragraph("First turn")], 1, passage.length + 1);
  const mounted = scene(threaded.doc);
  openMarginThreads([threaded.handle]);

  const quote = mounted.margin.querySelector<HTMLElement>(".margin-quote")!;
  expect(quote.textContent).toBe(`on “${passage.slice(0, 87)}…”`);
  expect(quote.title).toBe(passage);
  mounted.mounted.destroy();
});

test("compose, reply, resolve, and selection comment use one editor dispatch door and preserve refused drafts", () => {
  const mounted = scene(BASE, true);
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "hello @reader from the document");
  mounted.fake.failDispatch = true;
  submit(mounted.margin.querySelector(".margin-compose-form")!);
  expect(mounted.refusals.at(-1)).toBe("the post door refused");
  expect((mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement).value)
    .toBe("hello @reader from the document");
  expect(mounted.fake.commits).toHaveLength(0);

  mounted.fake.failDispatch = false;
  submit(mounted.margin.querySelector(".margin-compose-form")!);
  let threads = readThreads(mounted.fake.editor.doc);
  expect(threads).toHaveLength(1);
  expect(threads[0]?.scope).toBe("record");
  expect(threads[0]?.replies[0]?.text).toBe("hello @reader from the document");
  expect(mounted.fake.commits).toHaveLength(1);

  const reply = openReply(mounted.margin);
  input(reply, "a second turn");
  submit(mounted.margin.querySelector(".margin-reply-form")!);
  threads = readThreads(mounted.fake.editor.doc);
  expect(threads[0]?.replies).toHaveLength(2);
  expect(mounted.fake.commits).toHaveLength(2);

  (mounted.margin.querySelector(".margin-resolve") as HTMLButtonElement).click();
  expect(readThreads(mounted.fake.editor.doc)[0]?.resolved).toBe(true);
  expect(mounted.margin.textContent).toContain("1 resolved");
  expect(mounted.fake.commits).toHaveLength(3);

  mounted.editorHost.textContent = "Selected words";
  const range = document.createRange();
  range.setStart(mounted.editorHost.firstChild!, 0);
  range.setEnd(mounted.editorHost.firstChild!, 8);
  Object.defineProperty(range, "getBoundingClientRect", {
    value: () => ({ left: 20, top: 20, right: 100, bottom: 36, width: 80, height: 16, x: 20, y: 20, toJSON: () => ({}) }),
  });
  window.getSelection()!.removeAllRanges();
  window.getSelection()!.addRange(range);
  mounted.editorHost.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
  const comment = document.querySelector(".floating-toolbar.is-open [aria-label='Comment on selection']") as HTMLButtonElement;
  expect(comment).not.toBeNull();
  comment.click();
  expect(readThreads(mounted.fake.editor.doc).filter((thread) => thread.scope === "anchored")).toHaveLength(1);
  expect(mounted.margin.querySelector(".margin-reply-input")).toBe(document.activeElement);
  expect(mounted.fake.commits).toHaveLength(4);

  mounted.mounted.destroy();
  expect(marginCommentCallback()).toBeUndefined();
  expect(mounted.margin.querySelector(".margin-compose-input")).toBeNull();
});

test("without a margin host the toolbar keeps Comment absent and the minimap door declines", () => {
  document.body.innerHTML = '<div id="editor"></div>';
  const create = (_session: EditorMountSession): EditorMount => (record, _host, callbacks) =>
    fakeMount(record, "reader", callbacks).editor;
  const mounted = withShellToolbar(withShellMargin(create), marginCommentCallback)(
    { agent: "reader", alloc: createAllocator("reader", 1_000), shelf: () => null },
  )(BASE, document.getElementById("editor")!, {
    onCommit: vi.fn(), onPassageArrival: vi.fn(), onRefusal: vi.fn(),
  });
  expect(marginCommentCallback()).toBeUndefined();
  expect(openMarginThreads(["1.cmVhZGVy"])).toBe(false);
  mounted.destroy();
});


test("cards use real claimed times, self ink, inline fields and no non-decision buttons", () => {
  const alloc = createAllocator("cc/asker", 100);
  const thread = addThread(BASE, alloc, "record", [paragraph("Opening")]);
  const self = createAllocator("reader", 200);
  const reply = buildReplyRich(thread.doc, self.agent, self, thread.handle, [paragraph("Answer")]);
  const current = apply(thread.doc, reply);
  const mounted = scene(current);
  const time = Date.now() - 86_400_000;
  bindMarginClaims(() => [{ json: JSON.stringify({ tv: 0, agent: "reader", range: "200-299", seq: 1, meta: { time }, ops: [] }) }]);
  openMarginThreads([thread.handle]);
  expect([...mounted.margin.querySelectorAll(".margin-time")].map((node) => node.textContent)).toEqual(["time unclaimed", "1d ago"]);
  expect(mounted.margin.querySelector(".margin-seat.is-self")?.textContent).toBe("reader");
  const replyDoor = mounted.margin.querySelector<HTMLButtonElement>(".margin-reply-door")!;
  expect(replyDoor.getAttribute("aria-label")).toBe("Reply to this conversation");
  expect(replyDoor.textContent).toBe("Reply…");
  const resolve = mounted.margin.querySelector<HTMLElement>(".margin-resolve")!;
  expect(resolve.tagName).toBe("A");
  expect(resolve.tabIndex).toBe(0);
  expect(mounted.margin.querySelectorAll(".margin-card .margin-resolve")).toHaveLength(1);
  expect(mounted.margin.querySelector(".margin-card-head .margin-resolve")).toBeNull();
  expect(resolve.parentElement?.className).toBe("margin-exit-row");
  expect(mounted.margin.querySelector(".margin-owed-line")).toBeNull();
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("the viewer's owed label opens the exit composer, retains W9 focus, and clears on reply", () => {
  const first = addThread(BASE, createAllocator("cc/asker", 100), "anchored", [paragraph("@reader Please answer.")]);
  const other = addThread(first.doc, createAllocator("cc/other", 300), "anchored", [paragraph("@someone-else Your turn.")], 16, 20);
  const mounted = scene(other.doc);
  const door = mounted.margin.querySelector<HTMLElement>(".margin-passage-row .margin-waiting")!;
  expect(door.tagName).toBe("A");
  expect(door.closest("button")).toBeNull();
  door.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  const composer = mounted.margin.querySelector<HTMLTextAreaElement>(".margin-exit-row textarea")!;
  expect(document.activeElement).toBe(composer);
  expect(mounted.margin.querySelector(".margin-owed-line")?.textContent)
    .toBe("waiting on you— reply below, or resolve if this settles it");
  input(composer, "A retained draft.");
  composer.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  expect(document.activeElement).toBe(door);
  door.click(); // Opening an already-open thread must not toggle it shut.
  expect(document.activeElement).toBe(mounted.margin.querySelector(".margin-exit-row textarea"));
  expect((document.activeElement as HTMLTextAreaElement).value).toBe("A retained draft.");
  submit(mounted.margin.querySelector(".margin-reply-form")!);
  expect(mounted.margin.querySelector(".margin-owed-line")).toBeNull();
  expect(mounted.margin.querySelector(".margin-passage-row .margin-waiting")).toBeNull();
  openMarginThreads([other.handle]);
  expect(mounted.margin.querySelector(".margin-owed-line")).toBeNull();
  expect(mounted.margin.querySelectorAll(".margin-exit-row .margin-resolve")).toHaveLength(1);
  mounted.mounted.destroy();
});

test("an owed arrival from the minimap focuses the exit composer", () => {
  const first = addThread(BASE, createAllocator("cc/asker", 100), "anchored", [paragraph("@reader Please answer.")]);
  const mounted = scene(first.doc);
  expect(openMarginThreads([first.handle], true)).toBe(true);
  expect(document.activeElement).toBe(mounted.margin.querySelector(".margin-exit-row textarea"));
  mounted.mounted.destroy();
});

test("Resolve focuses the next anchored row or footer count, and refusal keeps the card", () => {
  const alloc = createAllocator("cc/asker", 100);
  const first = addThread(BASE, alloc, "anchored", [paragraph("@reader Please answer.")]);
  const second = addThread(first.doc, alloc, "anchored", [paragraph("Next conversation.")], 16, 20);
  const third = addThread(second.doc, alloc, "anchored", [paragraph("A cluster mate.")], 16, 20);
  const mounted = scene(third.doc);
  openMarginThreads([first.handle]);
  const resolve = mounted.margin.querySelector<HTMLElement>(".margin-resolve")!;
  resolve.focus();
  mounted.fake.failDispatch = true;
  resolve.click();
  expect(document.activeElement).toBe(resolve);
  expect(mounted.margin.querySelector(".margin-owed-line")).not.toBeNull();
  mounted.fake.failDispatch = false;
  resolve.click();
  expect(document.activeElement).toBe(mounted.margin.querySelector(`.margin-row[data-thread="${second.handle}"]`));
  expect(document.activeElement?.closest("[hidden]")).toBeNull();
  expect(mounted.margin.querySelector(".margin-footer-summary")?.textContent).toBe("1 resolved");
  expect(mounted.margin.querySelector(".margin-owed-line")).toBeNull();
  openMarginThreads([third.handle]);
  mounted.margin.querySelector<HTMLElement>(".margin-resolve")!.click();
  expect(document.activeElement).toBe(mounted.margin.querySelector(".margin-footer-summary"));
  expect(document.activeElement?.textContent).toBe("2 resolved");
  openMarginThreads([first.handle]);
  expect(mounted.margin.querySelector(".margin-card .margin-resolve")).toBeNull();
  expect(mounted.margin.querySelector(".margin-card .margin-reply-door")).not.toBeNull();
  mounted.mounted.destroy();
});


test("each paint retains one direct thread reading and one unanswered reading; geometry reads neither", () => {
  const seeded = addThread(BASE, createAllocator("cc/asker", 100), "anchored", [paragraph("Count the reading")]);
  const read = vi.spyOn(marginalia, "readThreads");
  const owed = vi.spyOn(unanswered, "unansweredFor");
  const mounted = scene(seeded.doc);
  try {
    // The core reader now calls readThreads internally, below this export spy.
    // This boundary observes exactly the margin's own read and its one owed derivation.
    expect(owed).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    read.mockClear(); owed.mockClear();
    positionMarginAnchors({ threads: [{ handle: seeded.handle, top: 200 }], blocks: [] });
    expect(read).not.toHaveBeenCalled(); expect(owed).not.toHaveBeenCalled();
    openMarginThreads([seeded.handle]);
    expect(owed).toHaveBeenCalledTimes(1);
    expect(read).toHaveBeenCalledTimes(1);
    expect(mounted.fake.commits).toHaveLength(0);
  } finally { mounted.mounted.destroy(); read.mockRestore(); owed.mockRestore(); }
});

test("live working claims paint the branch without replacing a focused reply draft", () => {
  const first = addThread(BASE, createAllocator("julian", 100), "anchored", [paragraph("Please improve this")]);
  const root = readThreads(first.doc)[0]!.replies[0]!.handle;
  const mounted = scene(first.doc);
  openMarginThreads([first.handle]);
  const claim = { seat: "archivist/claude", thread: first.handle, file: "julian.1.json", since: 1, branch: root };
  const draft = openReply(mounted.margin);
  const card = mounted.margin.querySelector(".margin-card")!;
  input(draft, "Unsent reply");
  draft.focus();
  const before = mounted.margin.querySelector(".margin-card");
  setMarginWorking([claim]);
  expect(document.activeElement).toBe(draft);
  expect(draft.value).toBe("Unsent reply");
  expect(mounted.margin.querySelectorAll(".working-spinner")).toHaveLength(1);
  expect(card.querySelector(`[data-reply="${root}"] .margin-working`)?.textContent)
    .toBe("archivist/claude is replying…");
  expect(card.querySelector(".margin-byline .working-spinner")).toBeNull();
  const spinner = card.querySelector(".working-spinner");
  positionMarginAnchors({ threads: [{ handle: first.handle, top: 200 }], blocks: [] });
  setMarginWorking([claim]);
  expect(card.querySelector(".working-spinner")).toBe(spinner);
  expect(mounted.margin.querySelector(".margin-card")).toBe(before);
  expect(mounted.fake.commits).toHaveLength(0);
  setMarginWorking([{ ...claim, branch: null }]);
  expect(card.querySelector(".margin-card-head .working-spinner")).not.toBeNull();
  setMarginWorking([]);
  expect(mounted.margin.querySelector(".working-spinner")).toBeNull();
  mounted.mounted.destroy();
  expect(setMarginWorking([claim])).toBe(false);
});


test("opening the new-thread composer renders an existing empty thread's No turns yet once", () => {
  const opened = buildRecordThread(BASE, "reader", createAllocator("reader", 100));
  const mounted = scene(apply(BASE, opened.txn));
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  expect(mounted.margin.textContent?.match(/No turns yet/g)).toHaveLength(1);
  expect(mounted.margin.querySelectorAll(`[data-thread="${opened.handle}"]`)).toHaveLength(1);
  mounted.mounted.destroy();
});


test("an open mention menu sees a human arriving in the document without editing the draft", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: true, json: async () => staffReading([]) } as Response)));
  const mounted = scene();
  (mounted.margin.querySelector(".margin-compose-door") as HTMLElement).click();
  const field = mounted.margin.querySelector("textarea")!;
  input(field, "@");
  const opened = buildRecordThread(mounted.fake.editor.doc, "zoe", createAllocator("zoe", 100));
  mounted.fake.editor.dispatchRoot(opened.txn.ops);
  await vi.waitFor(() => expect(mounted.margin.querySelector('.margin-mention-option[aria-label^="zoe"]')).not.toBeNull());
  expect(field.value).toBe("@");
  expect(mounted.margin.querySelector('[aria-selected="true"]')).toBeNull();
  mounted.mounted.destroy();
});

test("choosing an option writes the ruling, names the option's live text, and retires the door", () => {
  const alloc = createAllocator("reader", 1_000);
  const question = addThread(BASE, alloc, "anchored", [
    { kind: "question", text: "Ship now or wait?", spans: [] },
    { kind: "option", text: "Ship now", spans: [] },
    { kind: "option", text: "Wait", spans: [], recommended: true },
  ], 16, 20);
  const mounted = scene(question.doc);
  openMarginThreads([question.handle]);

  const taps = [...mounted.margin.querySelectorAll<HTMLElement>("[data-margin-option-tap]")];
  expect(taps).toHaveLength(2);
  taps[1]!.click();

  const thread = marginalia.readThreads(mounted.fake.editor.doc).find((row) => row.handle === question.handle)!;
  const ruling = thread.replies.find((reply) => reply.blocks[0]?.kind === "ruling");
  expect(ruling, "the tap must write a ruling turn").toBeDefined();
  // The text is read from the record at mint time, not from the rendered label.
  expect(ruling!.blocks[0]!.text).toBe("Wait");
  expect(marginalia.questionCardOf(thread, thread.replies[0]!)?.decided?.ordinal).toBe(1);
  mounted.mounted.destroy();
});

test("a decided card offers no door, so the same question cannot be ruled twice", () => {
  const alloc = createAllocator("reader", 1_000);
  const question = addThread(BASE, alloc, "anchored", [
    { kind: "question", text: "Ship now or wait?", spans: [] },
    { kind: "option", text: "Ship now", spans: [] },
    { kind: "option", text: "Wait", spans: [] },
  ], 16, 20);
  const mounted = scene(question.doc);
  openMarginThreads([question.handle]);
  [...mounted.margin.querySelectorAll<HTMLElement>("[data-margin-option-tap]")][0]!.click();
  openMarginThreads([question.handle]);
  expect(mounted.margin.querySelectorAll("[data-margin-option-tap]")).toHaveLength(0);
  mounted.mounted.destroy();
});
