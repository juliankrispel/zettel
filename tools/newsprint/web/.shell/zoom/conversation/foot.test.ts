// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { doc, marker, pid, serialize, text } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { mountConversationFoot } from "./foot.ts";
import type { ComposerTarget } from "./composer.ts";

registerCommentIsland();

// THE FOOT IS A READING, NOT AN ACT (2026-09-21). Resolve moved into the composer's send menu, so
// what is left here is one sentence: what this conversation owes this seat, and why. The rules
// about WHO may resolve moved with the act -- `canResolve` in compose.ts, tested in compose.test.ts.

const PROSE = "Insulin is a peptide hormone produced by the beta cells of the pancreas.";
const T0 = 1_785_000_000_000;

const at = (thread: string): ComposerTarget => ({ thread, replyTo: null, answering: null });

/*
 * THE CLIENT'S AGENT IS `nik` AND THE SEAT IS `julian`, and that asymmetry is load-bearing --
 * `Client.replyMarkdown` authors every reply as the client's own agent, so a client built as
 * `julian` could never produce the state the owed label reads (somebody ELSE spoke last, naming
 * you).
 */
const seeded = () => {
  const base = serialize(doc(marker(pid("nik", 0), "paragraph"), text(pid("nik", 1), PROSE)));
  const client = new Client("nik", base);
  const thread = client.comment(1, 8, "nik", T0).handle;
  return { client, thread };
};

let host: HTMLElement;
afterEach(() => { host?.remove(); });

const setup = () => {
  host = document.body.appendChild(document.createElement("div"));
  const { client, thread } = seeded();
  const foot = mountConversationFoot({ host, self: "julian" });
  const render = (target: ComposerTarget | null): void =>
    foot.render(target, client.doc, (reply) => (reply === "" ? undefined : T0 + 5));
  return { foot, client, thread, render };
};

const el = (selector: string): HTMLElement => host.querySelector<HTMLElement>(selector)!;

test("no conversation, no row at all", () => {
  const { render } = setup();
  expect(host.hidden).toBe(true);
  render(null);
  expect(host.hidden).toBe(true);
});

/*
 * NOTHING OWED, NO ROW. While Resolve lived here the row stayed standing with nothing to say, so
 * it could hold the act -- which is the lone "Resolve" under an otherwise empty strip Julian
 * photographed on 2026-09-21. The act has its own home now, so silence is an empty row's whole
 * content and the row goes away.
 *
 * W9 CLAUSE 3 still rides on this: the rest state must never signal that a draft exists. Only
 * `composerOwed` -- a fact about the RECORD -- may raise this row.
 */
test("nothing owed, no row -- the strip does not stand empty", () => {
  const { render, thread } = setup();
  render(at(thread));
  expect(host.hidden).toBe(true);
});

/*
 * THE REASON IS PRINTED, NOT HIDDEN IN A `title`.
 *
 * A WEAKER VERSION WOULD NOT CATCH IT. Asserting `owed.hidden === false` passes with the reason
 * missing entirely -- which is exactly the state this row exists to end.
 */
test("the last turn naming this seat prints the debt AND its reason", () => {
  const { render, client, thread } = setup();
  client.replyMarkdown(thread, "@julian what do you think?", "test", T0 + 5);
  render(at(thread));
  expect(host.hidden).toBe(false);
  expect(el(".zoom-foot-owed").textContent).toBe("waiting on you");
  expect(el(".zoom-foot-reason").textContent).toContain("nik named you");
  expect(el(".zoom-foot-owed").getAttribute("aria-label")).toContain("nik named you");
});

// THE ROW CATCHES UP ON ITS OWN. The reply that first names this seat may land while the reader is
// looking at the conversation; `render` is called on every commit and re-reads the debt.
test("a debt that arrives mid-conversation raises the row without a navigation", () => {
  const { render, client, thread } = setup();
  render(at(thread));
  expect(host.hidden).toBe(true);
  client.replyMarkdown(thread, "@julian one more thing", "test", T0 + 9);
  render(at(thread));
  expect(host.hidden).toBe(false);
});

// NO ACT LIVES HERE ANY MORE. A second Resolve would be a second thing to learn, which is what
// moving it into the send menu was for.
test("the row carries no button of its own", () => {
  const { render, client, thread } = setup();
  client.replyMarkdown(thread, "@julian please finish this", "test", T0 + 5);
  render(at(thread));
  expect(host.querySelectorAll("button")).toHaveLength(0);
});

test("destroy empties the host", () => {
  const { foot, render, client, thread } = setup();
  client.replyMarkdown(thread, "@julian please finish this", "test", T0 + 5);
  render(at(thread));
  foot.destroy();
  expect(host.children).toHaveLength(0);
});
