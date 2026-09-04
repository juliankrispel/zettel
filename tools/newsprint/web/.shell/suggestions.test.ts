// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { createAllocator, apply, applyOp, doc, marker, materialize, pid, spliceAt, text } from "@zettel/model";
import { walkBlocks } from "@zettel/editor";
import { buildAccept, buildReject, buildResolve, buildSuggestion, readThreads } from "@zettel/marginalia";
import { afterEach, expect, test, vi } from "vitest";
import { createEditorMount } from "../editor-mount.ts";
import { withShellSuggestions } from "./suggestions.ts";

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
  document.body.innerHTML = '<main id="document-region"><div id="editor"></div></main>';
  const refusals: (string | undefined)[] = [];
  const commits = vi.fn();
  const editor = withShellSuggestions(createEditorMount)({
    agent,
    alloc: createAllocator(agent, 1_000),
    shelf: () => null,
  })(record, document.getElementById("editor")!, {
    onCommit: commits,
    onPassageArrival: vi.fn(),
    onRefusal: (reason) => refusals.push(reason),
  });
  return { editor, host: document.getElementById("editor")!, refusals, commits };
};

afterEach(() => document.documentElement.replaceChildren(document.createElement("head"), document.createElement("body")));

test("suggestions.css keeps proposal identity, action, and vanished-warning meanings separate", () => {
  const css = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/suggestions.css"), "utf8");
  expect(css).not.toMatch(/#[0-9a-f]{3,8}\b|rgba?\(|hsla?\(/i);
  expect(css).not.toContain("--obligation");
  expect(css).toMatch(/\.suggestion-seat\s*\{[^}]*color:\s*var\(--identity\)/s);
  expect(css).toMatch(/\.suggestion-decision\.is-vanished\s*\{[^}]*color:\s*var\(--warning\)/s);
  expect(css).not.toMatch(/\[data-toolbar-treatment=[^\]]+\]\s*\{/);
  expect([...css.matchAll(/font-family:\s*([^;]+);/g)]
    .every((match) => match[1]!.trim().startsWith("var("))).toBe(true);
  expect([...css.matchAll(/border-radius:\s*([^;]+);/g)]
    .every((match) => match[1]!.trim().startsWith("var("))).toBe(true);
});

test("an open proposal keeps its inline ink and gets one identity-labelled decision card", () => {
  const { record, handle } = proposal(
    "The quick brown fox crosses the quiet yard.",
    "The swift brown fox crosses the quiet yard.",
  );
  const scene = mount(record);

  expect([...scene.host.querySelectorAll(`del[data-z-suggestion="${handle}"]`)]
    .map((element) => element.textContent).join("")).toBe("quck");
  expect([...scene.host.querySelectorAll(`ins[data-z-suggestion="${handle}"]`)]
    .map((element) => element.textContent).join("")).toBe("swft");
  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  expect(card).not.toBeNull();
  expect(card.getAttribute("data-z-card-part")).toBe("true");
  expect(card.getAttribute("contenteditable")).toBe("false");
  expect(card.getAttribute("role")).toBe("group");
  expect(card.getAttribute("aria-label")).toBe("Suggested edit by archivist/claude");
  expect(card.querySelector(".suggestion-seat")?.textContent).toBe("archivist/claude");
  expect(card.querySelector(".suggestion-position")?.textContent).toBe("1 OF 1");
  expect(card.querySelector('[data-toolbar-treatment="accept"]')?.textContent).toBe("Accept");
  expect(card.querySelector('[data-toolbar-treatment="reject"]')?.textContent).toBe("Reject");
  expect(card.textContent).not.toMatch(/waiting on you/i);
  expect(document.head.querySelector('link[data-shell-suggestions]')?.getAttribute("href")).toBe("./suggestions.css");

  scene.editor.destroy();
});

test("an arriving proposal updates the queue without stealing the active card", () => {
  const { record, handle } = proposal(
    "The first paragraph keeps its selected proposal active for review.",
    "The first paragraph keeps its chosen proposal active for review.",
  );
  const scene = mount(record);
  const block = walkBlocks(scene.editor.doc)[0]!;
  const incoming = buildSuggestion(
    scene.editor.doc,
    "cc/new-arrival",
    createAllocator("cc/new-arrival", 2_000),
    block.contentStart,
    block.contentStart + block.text.length,
    block.text.replace("review", "inspection"),
  );

  scene.editor.applyExternal(incoming.txn);

  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(handle);
  expect(scene.host.querySelector(".suggestion-position")?.textContent).toBe("1 OF 2");
  expect(scene.commits).not.toHaveBeenCalled();

  scene.editor.destroy();
});

test("the generic card part survives reconcile after tracked text without entering the model reading", () => {
  const { record, handle } = proposal(
    "The quick brown fox crosses the quiet yard.",
    "The swift brown fox crosses the quiet yard.",
  );
  const scene = mount(record);
  const before = materialize(scene.editor.doc);

  scene.editor.dispatchRoot(spliceAt(scene.editor.doc, materialize(scene.editor.doc).length, 0, [
    text(pid("julian", 9_000), "!"),
  ]));

  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  const block = card.closest<HTMLElement>("[data-z]")!;
  expect(block.lastElementChild).toBe(card);
  expect(materialize(scene.editor.doc)).toBe(`${before}!`);
  expect(materialize(scene.editor.doc)).not.toContain("SUGGESTED EDIT");

  scene.editor.destroy();
  expect(scene.host.querySelector("[data-shell-suggestion-card]")).toBeNull();
  expect(document.head.querySelector("link[data-shell-suggestions]")).toBeNull();
});

test("a proposal covering more than half the block shows its result and a read-only prior-text toggle", () => {
  const { record, handle } = proposal(
    "This paragraph records the old account in a deliberately long and unmistakable form.",
    "A wholly different account now replaces every material claim in the passage.",
  );
  const scene = mount(record);
  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  const meta = card.querySelector<HTMLElement>(".suggestion-meta")!;

  expect(meta.textContent).toBe("proposed by archivist/claude — replaces the paragraph · show what it was");
  expect(card.querySelector(".suggestion-diff")).toBeNull();
  expect(card.querySelector(".suggestion-decision")).toBeNull();
  expect(scene.host.querySelectorAll(`del[data-z-suggestion="${handle}"].is-suggestion-hidden`).length)
    .toBeGreaterThan(0);
  expect(scene.host.querySelectorAll(`ins[data-z-suggestion="${handle}"].is-suggestion-plain`).length)
    .toBeGreaterThan(0);

  const toggle = card.querySelector<HTMLButtonElement>(".suggestion-view-toggle")!;
  toggle.click();
  expect(toggle.textContent).toBe("show the proposed version");
  expect(toggle.getAttribute("aria-expanded")).toBe("true");
  expect(scene.host.querySelectorAll(`ins[data-z-suggestion="${handle}"].is-suggestion-hidden`).length)
    .toBeGreaterThan(0);
  expect(scene.host.querySelectorAll(`del[data-z-suggestion="${handle}"].is-suggestion-plain`).length)
    .toBeGreaterThan(0);
  expect(scene.commits).not.toHaveBeenCalled();

  scene.editor.destroy();
});

test("a proposal covering exactly half the current block remains inline", () => {
  const { record, handle } = proposal("abcdEF", "abcdXY");
  const scene = mount(record);

  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  expect(card.querySelector(".suggestion-view-toggle")).toBeNull();
  expect(scene.host.querySelector(`[data-z-suggestion="${handle}"].is-suggestion-hidden`)).toBeNull();
  expect(scene.host.querySelector(`[data-z-suggestion="${handle}"].is-suggestion-plain`)).toBeNull();

  scene.editor.destroy();
});

test("Accept decides the current proposal through one editor dispatch", () => {
  const before = "The quick brown fox crosses the quiet yard.";
  const after = "The quick brown fox crosses the garden yard.";
  const { record, handle } = proposal(before, after);
  const scene = mount(record);

  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!.click();

  expect(scene.commits).toHaveBeenCalledOnce();
  expect(scene.commits.mock.calls[0]?.[1]).toEqual({ origin: "dispatch" });
  expect(materialize(scene.editor.doc).slice(1)).toBe(after);
  expect(readThreads(scene.editor.doc).find((thread) => thread.handle === handle)?.proposal?.status)
    .toBe("accepted");
  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  expect(card.querySelector(".suggestion-decision")?.textContent).toBe("accepted by julian");
  expect(card.querySelector("[data-toolbar-treatment]")).toBeNull();
  expect(scene.refusals).toEqual([undefined]);

  scene.editor.destroy();
});

test("Reject keeps the original text and removes the decision actions", () => {
  const before = "The quick brown fox crosses the quiet yard.";
  const { record, handle } = proposal(before, "The quick brown fox crosses the garden yard.");
  const scene = mount(record);

  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="reject"]')!.click();

  expect(scene.commits).toHaveBeenCalledOnce();
  expect(materialize(scene.editor.doc).slice(1)).toBe(before);
  expect(readThreads(scene.editor.doc).find((thread) => thread.handle === handle)?.proposal?.status)
    .toBe("rejected");
  const card = scene.host.querySelector<HTMLElement>(`[data-shell-suggestion-card="${handle}"]`)!;
  expect(card.querySelector(".suggestion-decision")?.textContent).toBe("rejected by julian");
  expect(card.querySelector("[data-toolbar-treatment]")).toBeNull();
  expect(card.querySelector(".suggestion-next")).toBeNull();

  scene.editor.destroy();
});

test("a decided card stays visible until Next advances to the remaining open proposal", () => {
  const first = "First paragraph has a proposed small revision.";
  const second = "Second paragraph has another proposed small revision.";
  const base = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), first),
    marker(pid("julian", 100), "paragraph"),
    text(pid("julian", 101), second),
  );
  const a = buildSuggestion(base, "cc/first", createAllocator("cc/first", 500), 1, first.length + 1,
    first.replace("small", "minor"));
  const one = apply(base, a.txn);
  const secondBlock = walkBlocks(one).find((block) => block.key.startsWith("100."))!;
  const b = buildSuggestion(one, "cc/second", createAllocator("cc/second", 700),
    secondBlock.contentStart, secondBlock.contentStart + secondBlock.text.length,
    second.replace("small", "minor"));
  const scene = mount(apply(one, b.txn));

  scene.host.querySelector<HTMLButtonElement>('[data-toolbar-treatment="accept"]')!.click();
  expect(scene.host.querySelector(".suggestion-decision")?.textContent).toBe("accepted by julian");
  expect(scene.host.querySelector(".suggestion-position")?.textContent).toBe("ACCEPTED");
  scene.host.querySelector<HTMLButtonElement>(".suggestion-next")!.click();
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(b.handle);
  expect(scene.host.querySelector(".suggestion-position")?.textContent).toBe("1 OF 1");

  scene.editor.destroy();
});

test("the review queue sequences proposals without turning Skip into Reject", () => {
  const first = "First paragraph keeps enough unchanged words for an inline proposal.";
  const second = "Second paragraph also keeps enough unchanged words for an inline proposal.";
  const base = doc(
    marker(pid("julian", 0), "paragraph"),
    text(pid("julian", 1), first),
    marker(pid("julian", 100), "paragraph"),
    text(pid("julian", 101), second),
  );
  const a = buildSuggestion(base, "z-proposer", createAllocator("z-proposer", 500), 1, first.length + 1,
    first.replace("inline", "small"));
  const one = apply(base, a.txn);
  const secondBlock = walkBlocks(one).find((block) => block.key.startsWith("100."))!;
  const b = buildSuggestion(one, "a-proposer", createAllocator("a-proposer", 700),
    secondBlock.contentStart, secondBlock.contentStart + secondBlock.text.length,
    second.replace("inline", "minor"));
  const scene = mount(apply(one, b.txn));

  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(a.handle);
  expect(scene.host.querySelector(".suggestion-position")?.textContent).toBe("1 OF 2");

  scene.host.querySelector<HTMLButtonElement>(".suggestion-next")!.click();
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(b.handle);
  expect(scene.host.querySelector(".suggestion-position")?.textContent).toBe("2 OF 2");

  scene.host.querySelector<HTMLButtonElement>(".suggestion-skip")!.click();
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(a.handle);
  scene.host.querySelector<HTMLElement>(`[data-z-suggestion="${b.handle}"]`)!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(b.handle);
  expect(readThreads(scene.editor.doc).filter((thread) => thread.proposal?.status === "open")).toHaveLength(2);
  expect(scene.commits).not.toHaveBeenCalled();

  scene.editor.destroy();
});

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
  stale.click();

  expect(scene.commits).toHaveBeenCalledOnce();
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
    .toBe("rejected by nik, but the kept text was since removed");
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
    .toBe("accepted by zoe, but the accepted text was since removed");

  scene.editor.destroy();
});

test("only the active overlapping proposal owns the large alternate reading", () => {
  const before = "The original paragraph is deliberately long enough to make one tiny revision remain inline.";
  const base = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), before));
  const large = buildSuggestion(base, "z-proposer", createAllocator("z-proposer", 100), 1, before.length + 1,
    "A completely different and substantial replacement now occupies this whole paragraph instead.");
  const small = buildSuggestion(base, "a-proposer", createAllocator("a-proposer", 200), 1, before.length + 1,
    before.replace("tiny", "minor"));
  const scene = mount(apply(apply(base, large.txn), small.txn));

  scene.host.querySelector<HTMLElement>(`[data-z-suggestion="${large.handle}"]`)!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(large.handle);
  expect(scene.host.querySelectorAll(`[data-z-suggestion="${large.handle}"].is-suggestion-hidden`).length)
    .toBeGreaterThan(0);
  expect(scene.host.querySelector(`[data-z-suggestion="${small.handle}"].is-suggestion-hidden`)).toBeNull();
  expect(scene.host.querySelector(`[data-z-suggestion="${small.handle}"].is-suggestion-plain`)).toBeNull();

  scene.host.querySelector<HTMLElement>(`[data-z-suggestion="${small.handle}"]`)!
    .dispatchEvent(new MouseEvent("click", { bubbles: true }));
  expect(scene.host.querySelector<HTMLElement>("[data-shell-suggestion-card]")?.dataset["shellSuggestionCard"])
    .toBe(small.handle);
  expect(scene.host.querySelector(`[data-z-suggestion="${large.handle}"].is-suggestion-hidden`)).toBeNull();
  expect(scene.host.querySelector(`[data-z-suggestion="${large.handle}"].is-suggestion-plain`)).toBeNull();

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
  expect(scene.host.querySelector(".suggestion-decision")?.textContent).toBe("accepted by julian");

  scene.editor.destroy();
});

test("the shell adapter has one proposal reader and no parallel write or obligation path", () => {
  const source = readFileSync(resolve(process.cwd(), "tools/newsprint/web/.shell/suggestions.ts"), "utf8");
  expect(source.match(/readThreads\(/g)).toHaveLength(1);
  expect(source).toContain("editor.dispatchRoot(txn.ops)");
  expect(source).not.toMatch(/\bClient\b|\bWriter\b|\bfetch\s*\(|\bMCP\b|unansweredFor|waiting on you/);
});
