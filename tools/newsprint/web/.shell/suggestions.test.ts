// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAllocator, apply, applyOp, doc, marker, materialize, pid, spliceAt, text } from "@zettel/model";
import { walkBlocks } from "@zettel/editor";
import { buildComment, buildReplyRich, buildRetractThread, buildAccept, buildReject, buildResolve, buildSuggestion, readThreads } from "@zettel/marginalia";
import { afterEach, expect, test, vi } from "vitest";
import { createEditorMount } from "../editor-mount.ts";
import { withShellMargin, openMarginThreads } from "./margin.ts";

const proposal = (before: string, after: string) => {
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), before));
  const built = buildSuggestion(
    base,
    "archivist/claude",
    createAllocator("archivist/claude", 100),
    1,
    before.length + 1,
    after,
  );
  return { record: apply(base, built.txn), handle: built.handle };
};

const mount = (record: ReturnType<typeof proposal>["record"], agent = "julian") => {
  document.body.innerHTML = '<main id="document-region"><div id="editor"></div><aside id="margin"></aside></main>';
  const refusals: (string | undefined)[] = [];
  const commits = vi.fn();
  const editor = withShellMargin(createEditorMount)({
    agent,
    alloc: createAllocator(agent, 1_000),
    shelf: () => null,
  })(record, document.getElementById("editor")!, {
    onCommit: commits,
    onPassageArrival: vi.fn(),
    onRefusal: (reason) => refusals.push(reason),
  });
  openMarginThreads([readThreads(record)[0]!.handle]);
  return { editor, host: document.getElementById("margin")!, refusals, commits };
};

afterEach(() => document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body")));

test("a losing liveness bid is refused whole before editor dispatch", () => {
  const before = "The paragraph remains under Julian's standing stamp.";
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), before));
  const ids = Array.from({ length: before.length }, (_, index) => pid("julian", index + 1));
  const stamped = applyOp(
    applyOp(base, { op: "splice", deleteIds: ids, livenessId: pid("julian", 200) }),
    { op: "splice", deleteIds: [], reviveIds: ids, livenessId: pid("julian", 201) },
  );
  const built = buildSuggestion(stamped, "archivist/claude", createAllocator("archivist/claude", 300),
    1, before.length + 1, "A replacement account offered for the paragraph.");
  const scene = mount(apply(stamped, built.txn), "cc/decider");

  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!.click();

  expect(scene.commits).not.toHaveBeenCalled();
  expect(scene.refusals).toHaveLength(1);
  expect(scene.refusals[0]).toMatch(/^zettel accept: .*held by julian.*Nothing was written\.$/);
  expect(readThreads(scene.editor.doc).find((thread) => thread.handle === built.handle)?.proposal?.status)
    .toBe("open");
  expect(scene.host.querySelector(`[data-shell-suggestion-card="${built.handle}"]`)).not.toBeNull();

  scene.editor.destroy();
});

test("a stale decision control re-reads the current doc and reports the standing decision", () => {
  const { record } = proposal(
    "The quick brown fox crosses the quiet yard.",
    "The quick brown fox crosses the garden yard.",
  );
  const scene = mount(record);
  const stale = scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!;

  stale.click();
  expect(document.querySelector("#editor .suggestion-landed")).not.toBeNull();
  stale.click();

  expect(scene.commits).toHaveBeenCalledOnce();
  expect(scene.host.querySelector(".suggestion-original summary")?.textContent).toBe("View change");
  expect(scene.host.querySelector(".suggestion-original")?.textContent).toContain("The quick brown fox crosses the garden yard.");
  expect(scene.refusals).toHaveLength(2);
  expect(scene.refusals[1]).toMatch(/already accepted by julian.*nothing was written/i);

  scene.editor.destroy();
});

test("concurrent accept and reject converge in both orders and show the vanished kept text", () => {
  const before = "The old paragraph has no words in common.";
  const { record, handle } = proposal(before, "Completely novel replacement language appears here.");
  const accepted = buildAccept(record, "julian", createAllocator("julian", 2_000), handle);
  const rejected = buildReject(record, "nik", createAllocator("nik", 3_000), handle);
  const acceptThenReject = apply(apply(record, accepted), rejected);
  const rejectThenAccept = apply(apply(record, rejected), accepted);

  expect(materialize(acceptThenReject)).toBe(materialize(rejectThenAccept));
  for (const current of [acceptThenReject, rejectThenAccept]) {
    const reading = readThreads(current).find((thread) => thread.handle === handle)!.proposal!;
    expect(reading).toMatchObject({ status: "rejected", decidedBy: "nik", survives: false });
    expect(reading.inserts).toEqual([]);
    expect(reading.deletes).toEqual([]);
  }

  const scene = mount(acceptThenReject);
  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  expect(card.querySelector(".suggestion-decision")?.textContent)
    .toBe("Rejected by nik, but the kept text was since removed");
  expect(card.querySelector(".suggestion-decision")?.classList).toContain("is-vanished");
  expect(card.querySelector("[data-toolbar-treatment]")).toBeNull();

  scene.editor.destroy();
});

test("the accepted concurrent winner says when its accepted text vanished", () => {
  const { record, handle } = proposal(
    "The old paragraph has no words in common.",
    "Completely novel replacement language appears here.",
  );
  const accepted = buildAccept(record, "zoe", createAllocator("zoe", 2_000), handle);
  const rejected = buildReject(record, "nik", createAllocator("nik", 3_000), handle);
  const scene = mount(apply(apply(record, accepted), rejected));

  expect(scene.host.querySelector(".suggestion-decision")?.textContent)
    .toBe("Accepted by zoe, but the accepted text was since removed");

  scene.editor.destroy();
});

test("decisions built from the current doc preserve human text inside either proposal span", () => {
  for (const kind of ["inserts", "deletes"] as const) {
    for (const verb of ["accept", "reject"] as const) {
      const { record, handle } = proposal(
        "The quick brown fox crosses the quiet yard.",
        "The swift brown fox crosses the garden yard.",
      );
      const span = readThreads(record).find((thread) => thread.handle === handle)!.proposal![kind][0]!;
      const typed = applyOp(record, spliceAt(record, span.from + 1, 0, [text(pid("julian", 500), "HUMAN")]));
      const scene = mount(typed);

      scene.host.querySelector<HTMLButtonElement>(`[data-toolbar-treatment="${verb}"]`)!.click();

      expect(materialize(scene.editor.doc), `${verb} with human text inside ${kind}`).toContain("HUMAN");
      scene.editor.destroy();
    }
  }
});

test("resolution and proposal decision remain independent", () => {
  const { record, handle } = proposal(
    "The quick brown fox crosses the quiet yard.",
    "The quick brown fox crosses the garden yard.",
  );
  const resolved = apply(record, buildResolve(record, "julian", createAllocator("julian", 800), handle));
  const scene = mount(resolved);

  expect(scene.host.querySelector('[data-toolbar-treatment="accept"]')).not.toBeNull();
  expect(scene.host.querySelector('[data-toolbar-treatment="reject"]')).not.toBeNull();
  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!.click();

  const thread = readThreads(scene.editor.doc).find((candidate) => candidate.handle === handle)!;
  expect(thread.resolved).toBe(true);
  expect(thread.proposal?.status).toBe("accepted");
  expect(scene.host.querySelector(".suggestion-decision")?.textContent).toBe("Accepted by julian");

  scene.editor.destroy();
});


test("clean comparison and Original disclosure share the card, and reading writes nothing", () => {
  const before = "The quick brown fox crosses the quiet yard.";
  const after = "The swift brown fox crosses the garden yard.";
  const { record } = proposal(before, after);
  const scene = mount(record);
  expect(scene.host.querySelector(".margin-quote")?.textContent).toBe(`on “${before}”`);
  expect(scene.host.querySelector(".margin-card .margin-seat")?.textContent).toBe("archivist/claude");
  expect(scene.host.querySelector(".suggestion-proposed")?.textContent).toBe(after);
  expect(scene.host.querySelector(".suggestion-original p")?.textContent).toBe(before);
  const original = scene.host.querySelector<HTMLDetailsElement>(".suggestion-original")!;
  original.open = true;
  original.dispatchEvent(new Event("toggle"));
  scene.host.querySelector<HTMLButtonElement>(".margin-reply-door")!.click();
  const input = scene.host.querySelector<HTMLTextAreaElement>(".margin-reply-input")!;
  input.value = "Draft survives";
  input.dispatchEvent(new Event("input"));
  scene.editor.refresh();
  expect(scene.host.querySelector<HTMLDetailsElement>(".suggestion-original")?.open).toBe(true);
  expect(scene.host.querySelector<HTMLTextAreaElement>(".margin-reply-input")?.value).toBe("Draft survives");
  expect([...scene.host.querySelectorAll(".margin-card button")].map((b) => b.textContent)).toEqual(["Accept", "Reject"]);
  expect(scene.commits).not.toHaveBeenCalled();
  scene.editor.destroy();
});

test("new suggestions stay visible in a contracted conversation, and a removed parent falls back to its own card", () => {
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), "the quick brown fox"));
  const alloc = createAllocator("julian", 100);
  const opened = buildComment(base, "julian", alloc, 1, 20);
  let current = apply(base, opened.txn);
  for (const text of ["First request", "Observation", "Another observation", "Please propose wording"])
    current = apply(current, buildReplyRich(current, "julian", alloc, opened.handle, [{ text, spans: [] }]));
  const target = readThreads(current)[0]!.replies.at(-1)!.handle;
  const first = buildSuggestion(current, "bot", createAllocator("bot", 100), 1, 20,
    "the slow brown fox", "First proposal", { thread: opened.handle, replyTo: target });
  current = apply(current, first.txn);
  const scene = mount(current);
  openMarginThreads([first.handle, opened.handle]);
  expect(scene.host.querySelectorAll(".margin-card")).toHaveLength(1);
  expect(scene.host.querySelectorAll(".margin-turn")).toHaveLength(2);
  expect(scene.host.querySelector(".margin-turns-disclose")?.textContent).toBe("Show 3 hidden turns");
  expect(scene.host.querySelector(".suggestion-card")?.closest(".margin-turn")?.textContent).toContain("First proposal");
  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!.click();
  const second = buildSuggestion(scene.editor.doc, "bot2", createAllocator("bot2", 200), 1, 19,
    "the slow brown pug", "Second proposal", { thread: opened.handle });
  scene.editor.applyExternal(second.txn);
  openMarginThreads([second.handle]);
  expect(scene.host.querySelectorAll(".margin-card")).toHaveLength(1);
  expect(scene.host.querySelectorAll(".suggestion-card")).toHaveLength(2);
  expect(scene.host.querySelectorAll(".margin-turn")).toHaveLength(3);
  expect(scene.host.querySelector(".margin-turns-disclose")?.textContent).toBe("Show 3 hidden turns");
  expect(scene.host.querySelectorAll('[data-toolbar-treatment="accept"]')).toHaveLength(1);
  scene.editor.applyExternal(buildRetractThread(scene.editor.doc, "julian", alloc, opened.handle));
  openMarginThreads([second.handle]);
  expect(scene.host.querySelector<HTMLElement>(".margin-card")?.dataset["thread"]).toBe(second.handle);
  expect(scene.host.querySelector(".margin-card .margin-seat")?.textContent).toBe("bot2");
  expect(scene.host.querySelector('[data-toolbar-treatment="accept"]')).not.toBeNull();
  scene.editor.destroy();
});

test("the suggestion view shares the margin reader and the existing dispatch door", () => {
  const source = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/suggestions.ts"), "utf8");
  expect(source).not.toContain("readThreads(");
  expect(source).toContain("editor.dispatchRoot(txn.ops)");
  expect(source).not.toMatch(/\bClient\b|\bWriter\b|\bfetch\s*\(|unansweredFor/);
});
