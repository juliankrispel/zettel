// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import type { Editor } from "@zettel/editor";
import { apply, createAllocator, doc, marker, pid, serialize, text, tx, type Op } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { buildResolve, readThreads } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountConversationFoot } from "./foot.ts";
import type { ComposerTarget } from "./composer.ts";

registerCommentIsland();

const PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";
const T0 = 1_785_000_000_000;

/** The Level 2 target: this thread, answering nobody in particular. */
const at = (thread: string): ComposerTarget => ({ thread, replyTo: null, answering: null });

/*
 * THE CLIENT'S AGENT IS `nik` AND THE SEAT IS `julian`, and that asymmetry is load-bearing --
 * `Client.replyMarkdown` authors every reply as the client's own agent, so a client built as
 * `julian` could never produce the state the owed label reads (somebody ELSE spoke last, naming
 * you). Copied from `zoom/mount.test.ts`'s own fixture, which learned it the hard way.
 */
const seeded = () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), PROSE)));
  const client = new Client("nik", base);
  const thread = client.comment(1, 8, "nik", T0).handle;
  return { client, thread };
};

let host: HTMLElement;
afterEach(() => { host?.remove(); });

const setup = (founder?: string) => {
  host = document.body.appendChild(document.createElement("div"));
  const { client, thread } = seeded();
  const dispatch = vi.fn((_ops: unknown) => { /* asserted per test; nothing is applied */ });
  const onRefusal = vi.fn();
  const editor = { get doc() { return client.doc; }, agent: "julian", dispatchRoot: dispatch } as unknown as Editor;
  const foot = mountConversationFoot({
    host,
    editor: () => editor,
    alloc: createAllocator("julian", 900),
    self: "julian",
    founder,
    onRefusal,
  });
  const render = (target: ComposerTarget | null): void =>
    foot.render(target, client.doc, (reply) => (reply === "" ? undefined : T0 + 5));
  return { foot, client, thread, dispatch, onRefusal, render };
};

const el = (selector: string): HTMLElement => host.querySelector<HTMLElement>(selector)!;

test("the record founder can resolve another seat's unaddressed conversation", () => {
  const { foot, render, client, thread, dispatch } = setup("julian");
  client.replyMarkdown(thread, "The suggested wording is accepted.", "test", T0 + 5);
  render(at(thread));
  expect(el(".zoom-foot-resolve").hidden).toBe(false);
  el(".zoom-foot-resolve").click();
  expect(dispatch).toHaveBeenCalledOnce();
  const emitted = dispatch.mock.calls[0]![0] as readonly Op[];
  const resolved = apply(client.doc, tx({ origin: "resolve", agent: "julian" }, ...emitted));
  expect(readThreads(resolved).find(t => t.handle === thread)?.resolved).toBe(true);
  foot.render(at(thread), resolved, () => undefined);
  expect(el(".zoom-foot-resolve").hidden).toBe(true);
});

test("no conversation, no row at all", () => {
  const { render } = setup();
  expect(host.hidden).toBe(true);
  render(null);
  expect(host.hidden).toBe(true);
});

/*
 * W9 CLAUSE 3, MIGRATED FROM `composer.test.ts` WHEN THE LABEL MOVED. The rest state must never
 * signal that a draft exists: only `composerOwed` -- a fact about the RECORD -- may show this row's
 * obligation dress. Nothing here can type into the composer any more (it is a different module and
 * a different host now), so the clause is gated the only way it still can be from here: nobody has
 * named this seat, and the row says nothing, whatever else is happening on the page.
 */
test("nothing owed prints no debt, and the row is still there for Resolve", () => {
  const { render, thread } = setup();
  render(at(thread));
  expect(host.hidden, "a conversation is open, so the row exists").toBe(false);
  expect(el(".zoom-foot-owed").hidden).toBe(true);
  expect(el(".zoom-foot-owed-dot").hidden).toBe(true);
  expect(el(".zoom-foot-reason").hidden).toBe(true);
  expect(el(".zoom-foot-resolve").hidden, "an unrelated reader cannot finish the ask").toBe(true);
});

/*
 * THE REASON IS PRINTED, NOT HIDDEN IN A `title`.
 *
 * That is the change board 2B8-0 makes to this sentence: the composer only ever carried "● waiting
 * on you" with "nik named you 2h ago" as a tooltip nobody hovers. On its own row there is width for
 * both, and the act it explains sits at the other end of it.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting `owed.hidden === false` passes with the reason
 * missing entirely -- which is exactly the state this row exists to end.
 */
test("the last turn naming this seat prints the debt AND its reason", () => {
  const { render, client, thread } = setup();
  client.replyMarkdown(thread, "@julian what do you think?", "test", T0 + 5);
  render(at(thread));
  expect(el(".zoom-foot-owed").hidden).toBe(false);
  expect(el(".zoom-foot-owed").textContent).toBe("waiting on you");
  expect(el(".zoom-foot-owed-dot").hidden).toBe(false);
  expect(el(".zoom-foot-reason").hidden).toBe(false);
  expect(el(".zoom-foot-reason").textContent).toContain("nik named you");
});

/*
 * RESOLVE WRITES A RESOLVE, FOR THIS THREAD.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT, and this one has two teeth. Asserting only that
 * `dispatchRoot` was called passes for any transaction at all -- a retract, a reply, an empty op
 * list. So the ops are compared against `buildResolve`'s own output for this handle, which also
 * pins the shape `buildResolve` returns: it is a BARE `Transaction`, not `{ txn, handle }` like
 * `buildReplyRich` beside it, and `.txn.ops` on it is `undefined` rather than an error.
 */
test("Resolve dispatches a resolve for the open conversation", () => {
  const { render, client, thread, dispatch, onRefusal } = setup();
  client.replyMarkdown(thread, "@julian Please finish this.", "test", T0 + 5);
  render(at(thread));
  el(".zoom-foot-resolve").click();

  expect(dispatch).toHaveBeenCalledTimes(1);
  const expected = buildResolve(client.doc, "julian", createAllocator("julian", 900), thread);
  expect(expected.ops, "buildResolve returns a bare Transaction").toBeInstanceOf(Array);
  expect(dispatch.mock.calls[0]![0]).toEqual(expected.ops);
  // A clean write clears any standing refusal rather than leaving one on screen.
  expect(onRefusal).toHaveBeenCalledWith();
});

/*
 * ...AND WHAT IT DISPATCHES REALLY RESOLVES.
 *
 * THE OPS APPLIED HERE ARE THE ONES THE BUTTON EMITTED, not a fresh `buildResolve` beside it. The
 * first draft of this test applied its own call and asserted the result -- which proves
 * `buildResolve` works and says nothing whatever about the control. It stayed green under a
 * mutation that dispatched `buildReopen`. Reading them back out of the mock is what makes it a
 * gate on this row rather than on marginalia.
 */
test("what the button dispatches is what marks the thread resolved", () => {
  const { render, client, thread, dispatch } = setup();
  client.replyMarkdown(thread, "@julian Please finish this.", "test", T0 + 5);
  render(at(thread));
  expect(readThreads(client.doc).find((t) => t.handle === thread)!.resolved).toBe(false);

  el(".zoom-foot-resolve").click();
  expect(dispatch).toHaveBeenCalledTimes(1);
  const emitted = dispatch.mock.calls[0]![0] as readonly Op[];
  const after = apply(client.doc, tx({ origin: "resolve", agent: "julian" }, ...emitted));
  expect(readThreads(after).find((t) => t.handle === thread)!.resolved).toBe(true);
});

// A CONVERSATION THAT IS FINISHED OFFERS NOTHING TO FINISH. The act disappearing is the only
// feedback a resolve gets, and a "Resolve" standing over a resolved thread would be a control
// saying something untrue that writes a value the record already holds.
test("an already-resolved conversation has no Resolve", () => {
  const { thread } = setup();
  host.remove();
  host = document.body.appendChild(document.createElement("div"));
  const { client, thread: live } = seeded();
  const resolved = apply(
    client.doc,
    buildResolve(client.doc, "julian", createAllocator("julian", 901), live),
  );
  const foot = mountConversationFoot({
    host,
    editor: () => ({ doc: resolved, agent: "julian", dispatchRoot: () => {} }) as unknown as Editor,
    alloc: createAllocator("julian", 902),
    self: "julian",
    onRefusal: () => {},
  });
  foot.render(at(live), resolved, () => undefined);
  expect(el(".zoom-foot-resolve").hidden).toBe(true);
  foot.destroy();
  expect(thread).not.toBe("");
});

test("destroy empties the host and stops listening", () => {
  const { foot, render, thread, dispatch } = setup();
  render(at(thread));
  const button = el(".zoom-foot-resolve");
  foot.destroy();
  expect(host.children).toHaveLength(0);
  button.click();
  expect(dispatch).not.toHaveBeenCalled();
});


test("walk 9a: an unrelated viewer cannot Resolve", () => {
  const { render, thread, dispatch } = setup("nik");
  render(at(thread));
  expect(el(".zoom-foot-resolve").hidden).toBe(true);
  el(".zoom-foot-resolve").click();
  expect(dispatch).not.toHaveBeenCalled();
});


test("walk 9a: opener may resolve after somebody else's unaddressed answer", () => {
  const { client, thread } = seeded();
  host = document.body.appendChild(document.createElement("div"));
  const foot = mountConversationFoot({ host, editor: () => null, alloc: createAllocator("nik", 900), self: "nik", onRefusal: () => {} });
  foot.render(at(thread), client.doc, () => undefined);
  expect(el(".zoom-foot-resolve").hidden).toBe(false);
  foot.destroy();
});
