// @vitest-environment jsdom
// tools/newsprint/web/specimen.test.ts
//
// THE RECORD'S OWN ORPHAN. Thread 379.anVsaWFu is RESOLVED AND ORPHANED -- a gate that hunts
// it under "orphaned only" fails for the wrong reason. Fixture replica: txns=177 · atoms=12925
// · markOps=158 (a COPY; the live record was never written).
import { test, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { registerCommentIsland } from "@zettel/island-comment";
import { Client } from "../../collab-proto/src/client-core.ts";
import { classify, groupLine, ORPHAN_SENTENCE } from "./threads.ts";
import { renderMarginalia } from "./marginalia.ts";
import { renderPane } from "./pane.ts";

// Same registration every other reader in this suite performs (threads.test.ts, pane.test.ts,
// marginalia-visible.test.ts): `readThreads` decodes comment-thread islands through the type
// registry, which is empty until this runs. Without it every thread here reads as replies:[].
registerCommentIsland();

const HANDLE = "379.anVsaWFu";
// Read rather than `import ... with { type: "json" }`: import attributes are a portability bet
// across the loader/vitest/tsc trio, and this fixture is data, not a module.
const WEB_DIR = dirname(fileURLToPath(import.meta.url));
const specimen = JSON.parse(
  readFileSync(join(WEB_DIR, "fixtures/specimen.json"), "utf8"),
) as { base: unknown; txns: { name: string; json: string }[] };

test("the specimen is a resolved orphan — prove the fixture before the property", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const v = classify(c.doc).group.find((x) => x.thread.handle === HANDLE)!;
  expect(v.orphaned).toBe(true);
  expect(v.resolved).toBe(true);
  expect(v.thread.anchor!.to).toBe(v.thread.anchor!.from);
  expect(v.thread.replies.length, "there is a conversation to read").toBeGreaterThan(0);
});

test("it is reachable from the expanded group, and reads end to end", () => {
  const c = new Client("cc/m2-reader", JSON.stringify(specimen.base), specimen.txns);
  const railEl = document.createElement("aside");
  const paneEl = document.createElement("div");
  document.body.append(railEl, paneEl);
  const r = classify(c.doc);

  // It is counted in BOTH numbers, and listed once.
  expect(groupLine(r.counts)).toMatch(/ 1 orphaned$/);
  expect(r.group.filter((v) => v.thread.handle === HANDLE).length).toBe(1);

  renderMarginalia({ doc: c.doc, railEl, editorEl: document.createElement("div"), activeHandle: null, onOpen: () => {} });
  const entry = railEl.querySelector<HTMLElement>(`details.rail-group [data-thread="${HANDLE}"]`);
  expect(entry, "the orphan is IN the expanded group, not merely counted").not.toBe(null);

  const view = r.group.find((v) => v.thread.handle === HANDLE)!;
  renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => {} });
  expect(paneEl.textContent).toContain(ORPHAN_SENTENCE);
  for (const reply of view.thread.replies.filter((x) => !x.deleted)) {
    expect(paneEl.textContent, "every turn of the conversation is readable").toContain(reply.text.slice(0, 24));
  }
  expect(paneEl.textContent).not.toMatch(/detached|dead|lost|broken/);
});
