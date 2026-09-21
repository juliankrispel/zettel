// @vitest-environment jsdom
// TYPING MUST NOT RE-READ THE RECORD. `canResolve` walks every thread in the document, and the
// composer repaints its send control on every keystroke: unguarded, that product is the
// quadratic-reading class that once cost ~100ms per keystroke on this page
// (docs: "reading was quadratic in history"). The memo in composer.ts keys on the Doc's identity,
// and this gate is what keeps it honest -- a timing assertion would only flake.
import { afterEach, expect, test, vi } from "vitest";
import { apply, createAllocator, doc, marker, pid, text } from "@zettel/model";
import { buildRecordThread } from "@zettel/marginalia";
import { registerCommentIsland } from "@zettel/island-comment";
import type { Editor } from "@zettel/editor";
import * as compose from "./compose.ts";
import { mountComposer } from "./composer.ts";
import type { ComposerTarget } from "./composer.ts";

vi.mock("./compose.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./compose.ts")>();
  return { ...actual, canResolve: vi.fn(actual.canResolve) };
});

registerCommentIsland();

let host: HTMLElement;
afterEach(() => { host?.remove(); vi.restoreAllMocks(); });

const at = (thread: string): ComposerTarget => ({ thread, replyTo: null, answering: null });

test("typing repaints the send control without re-reading the record's threads", () => {
  host = document.body.appendChild(document.createElement("div"));
  const alloc = createAllocator("julian", 1);
  let live = doc(marker(pid("seed", 0), "paragraph"), text(pid("seed", 1), "old wording"));
  const opened = buildRecordThread(live, alloc.agent, alloc);
  live = apply(live, opened.txn);
  const editor = { get doc() { return live; }, agent: "julian", dispatchRoot: () => {} } as unknown as Editor;
  const composer = mountComposer({ host, editor: () => editor, alloc, self: "julian", onRefusal: () => {} });
  try {
    composer.setThread(at(opened.handle));
    const asked = vi.mocked(compose.canResolve).mock.calls.length;
    for (const letter of "a reply typed one key at a time") composer.insertText(letter);
    // The doc did not change while typing, so the answer was read once and reused.
    expect(vi.mocked(compose.canResolve).mock.calls.length).toBe(asked);

    // ...and a peer's commit (a NEW Doc) is read again, or the control would go stale.
    live = apply(live, buildRecordThread(live, "nik", createAllocator("nik", 50)).txn);
    composer.setThread(at(opened.handle));
    expect(vi.mocked(compose.canResolve).mock.calls.length).toBeGreaterThan(asked);
  } finally {
    composer.destroy();
  }
});
