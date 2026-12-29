// @vitest-environment jsdom
import { afterEach, beforeEach, expect, test } from "vitest";
import { act, createContext, createElement, StrictMode, useContext, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import {
  attrsOf, defineBlock, defineIsland, landPaste, markAt, marker, toggleMark,
  type Decoration, type Editor, type Extension, type PositionId,
} from "@zettel/editor";
import { blocks, kit, marks, setBlockType } from "@zettel/kit";
import {
  FloatingToolbar, reactBlockView, reactIslandView, shallowEqual, SlashMenu, useDecorations,
  useEditorState, usePortalStore, useSelectionRect, useZettelEditor, ZettelEditor,
  type ReactBlockViewProps, type ReactIslandViewProps, type SlashMenuItem,
} from "./index.ts";

// React 19 testing flag so `act(...)` flushes effects cleanly in jsdom.
(globalThis as unknown as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLElement;
let root: Root | null = null;

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
});

afterEach(() => {
  if (root !== null) {
    act(() => { root!.unmount(); });
    root = null;
  }
  container.remove();
});

const renderReact = (el: React.ReactElement): void => {
  root = createRoot(container);
  act(() => { root!.render(el); });
};

const firstBlockId = (e: Editor): PositionId => {
  for (const r of e.doc.store.runs()) {
    if (r.kind === "marker" && !r.deleted) return r.id;
  }
  throw new Error("no live marker");
};

test("useZettelEditor + ZettelEditor are StrictMode-safe and clean up on real unmount", async () => {
  const lifecycle: string[] = [];
  let captured!: Editor;

  const probeExt: Extension = {
    setup() {
      lifecycle.push("setup");
      return () => { lifecycle.push("teardown"); };
    },
  };

  const App = () => {
    const editor = useZettelEditor(() => ({ extensions: [kit, probeExt] }));
    captured = editor;
    return createElement(ZettelEditor, { editor, "data-testid": "host" } as never);
  };

  renderReact(createElement(StrictMode, null, createElement(App)));

  const host = container.querySelector<HTMLElement>('[data-testid="host"]')!;
  expect(host).not.toBeNull();
  expect(host.style.whiteSpace).toBe("pre-wrap");
  expect(host.getAttribute("contenteditable")).toBe("true");
  expect(host.getAttribute("role")).toBe("textbox");
  expect(host.getAttribute("aria-multiline")).toBe("true");
  // StrictMode double-invoked effects must NOT have torn down the extension setup.
  await Promise.resolve();
  expect(lifecycle).toEqual(["setup"]);

  act(() => { captured.type("hello react"); });
  expect(host.textContent).toBe("hello react");

  // Real unmount triggers extension teardown via microtask.
  act(() => { root!.unmount(); });
  root = null;
  await Promise.resolve();
  expect(lifecycle).toEqual(["setup", "teardown"]);
});

test("useEditorState only re-renders toolbar when its selected slice changes", () => {
  let captured!: Editor;
  let toolbarRenders = 0;

  const Toolbar = ({ editor }: { readonly editor: Editor }) => {
    toolbarRenders++;
    const flags = useEditorState(
      editor,
      (e) => ({ bold: e.state !== undefined && markAt(e.state, marks.bold) === true }),
      shallowEqual,
    );
    return createElement("button", { "data-bold": String(flags.bold) }, "B");
  };

  const App = () => {
    const editor = useZettelEditor(() => kit);
    captured = editor;
    return createElement("div", null,
      createElement(Toolbar, { editor }),
      createElement(ZettelEditor, { editor }),
    );
  };

  renderReact(createElement(App));
  const initialRenders = toolbarRenders;
  expect(container.querySelector("button")?.getAttribute("data-bold")).toBe("false");

  // Typing plain text never changes `bold: false`, so Toolbar must not re-render.
  act(() => {
    captured.type("a");
    captured.type("b");
    captured.type("c");
  });
  expect(toolbarRenders).toBe(initialRenders);

  // Selecting and bolding flips `bold` to true -> exactly 1 re-render.
  act(() => {
    captured.selectAll();
    captured.run(toggleMark(marks.bold));
  });
  expect(container.querySelector("button")?.getAttribute("data-bold")).toBe("true");
  expect(toolbarRenders).toBe(initialRenders + 1);
});

test("useSelectionRect tracks live selection and useDecorations reacts to deps", () => {
  let captured!: Editor;
  let setQueryFn!: (q: string) => void;

  const App = () => {
    const editor = useZettelEditor(() => kit);
    captured = editor;
    const [query, setQuery] = useState("foo");
    setQueryFn = setQuery;

    useDecorations(editor, (doc) => {
      if (query.length === 0) return [];
      const out: Decoration[] = [];
      for (const r of doc.store.runs()) {
        if (r.kind !== "marker" || r.deleted) continue;
        let blkText = "";
        let saw = false;
        for (const run of doc.store.runsFrom(r.id)) {
          if (run.deleted) continue;
          if (!saw) { saw = true; continue; }
          if (run.kind === "marker") break;
          if (run.kind === "text") blkText += run.text;
        }
        const idx = blkText.indexOf(query);
        if (idx >= 0) out.push({ block: r.id, from: idx, to: idx + query.length, className: "hit" });
      }
      return out;
    }, [query]);

    const rect = useSelectionRect(editor);
    return createElement("div", null,
      createElement("span", { "data-has-rect": String(rect !== null) }),
      createElement(ZettelEditor, { editor }),
    );
  };

  renderReact(createElement(App));
  act(() => { captured.type("foo bar baz"); });
  expect(container.querySelector("span.hit")?.textContent).toBe("foo");
  expect(container.querySelector("[data-has-rect]")?.getAttribute("data-has-rect")).toBe("true");

  // Updating query refreshes decorations to highlight "bar".
  act(() => { setQueryFn("bar"); });
  expect(container.querySelector("span.hit")?.textContent).toBe("bar");

  // Clearing selection clears selectionRect to null.
  act(() => {
    window.getSelection()?.removeAllRanges();
    document.dispatchEvent(new Event("selectionchange"));
  });
  expect(container.querySelector("[data-has-rect]")?.getAttribute("data-has-rect")).toBe("false");
});

test("reactBlockView renders React portals with Context, setAttr, editable text, and prunes on removal", () => {
  const ThemeCtx = createContext("light");
  const calloutDef = defineBlock("callout", {
    contains: [blocks.paragraph.name],
    attrs: { tone: ["info", "warn"] as const },
  });

  const CalloutChrome = ({ attrs, setAttr }: ReactBlockViewProps<typeof calloutDef.attrs>) => {
    const theme = useContext(ThemeCtx);
    const tone = attrs.tone ?? "info";
    return createElement(
      "button",
      {
        type: "button",
        "data-theme": theme,
        "data-tone": tone,
        onClick: () => setAttr("tone", tone === "info" ? "warn" : "info"),
      },
      `tone:${tone}`,
    );
  };

  let captured!: Editor;
  const App = () => {
    const portals = usePortalStore();
    const editor = useZettelEditor(() => ({
      extensions: [kit, {
        views: [reactBlockView(calloutDef, CalloutChrome, { portals, tag: "aside", className: "z-callout" })],
      }],
    }));
    captured = editor;
    return createElement(
      ThemeCtx.Provider,
      { value: "dark" },
      createElement(ZettelEditor, { editor, portals }),
    );
  };

  renderReact(createElement(App));
  act(() => {
    captured.type("Note body");
    captured.run(setBlockType(calloutDef));
  });

  const btn = container.querySelector<HTMLButtonElement>("aside.z-callout button")!;
  expect(btn).not.toBeNull();
  expect(btn.dataset["theme"]).toBe("dark");
  expect(btn.dataset["tone"]).toBe("info");
  expect(container.querySelector("aside.z-callout [data-z-react-text]")?.textContent).toBe("Note body");

  // Clicking the React button updates the model attribute via ctx.setAttr (undoable!).
  act(() => { btn.click(); });
  const blk = captured.state!.block(firstBlockId(captured))!;
  expect(attrsOf(blk, calloutDef)?.tone).toBe("warn");
  expect(container.querySelector<HTMLButtonElement>("aside.z-callout button")?.dataset["tone"]).toBe("warn");

  // Turning back into a paragraph disconnects the callout and prunes its portal.
  act(() => { captured.run(setBlockType(blocks.paragraph)); });
  expect(container.querySelector("aside.z-callout")).toBeNull();
});

test("reactIslandView mounts interactive React UI and editable slots via slot() ref", () => {
  const cardDef = defineIsland("card", {
    attrs: { starred: "boolean" as const },
    props: { title: "string" as const },
  });

  const CardView = ({ props, attrs, setAttr, slot }: ReactIslandViewProps<typeof cardDef.attrs, typeof cardDef.props>) =>
    createElement("section", { className: "card-body" },
      createElement("h4", null, props.title ?? ""),
      createElement("button", {
        type: "button",
        "data-starred": String(attrs.starred === true),
        onClick: () => setAttr("starred", !(attrs.starred === true)),
      }, "star"),
      createElement("div", { className: "card-slot", ref: slot("caption") }),
    );

  let captured!: Editor;
  const App = () => {
    const portals = usePortalStore();
    const editor = useZettelEditor(() => ({
      extensions: [kit, {
        views: [reactIslandView(cardDef, CardView, { portals, className: "z-card", slots: ["caption"] })],
      }],
    }));
    captured = editor;
    return createElement(ZettelEditor, { editor, portals });
  };

  renderReact(createElement(App));
  act(() => {
    captured.select({ anchor: { block: firstBlockId(captured), offset: 0 } });
    captured.run((state) => landPaste(state, true, (alloc) => {
      const mId = alloc.alloc(1)[0]!;
      const iId = alloc.alloc(1)[0]!;
      return {
        marks: [],
        content: [
          marker(mId, "paragraph"),
          { kind: "island", id: iId, islandType: "card", props: { title: "Hello Card" }, slots: {} },
        ],
      };
    }));
  });

  expect(container.querySelector(".z-card h4")?.textContent).toBe("Hello Card");
  const starBtn = container.querySelector<HTMLButtonElement>(".z-card button")!;
  expect(starBtn.dataset["starred"]).toBe("false");
  expect(container.querySelector(".z-card .card-slot [data-z-react-slot='caption']")).not.toBeNull();

  act(() => { starBtn.click(); });
  expect(container.querySelector<HTMLButtonElement>(".z-card button")?.dataset["starred"]).toBe("true");
});

test("FloatingToolbar appears only on non-collapsed selections and runs commands without losing focus", () => {
  let captured!: Editor;
  const App = () => {
    const editor = useZettelEditor(() => kit);
    captured = editor;
    return createElement("div", null,
      createElement(FloatingToolbar, { editor, className: "ft" },
        createElement("button", {
          type: "button",
          onClick: () => editor.run(toggleMark(marks.bold)),
        }, "Bold"),
      ),
      createElement(ZettelEditor, { editor }),
    );
  };

  renderReact(createElement(App));
  act(() => { captured.type("hello"); });
  expect(container.querySelector(".ft")).toBeNull(); // collapsed caret -> hidden

  act(() => { captured.selectAll(); });
  const toolbar = container.querySelector(".ft");
  expect(toolbar).not.toBeNull();
  expect(toolbar!.getAttribute("aria-label")).toBe("Formatting toolbar");

  act(() => { toolbar!.querySelector("button")!.click(); });
  expect(container.querySelector("strong")?.textContent).toBe("hello");

  // Pressing Escape dismisses the floating toolbar for the current selection.
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
  });
  expect(container.querySelector(".ft")).toBeNull();
});

test("SlashMenu filters on /query, exposes ARIA listbox/activedescendant, removes trigger text, and runs chosen item via keyboard", () => {
  let captured!: Editor;
  const items: SlashMenuItem[] = [
    { id: "h1", label: "Heading 1", keywords: ["title"], run: (e) => { e.run(setBlockType(blocks.heading)); } },
    { id: "quote", label: "Quote", run: (e) => { e.run(setBlockType(blocks.blockquote)); } },
  ];

  const App = () => {
    const editor = useZettelEditor(() => kit);
    captured = editor;
    return createElement("div", null,
      createElement(ZettelEditor, { editor }),
      createElement(SlashMenu, { editor, items, className: "slash" }),
    );
  };

  renderReact(createElement(App));
  act(() => { captured.type("/"); });
  const listbox = container.querySelector('[role="listbox"]')!;
  expect(listbox).not.toBeNull();
  expect(listbox.getAttribute("aria-label")).toBe("Insert commands");
  const editorEl = container.querySelector('[role="textbox"]')!;
  expect(editorEl.getAttribute("aria-expanded")).toBe("true");
  expect(editorEl.getAttribute("aria-controls")).toBe(listbox.id);

  // End jumps to the last option ("Quote") and updates aria-activedescendant.
  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "End", cancelable: true, bubbles: true }));
  });
  const quoteOpt = [...container.querySelectorAll('[role="option"]')][1]!;
  expect(quoteOpt.getAttribute("aria-selected")).toBe("true");
  expect(editorEl.getAttribute("aria-activedescendant")).toBe(quoteOpt.id);

  // Filtering down to "he" resets selection to Heading 1 and Enter executes it.
  act(() => { captured.type("he"); });
  const options = [...container.querySelectorAll('[role="option"]')];
  expect(options.map((o) => o.textContent)).toEqual(["Heading 1"]);

  act(() => {
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
  });
  expect(container.querySelector("h1")).not.toBeNull();
  expect(container.querySelector("h1")?.textContent).toBe("");
  expect(container.querySelector('[role="listbox"]')).toBeNull();
  expect(editorEl.getAttribute("aria-expanded")).toBeNull();
});
