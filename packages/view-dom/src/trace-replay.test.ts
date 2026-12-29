// @vitest-environment jsdom
// Deterministic real-device event-trace replay flywheel:
// When a physical phone (Gboard, Samsung Keyboard, iOS QuickType, CJK IME) produces an unexpected
// input sequence on `mobile-harness.html`, its captured JSON trace replays here in <10ms against
// a mounted editor and a headless CRDT mirror so the bug can never regress.
import { afterEach, expect, test } from "vitest";
import { createDoc, createSchema, defineBlock, marker, pid, serialize, sumTree, text } from "@zettel/model";
import { createSession } from "@zettel/editor-core";
import { mount, view } from "./index.js";

type TraceStep =
  | { readonly kind: "caret"; readonly block: number; readonly offset: number }
  | { readonly kind: "select"; readonly block: number; readonly from: number; readonly to: number }
  | { readonly kind: "beforeinput"; readonly inputType: string; readonly data?: string | null }
  | { readonly kind: "compose"; readonly block: number; readonly states: readonly string[]; readonly data: string };

const paragraph = defineBlock("paragraph");
const schema = createSchema({ name: "trace-replay", version: 1, textBlock: "paragraph", use: [paragraph] });
const views = [view(paragraph, () => document.createElement("p"))];

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  document.body.replaceChildren();
  window.getSelection()?.removeAllRanges();
});

const replayTrace = (initialParagraphs: readonly string[], steps: readonly TraceStep[]) => {
  let counter = 0;
  const runs = initialParagraphs.flatMap((line) => {
    const m = marker(pid("seed", counter++), "paragraph");
    if (line.length === 0) return [m];
    const t = text(pid("seed", counter), line);
    counter += line.length;
    return [m, t];
  });
  const seed = createDoc(sumTree(runs));
  const host = document.body.appendChild(document.createElement("div"));
  const mirror = createSession({ doc: seed, schema, peer: "mirror" });
  const mounted = mount(host, seed, { schema, views, peer: "device" });
  mounted.onCommit((txn) => mirror.applyExternal(txn));
  cleanups.push(() => mounted.destroy());

  const setRange = (blockIndex: number, from: number, to: number): void => {
    const p = host.querySelectorAll("p")[blockIndex]!;
    const node = p.firstChild ?? p;
    const r = document.createRange();
    r.setStart(node, from);
    r.setEnd(node, to);
    const sel = window.getSelection()!;
    sel.removeAllRanges();
    sel.addRange(r);
  };

  for (const step of steps) {
    if (step.kind === "caret") {
      setRange(step.block, step.offset, step.offset);
    } else if (step.kind === "select") {
      setRange(step.block, step.from, step.to);
    } else if (step.kind === "beforeinput") {
      host.dispatchEvent(new InputEvent("beforeinput", {
        inputType: step.inputType,
        data: step.data ?? null,
        cancelable: true,
        bubbles: true,
      }));
    } else if (step.kind === "compose") {
      const p = host.querySelectorAll("p")[step.block]!;
      p.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
      for (const s of step.states) {
        if (p.firstChild) p.firstChild.textContent = s;
        else p.textContent = s;
        p.dispatchEvent(new CompositionEvent("compositionupdate", { data: s, bubbles: true }));
      }
      const endOffset = (p.firstChild?.textContent ?? "").length;
      setRange(step.block, endOffset, endOffset);
      p.dispatchEvent(new CompositionEvent("compositionend", { data: step.data, bubbles: true }));
    }
  }

  // Assert zero DOM/model/CRDT drift between mounted device and headless mirror.
  expect(serialize(mounted.getDoc())).toBe(serialize(mirror.getDoc()));
  return {
    paragraphs: [...host.querySelectorAll("p")].map((p) => p.textContent ?? ""),
    mounted,
    mirror,
  };
};

test("trace replay: Gboard word composition + autocorrect replacement + trailing space", () => {
  const { paragraphs } = replayTrace(["Start "], [
    { kind: "caret", block: 0, offset: 6 },
    { kind: "compose", block: 0, states: ["Start t", "Start te", "Start teh", "Start the"], data: "the" },
    { kind: "beforeinput", inputType: "insertText", data: " " },
  ]);
  expect(paragraphs).toEqual(["Start the "]);
});

test("trace replay: iOS QuickType insertReplacementText over misspelled word", () => {
  const { paragraphs } = replayTrace(["Hello wrld!"], [
    { kind: "select", block: 0, from: 6, to: 10 },
    { kind: "beforeinput", inputType: "insertReplacementText", data: "world" },
  ]);
  expect(paragraphs).toEqual(["Hello world!"]);
});

test("trace replay: Japanese Hiragana -> Kanji composition then backspace", () => {
  const { paragraphs } = replayTrace(["東京"], [
    { kind: "caret", block: 0, offset: 2 },
    { kind: "compose", block: 0, states: ["東京t", "東京と", "東京とうきょう", "東京都市"], data: "都市" },
    { kind: "beforeinput", inputType: "deleteContentBackward" },
  ]);
  expect(paragraphs).toEqual(["東京都"]);
});
