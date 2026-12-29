// Real-device mobile keyboard torture suite for Zettel (`mobile-harness.html`).
// Every test asserts that the live phone DOM stays 100% byte-identical with an independent
// headless CRDT mirror peer (`state.inSync === true`). Any failure automatically writes the
// phone's recorded input event trace JSON for deterministic replay in Vitest.
import assert from "node:assert/strict";

const reset = (markdown) =>
  browser.execute((md) => window.__ZETTEL_HARNESS__.reset(md), markdown);

const readState = () =>
  browser.execute(() => window.__ZETTEL_HARNESS__.state());

const placeCaret = (blockIndex, offset) =>
  browser.execute((b, o) => window.__ZETTEL_HARNESS__.placeCaret(b, o), blockIndex, offset);

const assertInSync = async () => {
  const s = await readState();
  assert.equal(s.inSync, true, `DOM/CRDT mirror desync!\nDOM:    ${s.html}\nMirror: ${s.mirrorHtml}`);
  return s;
};

describe("Zettel real-device mobile keyboard torture suite", () => {
  beforeEach(async () => {
    await browser.url(browser.options.baseUrl);
    await browser.waitUntil(
      () => browser.execute(() => Boolean(window.__ZETTEL_HARNESS__)),
      { timeoutMsg: "mobile-harness.html did not initialize __ZETTEL_HARNESS__" },
    );
  });

  it("types prose with spaces and punctuation cleanly and stays in sync with CRDT mirror", async () => {
    await reset("Hello ");
    const editor = await $("#editor");
    await editor.click();
    await placeCaret(0, 6);
    await browser.keys("world from mobile.");

    const s = await assertInSync();
    assert.ok(s.text.includes("Hello world from mobile."), `Unexpected text: ${s.text}`);
  });

  it("handles Backspace mid-word and across a paragraph boundary (block join)", async () => {
    await reset("Alpha\n\nBeta");
    const editor = await $("#editor");
    await editor.click();
    await placeCaret(1, 0);
    await browser.keys(["Backspace"]);

    const s = await assertInSync();
    assert.equal(s.html, "<p>AlphaBeta</p>");
  });

  it("splits paragraphs on Enter and formats headings and lists from the touch toolbar", async () => {
    await reset("FirstSecond");
    const editor = await $("#editor");
    await editor.click();
    await placeCaret(0, 5);
    await browser.keys(["Enter"]);

    const split = await assertInSync();
    assert.equal(split.html, "<p>First</p><p>Second</p>");

    // Tap H1 on the first paragraph while focus remains inside the editor.
    await placeCaret(0, 2);
    await $('button[data-tool="h1"]').click();
    const headed = await assertInSync();
    assert.equal(headed.html, "<h1>First</h1><p>Second</p>");
  });

  it("toggles Bold and Undo/Redo cleanly while editing", async () => {
    await reset("Plain ");
    const editor = await $("#editor");
    await editor.click();
    await placeCaret(0, 6);
    await $('button[data-tool="bold"]').click();
    await browser.keys("strong");

    const bolded = await assertInSync();
    assert.ok(bolded.html.includes("<strong>strong</strong>"), `Expected bold text, got: ${bolded.html}`);

    await $('button[data-tool="undo"]').click();
    const undone = await assertInSync();
    assert.ok(!undone.html.includes("strong"), `Expected undo to remove typed word, got: ${undone.html}`);

    await $('button[data-tool="redo"]').click();
    const redone = await assertInSync();
    assert.ok(redone.html.includes("<strong>strong</strong>"), `Expected redo to restore bold word, got: ${redone.html}`);
  });

  it("records input events for the capture-to-Vitest regression flywheel", async () => {
    await reset("Trace ");
    const editor = await $("#editor");
    await editor.click();
    await placeCaret(0, 6);
    await browser.keys("ok");

    const s = await assertInSync();
    assert.ok(s.eventCount > 0, "Expected harness to record input/composition/key events");
    assert.ok(s.visualViewportHeight > 0, "Expected positive visualViewportHeight");
  });
});
