// @vitest-environment jsdom
// tools/newsprint/web/turn-editor.test.ts
//
// The in-turn editor is the registry's THIRD surface and its first CHURNING one: the document
// and the composer are mounted once for the page's life, while this one opens and closes on
// every edit. Everything here is about that churn -- what it registers, what it releases, and
// which surface a keystroke belongs to while two draft editors are live on one pane.
import { beforeEach, expect, test, vi } from "vitest";
import type { ReplyBlock } from "@zettel/marginalia";
import { createComposer } from "./composer.ts";
import { mountTurnEditor } from "./turn-editor.ts";
import {
  REPLY_FEATURES, registeredSurfaceCount, resetSurfaceRegistry, surfaceAt,
} from "./surfaces.ts";

beforeEach(() => { resetSurfaceRegistry(); document.body.replaceChildren(); });

const hostIn = (): HTMLElement => {
  const el = document.createElement("div");
  document.body.append(el);
  return el;
};

const paragraph = (text: string, marks: ReplyBlock["marks"] = []): ReplyBlock =>
  ({ text, marks, kind: "paragraph" });

const mount = (over: Partial<Parameters<typeof mountTurnEditor>[0]> = {}) => {
  const host = over.host ?? hostIn();
  return mountTurnEditor({
    host,
    handle: "412.anVsaWFu",
    blocks: [paragraph("lets do it")],
    onSave: () => {},
    onCancel: () => {},
    ...over,
    ...(over.host ? {} : { host }),
  });
};

test("the edit seeds directly from the reply's blocks rather than starting empty", () => {
  const editor = mount();
  expect(editor.blocks()).toEqual([{ text: "lets do it", spans: [], kind: "paragraph" }]);
  editor.destroy();
});

test("marks survive the round trip into the editor and back out", () => {
  const editor = mount({ blocks: [paragraph("make this strong", [{ type: "bold", from: 5, to: 9 }])] });
  expect(editor.blocks()).toEqual([{
    text: "make this strong", spans: [{ type: "bold", from: 5, to: 9, value: undefined }], kind: "paragraph",
  }]);
  editor.destroy();
});

test("it registers exactly one surface, with the reply vocabulary", () => {
  const host = hostIn();
  const editor = mount({ host });
  expect(registeredSurfaceCount()).toBe(1);
  expect(surfaceAt(host)?.features).toBe(REPLY_FEATURES);
  editor.destroy();
});

test("destroy releases the registration and the toolbar", () => {
  const editor = mount();
  expect(document.querySelectorAll(".floating-toolbar-shell")).toHaveLength(1);
  editor.destroy();
  expect(registeredSurfaceCount(), "the registry kept a destroyed editor").toBe(0);
  expect(document.querySelectorAll(".floating-toolbar-shell"), "the toolbar outlived its editor").toHaveLength(0);
});

// PIN: the registry-count gate extends to edit open/close cycles exactly as it covers the
// composer's thread switches. This is the churn the other two surfaces never exercise.
test("N open/close cycles leak neither a registration nor a toolbar", () => {
  for (let i = 0; i < 8; i++) {
    const editor = mount();
    // Half the cycles end in Save and half in Cancel -- both paths must release.
    if (i % 2 === 0) editor.save(); else editor.cancel();
    editor.destroy();
  }
  expect(registeredSurfaceCount(), "registry leaked across edit cycles").toBe(0);
  expect(document.querySelectorAll(".floating-toolbar-shell"), "toolbars leaked across edit cycles").toHaveLength(0);
});

test("save reports the handle and the edited blocks; cancel reports neither", () => {
  const onSave = vi.fn();
  const onCancel = vi.fn();
  const editor = mount({ handle: "77.anVsaWFu", blocks: [paragraph("before")], onSave, onCancel });
  editor.save();
  expect(onSave).toHaveBeenCalledWith("77.anVsaWFu", [{ text: "before", spans: [], kind: "paragraph" }]);
  editor.cancel();
  expect(onCancel).toHaveBeenCalledOnce();
  editor.destroy();
});

// ---- two live draft editors on one pane ---------------------------------------------------
//
// The state the registry was designed for and had never actually held until now.

const bothLive = () => {
  const composer = createComposer({ onSend: vi.fn() });
  document.body.append(composer.el);
  composer.setThread("149.anVsaWFu");
  composer.insertText("a draft that must not be sent");

  const turnHost = hostIn();
  const onSave = vi.fn();
  const turn = mountTurnEditor({
    host: turnHost, handle: "412.anVsaWFu", blocks: [paragraph("being edited")],
    onSave, onCancel: vi.fn(),
  });
  return { composer, turn, turnHost, onSave };
};

// PIN: innermost-wins earning its keep. A chord typed in the open in-turn editor belongs to
// THAT editor -- not the composer beside it, not the document behind it.
test("a chord in the open in-turn editor resolves to it, not to the composer", () => {
  const { composer, turn, turnHost } = bothLive();
  expect(registeredSurfaceCount(), "both surfaces are live").toBe(2);

  const composerHost = composer.el.querySelector<HTMLElement>(".composer-input")!;
  expect(surfaceAt(turnHost)?.editor(), "the turn's chord must reach the turn's editor")
    .toBe(turn.editor);
  expect(surfaceAt(composerHost)?.editor(), "and the composer's must still reach the composer's")
    .not.toBe(turn.editor);

  turn.destroy();
  composer.destroy();
});

// PIN: Cmd+Enter with an edit open SAVES THE EDIT, even when the composer is holding text.
// The failure this guards is a keystroke meant for one draft filing the other.
test("Cmd+Enter in the in-turn editor saves the edit and never sends the composer's draft", () => {
  const { composer, turn, turnHost, onSave } = bothLive();
  const sentBefore = composer.blocksOf("149.anVsaWFu");
  expect(sentBefore[0]?.text, "fixture: the composer really is holding a draft").toContain("must not be sent");

  turnHost.dispatchEvent(new KeyboardEvent("keydown", {
    key: "Enter", metaKey: true, bubbles: true, cancelable: true,
  }));

  expect(onSave, "Cmd+Enter did not save the edit").toHaveBeenCalledWith(
    "412.anVsaWFu", [{ text: "being edited", spans: [], kind: "paragraph" }],
  );
  expect(composer.blocksOf("149.anVsaWFu"), "the composer's draft was filed by someone else's keystroke")
    .toEqual(sentBefore);

  turn.destroy();
  composer.destroy();
});

test("Escape in the in-turn editor cancels the edit", () => {
  const onCancel = vi.fn();
  const host = hostIn();
  const editor = mountTurnEditor({
    host, handle: "412.anVsaWFu", blocks: [paragraph("x")], onSave: vi.fn(), onCancel,
  });
  host.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(onCancel).toHaveBeenCalledOnce();
  editor.destroy();
});
