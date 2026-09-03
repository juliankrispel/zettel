// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { Editor } from "@zettel/editor";
import { registerCommentIsland } from "@zettel/island-comment";
import {
  apply, createAllocator, doc, marker, pid, text, tx,
  type Allocator, type Doc, type Op, type Transaction,
} from "@zettel/model";
import {
  buildComment, buildRecordThread, buildReplyRich, mentionedSeats, readThreads,
  type ReplyInputBlock,
} from "@zettel/marginalia";
import { afterEach, beforeAll, expect, test, vi } from "vitest";
import type { EditorMount } from "../editor-mount-contract.ts";
import type { EditorMountSession } from "../editor-mount.ts";
import { resetSurfaceRegistry } from "../surfaces.ts";
import { classFor } from "../thread-class.ts";
import { marginCommentCallback, openMarginThreads, withShellMargin } from "./margin.ts";
import { withShellToolbar } from "./toolbar.ts";

const source = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/margin.ts"), "utf8");
const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/margin.css"), "utf8");
const mentionSource = source.slice(source.indexOf("const runnerSeatsFromStaff"), source.indexOf("const submitReply"));
const paragraph = (value: string): ReplyInputBlock => ({ kind: "paragraph", text: value, spans: [] });
const BASE = doc(
  marker(pid("seed", 0), "paragraph"),
  text(pid("seed", 1), "Alpha passage. Beta passage. Gamma passage. Delta passage. Epsilon passage."),
);

beforeAll(() => registerCommentIsland());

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

const scene = (initial: Doc = BASE, toolbar = false) => {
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
  const mounted = adapter({ agent: "reader", alloc: createAllocator("reader", 1_000), shelf: () => null })(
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

const submit = (form: HTMLFormElement): void => {
  form.dispatchEvent(new SubmitEvent("submit", { bubbles: true, cancelable: true }));
};

afterEach(() => {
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
    json: async () => ({
      runners: [
        { seat: "runner/only", machine: { repos: [], egress: "none" }, hasResumeArgv: false },
        { seat: "runner/overlap", machine: { repos: [], egress: "none" }, hasResumeArgv: true },
      ],
      running: [], runs: [], records: [],
    }),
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
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();
  expect(compose.value).toBe("@over");
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.fake.editor.dispatchRoot(buildRecordThread(
    mounted.fake.editor.doc, "peer", createAllocator("peer", 900),
  ).txn.ops);
  expect(mounted.fake.commits).toHaveLength(1);
  expect(mounted.margin.querySelector(".margin-mention-menu")).toBeNull();
  mounted.mounted.destroy();
});

test("each menu opening starts without stale runners and a malformed staff reading never promises one", async () => {
  const current = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("human testimony")]).doc;
  const fetcher = vi.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => ({ runners: [{ seat: "runner/fresh" }] }) } as Response)
    .mockResolvedValueOnce({ ok: true, json: async () => ({ runners: [{ machine: {} }] }) } as Response)
    .mockRejectedValueOnce(new Error("staff unavailable"));
  vi.stubGlobal("fetch", fetcher);
  const mounted = scene(current);
  (mounted.margin.querySelector(".margin-compose-door") as HTMLButtonElement).click();
  const compose = mounted.margin.querySelector(".margin-compose-input") as HTMLTextAreaElement;
  input(compose, "@");
  await vi.waitFor(() => expect(mounted.margin.textContent).toContain("runner/fresh"));
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));

  input(compose, "@");
  expect(mounted.margin.textContent).not.toContain("runner/fresh");
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect([...mounted.margin.querySelectorAll(".margin-mention-promise")].map((row) => row.textContent))
    .toEqual(["sees it next time they read", "sees it next time they read"]);
  compose.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  input(compose, "@");
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(mounted.margin.textContent).not.toContain("runner/fresh");
  expect(mounted.fake.commits).toHaveLength(0);
  mounted.mounted.destroy();
});

test("the native textarea menu chooses by keyboard or pointer and dismisses without changing text", async () => {
  const seeded = addThread(BASE, createAllocator("zoe", 100), "record", [paragraph("hello")]);
  vi.stubGlobal("fetch", vi.fn(async () => ({
    ok: true,
    json: async () => ({ runners: [{ seat: "runner/alpha" }, { seat: "runner/beta" }] }),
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
  (mounted.margin.querySelector(".margin-reply") as HTMLButtonElement).click();
  const reply = mounted.margin.querySelector(".margin-reply-input") as HTMLTextAreaElement;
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
    json: async () => ({ runners: [{ seat: "runner/fresh" }] }),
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

  (mounted.margin.querySelector(".margin-reply") as HTMLButtonElement).click();
  const reply = mounted.margin.querySelector(".margin-reply-input") as HTMLTextAreaElement;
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

test("one fresh derivation paints record threads first, exact-range clusters, the budget, and canonical obligation copy", () => {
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
    .toEqual(["TO THIS DOCUMENT", "IN THE TEXT · 5"]);
  expect(mounted.margin.querySelectorAll(".margin-register-record .margin-row")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-passage-group")?.textContent).toContain("2 threads");
  expect(mounted.margin.querySelector(".margin-show-all")?.textContent).toBe("Show all 6");
  expect(mounted.margin.querySelectorAll(".margin-waiting")).toHaveLength(1);
  expect(mounted.margin.textContent).toContain("waiting on you");
  expect(mounted.margin.textContent).not.toMatch(/your turn|needs you|awaits/i);
  expect((source.match(/readThreads\(editor\.doc\)/g) ?? [])).toHaveLength(1);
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

test("an open anchored card and its passage share owed, pointer, and keyboard association", () => {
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
  expect(anchor.tabIndex).toBe(0);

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
  anchor.focus();
  expect(card.classList).toContain("is-anchor-associated");
  anchor.blur();
  expect(card.classList).not.toContain("is-anchor-associated");

  openMarginThreads([record.handle]);
  expect(mounted.editorHost.querySelectorAll(".zthread-active")).toHaveLength(0);
  expect(mounted.margin.querySelector(`.margin-card[data-thread="${record.handle}"]`)).not.toBeNull();
  mounted.mounted.destroy();
  expect(anchor.hasAttribute("data-margin-owed")).toBe(false);
  expect(anchor.hasAttribute("tabindex")).toBe(false);
});

test("open cards fold long branches and render existing questions without a Choose door", () => {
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
  expect(mounted.margin.querySelectorAll(".margin-turn")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-turns-disclose")?.textContent).toBe("Show 2 hidden turns");
  (mounted.margin.querySelector(".margin-turns-disclose") as HTMLButtonElement).click();
  expect(mounted.margin.querySelectorAll(".margin-turn")).toHaveLength(4);
  expect(mounted.margin.querySelectorAll(".margin-turn.is-branch")).toHaveLength(2);

  openMarginThreads([question.handle]);
  expect(mounted.margin.textContent).toContain("Ship now or wait?");
  expect(mounted.margin.querySelectorAll(".margin-option")).toHaveLength(2);
  expect(mounted.margin.querySelector(".margin-option-recommended")?.textContent).toBe("Recommended");
  expect(mounted.margin.querySelector("[data-margin-option-tap], .margin-option-tap")).toBeNull();
  expect([...mounted.margin.querySelectorAll("button")].some((node) => node.textContent === "Choose")).toBe(false);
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

  (mounted.margin.querySelector(".margin-reply") as HTMLButtonElement).click();
  const reply = mounted.margin.querySelector(".margin-reply-input") as HTMLTextAreaElement;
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
