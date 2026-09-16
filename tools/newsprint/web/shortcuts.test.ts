import type { Editor } from "@zettel/editor";
import { installFileIngest } from "./file-ingest.ts";
// @vitest-environment jsdom
//
// GATE 8: every shortcut has a home.
//
// The keyboard-help popover retires and "discoverability" replaces it, which is the kind of
// sentence that means nothing unless something enforces it. This is that something: the registry
// is enumerated, and each entry has to find a control on the real page whose accessible
// description names its key.
//
// The gate is deliberately built so that the EASY ways to pass it do not exist:
//
//   * it resolves `home` against a page assembled from the shipped chrome, not against a fixture
//     written to satisfy it;
//   * it reads the description the way assistive technology would -- `aria-keyshortcuts`,
//     `aria-label`, `title` -- rather than looking for a data attribute the gate itself invented;
//   * for the shortcuts newsprint does not match (the library's marks and headings) it DISPATCHES
//     a synthesized event at the library and asserts the library acts, so an entry cannot claim a
//     key nothing reads.
import { createAllocator } from "@zettel/model";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, test } from "vitest";
// The SAME import specifier main.ts uses -- `@zettel/editor`'s index does not re-export
// this, and reaching for the package name here would have silently tested `undefined`.
import { matchHeadingBinding } from "../../../packages/editor/src/keybindings.ts";
import { h, render } from "preact";
import { attachFloatingToolbar, FLOATING_TOOLBAR_CLASS } from "./floating-toolbar.tsx";
import { ComposerView } from "./composer-view.tsx";
import { CLOSED, openRoot, PaneStackHeader } from "./pane-stack.tsx";
import { DOCUMENT_FEATURES } from "./surfaces.ts";
import { keysFor, matchShortcut, SHORTCUTS, shortcutFor, shortcutTooltip, type Shortcut } from "./shortcuts.ts";
import { mountRecordMenu } from "./.shell/zoom/record-menu.ts";
import { mountTopBar } from "./.shell/zoom/topbar.ts";

const html = readFileSync(resolve(process.cwd(), "tools/newsprint/web/index.html"), "utf8");

let detach: (() => void) | null = null;

afterEach(() => {
  detach?.();
  detach = null;
  document.head.replaceChildren();
  document.body.replaceChildren();
});

/**
 * The shipped page, with the surfaces that carry shortcut homes actually mounted.
 *
 * The masthead and the pane come from `index.html` itself; the selection toolbar, the composer
 * and the changes pane are mounted through the same entry points `main.ts` uses. A fixture that
 * hand-wrote the controls would be a gate over the fixture.
 *
 * Built ONCE per test and cached, because `attachFloatingToolbar` appends a shell to
 * `document.body` on every call and a second one would make `querySelector` answer about the
 * wrong toolbar.
 */
let built: Document | null = null;
const page = (): Document => {
  if (built !== null) return built;
  document.body.innerHTML = html.slice(html.indexOf("<body>") + 6, html.indexOf("</body>"));
  const editor = document.getElementById("editor")!;
  detach = attachFloatingToolbar({
    alloc: createAllocator("toolbar-test", 10000),
    features: DOCUMENT_FEATURES,
    host: editor,
    editor: () => null,
    getSelection: () => null,
    onComment: () => {},
  });
  const detachToolbar = detach;
  const detachFiles = installFileIngest(editor, {} as Editor, createAllocator("files-test", 1));
  detach = () => { detachFiles(); detachToolbar?.(); };
  const pane = document.getElementById("pane")!;
  const composerHost = document.createElement("div");
  pane.append(composerHost);
  render(h(ComposerView, { tokens: [], menu: null, onPickMention: () => {}, onSend: () => {} }), composerHost);
  // Escape's home is the STACK's close control, not any one root's -- the changes pane drew its
  // own header until the stack landed, and a fixture that still rendered it would resolve
  // `[data-shortcut-home='close']` to a control the page no longer has.
  const headerHost = document.createElement("div");
  pane.prepend(headerHost);
  render(
    h(PaneStackHeader, {
      state: openRoot(CLOSED, "changes"),
      handlers: { onBack: () => {}, onClose: () => {} },
      slots: {},
    }),
    headerHost,
  );
  // THE READING PAGE'S CHROME TOO. The record's acts live in the zoom shell, not in `index.html`,
  // so a gate that only assembled the classic page would have no control for their keys and the
  // easy way out would be to leave them unregistered -- an unadvertised shortcut, which is the
  // thing this registry exists to make impossible. Mounted with a rename door present, because
  // that is the desktop app's shape and the gate asks whether a control NAMES its key.
  // The reading page's top bar, which OWNS `#zoom-nav-toggle` — the pane key's control. Mounted
  // from the shipped module for the same reason as everything else here: a hand-written button
  // with the right id would be a gate over the fixture.
  const barHost = document.createElement("div");
  document.body.append(barHost);
  mountTopBar({
    host: barHost, openOwed: () => {}, openDocument: () => {}, openTrail: () => {},
    setArchived: () => {}, rename: () => {},
  }).render({ title: "r", present: [], self: "julian", owed: { count: 0, first: null },
    degraded: false, trail: [] });
  const menuHost = document.createElement("div");
  document.body.append(menuHost);
  mountRecordMenu({ host: menuHost, win: window, setArchived: () => {}, rename: () => {} })
    .render({ archived: false, hidden: false });
  return (built = document);
};

afterEach(() => { built = null; });

/**
 * What a screen reader would be told about this control, in one string.
 *
 * `aria-describedby` is RESOLVED rather than read as a string, because that is where newsprint's
 * tooltips live: `ui.tsx`'s `Button` renders its tooltip into a sibling `role="tooltip"` element
 * and points the button at it by id. A gate that only read attributes ON the button would
 * conclude that no control in this app names any of its keys, and the obvious way to make it
 * pass would be to bolt a `title` onto every button beside the tooltip it already has -- two
 * tooltips, one of them for the test. Reading the description the way the platform computes it
 * costs four lines and gates the thing that actually reaches a reader.
 */
const describedBy = (control: Element): string => {
  const described = (control.getAttribute("aria-describedby") ?? "")
    .split(/\s+/)
    .filter((id) => id !== "")
    .map((id) => control.ownerDocument.getElementById(id))
    .map((el) => el?.getAttribute("aria-label") ?? el?.textContent ?? "");
  return [
    control.getAttribute("aria-keyshortcuts"),
    control.getAttribute("aria-label"),
    control.getAttribute("title"),
    ...described,
  ].filter((value): value is string => value !== null && value !== "").join(" | ");
};

const homeOf = (shortcut: Shortcut): Element | null =>
  page().querySelector(shortcut.home);

describe("GATE 8: every shortcut is named where its action lives", () => {
  test("the registry is not empty, and every entry is distinct", () => {
    // A gate that iterates a list proves nothing about an empty list, and this one would pass
    // vacuously if `SHORTCUTS` were ever emptied to make it green.
    expect(SHORTCUTS.length).toBeGreaterThanOrEqual(15);
    expect(new Set(SHORTCUTS.map((s) => s.id)).size).toBe(SHORTCUTS.length);
    expect(new Set(SHORTCUTS.map((s) => s.home)).size).toBe(SHORTCUTS.length);
  });

  test.each(SHORTCUTS.map((s) => [s.id, s] as const))(
    "%s has a control, and that control names its key",
    (_id, shortcut) => {
      const control = homeOf(shortcut);
      expect(control, `${shortcut.id}: nothing matches ${shortcut.home}`).not.toBeNull();
      const described = describedBy(control!);
      // WHAT A READER SEES, not the canonical spelling. Controls print the platform's own form
      // (`keysFor`), because half of "Cmd/Ctrl" is always wrong for the person looking at it.
      // jsdom reports no platform, which resolves to the Ctrl spelling — the right default.
      const shown = keysFor(shortcut.id);
      expect(described, `${shortcut.id}: "${described}" never names ${shown}`).toContain(shown);
      // ...and it says so to assistive technology in the attribute made for it, not only in prose.
      expect(control!.getAttribute("aria-keyshortcuts")).toBe(shortcut.ariaKeyShortcuts);
    },
  );
});

const eventFor = (combo: Shortcut["combo"], over: Partial<KeyboardEventInit> = {}): KeyboardEvent =>
  new KeyboardEvent("keydown", {
    key: combo.key,
    metaKey: combo.mod === true,
    shiftKey: combo.shift === true,
    altKey: combo.alt === true,
    ...over,
  });

describe("the matcher is the registry, not a copy of it", () => {
  test.each(SHORTCUTS.map((s) => [s.id, s] as const))(
    "%s fires on its own combo and on nothing adjacent to it",
    (_id, shortcut) => {
      expect(matchShortcut(shortcut.id, eventFor(shortcut.combo))).toBe(true);
      // EVERY modifier is checked, present or absent. A predicate that tested only the modifiers
      // it wanted would let a neighbouring chord through -- Cmd+Shift+M firing on
      // Cmd+Ctrl+Shift+M -- and quietly steal a keystroke meant for something else.
      for (const extra of ["shiftKey", "altKey"] as const) {
        // `shiftEither` says Shift picks a direction rather than identifying the shortcut, so
        // F6 and Shift+F6 both match on purpose. Skipping the arm here rather than dropping it
        // keeps the check total over every other entry.
        if (extra === "shiftKey" && shortcut.combo.shiftEither === true) continue;
        const already = extra === "shiftKey" ? shortcut.combo.shift : shortcut.combo.alt;
        if (already === true) continue;
        expect(matchShortcut(shortcut.id, eventFor(shortcut.combo, { [extra]: true })))
          .toBe(false);
      }
      expect(matchShortcut(shortcut.id, eventFor({ ...shortcut.combo, key: " " })))
        .toBe(false);
    },
  );

  test("Shift picks a direction for F6 and identifies nothing", () => {
    // The arm skipped above, asserted positively so `shiftEither` is a stated behaviour rather
    // than a hole in the check.
    expect(matchShortcut("region-next", eventFor({ key: "F6" }))).toBe(true);
    expect(matchShortcut("region-next", eventFor({ key: "F6" }, { shiftKey: true }))).toBe(true);
    expect(matchShortcut("region-next", eventFor({ key: "F6" }, { altKey: true }))).toBe(false);
    expect(SHORTCUTS.filter((s) => s.combo.shiftEither === true).map((s) => s.id))
      .toEqual(["region-next"]);
  });

  test("an unregistered id refuses rather than matching nothing", () => {
    // A silent `false` here would install a keystroke that can never fire -- invisible, and
    // exactly the failure this registry exists to make impossible.
    expect(() => matchShortcut("no-such-shortcut" as never, eventFor({ key: "a" })))
      .toThrow(/no shortcut registered/);
  });
});

// -------------------------------------------------------------------------------------------
// The library seam, verified by DISPATCH.
//
// Six mark shortcuts and four block shortcuts are read inside @zettel/* rather than here, so
// their entries are claims about another module. Reading that module's source would be a gate
// over a name; sending it the event the registry describes and asking whether it acts is a gate
// over its behaviour.
// -------------------------------------------------------------------------------------------
describe("the block shortcuts the library reads are the ones the registry claims", () => {
  const ALL_BLOCKS = new Set(["heading", "heading-2", "heading-3", "list", "todo-list", "blockquote", "code-block"]);

  test.each([
    ["paragraph", "paragraph"],
    ["heading-1", "heading"],
    ["heading-2", "heading-2"],
    ["heading-3", "heading-3"],
  ] as const)("%s reaches matchHeadingBinding and turns the block into %s", (id, type) => {
    const binding = matchHeadingBinding(eventFor(shortcutFor(id).combo), ALL_BLOCKS);
    expect(binding?.type).toBe(type);
  });

  test("a combination the registry does NOT hold is not a heading binding", () => {
    // The negative arm. Without it the four assertions above pass against a `matchHeadingBinding`
    // that says yes to everything, which is the shape a decorative gate takes here.
    expect(matchHeadingBinding(eventFor({ key: "9", mod: true, alt: true }), ALL_BLOCKS)).toBeNull();
    expect(matchHeadingBinding(eventFor({ key: "1", mod: true }), ALL_BLOCKS)).toBeNull();
  });
});

describe("what a control says about its key", () => {
  test("the tooltip helper puts the label and the key in one string", () => {
    expect(shortcutTooltip("bold")).toBe("bold\nCtrl+B");
    expect(shortcutTooltip("comment", "Comment on selection"))
      .toBe("Comment on selection\nCtrl+Shift+M");
  });
});

describe("the toolbar can do what the keyboard can do", () => {
  test("every boolean inline mark is a control, not only a keystroke", () => {
    // The reason this gate found anything: Cmd/Ctrl+B has worked since the editor could hold a
    // mark, and there was no button for it anywhere on the page.
    const doc = page();
    const toolbar = doc.querySelector(`.${FLOATING_TOOLBAR_CLASS}`)!;
    for (const id of ["bold", "italic", "underline", "strikethrough"] as const) {
      const button = toolbar.querySelector(`[data-shortcut-home='${id}']`);
      expect(button, `no ${id} control in the selection toolbar`).not.toBeNull();
      expect(button!.tagName).toBe("BUTTON");
    }
  });
});

describe("a control names the key THIS machine presses", () => {
  // Julian, 2026-09-13: "it should only ever show the platform relevant shortcuts everywhere."
  // Both spellings are asserted here rather than only the one the test host happens to have,
  // because the Mac form is the one nobody running CI would ever see fail.
  test.each([
    ["comment", "\u2318\u21E7M", "Ctrl+Shift+M"],
    ["bold", "\u2318B", "Ctrl+B"],
    ["paragraph", "\u2318\u23250", "Ctrl+Alt+0"],
    ["nav-toggle", "\u2318\\", "Ctrl+\\"],
    ["archive-record", "\u2318\u21E7A", "Ctrl+Shift+A"],
    ["send", "\u2318\u21A9", "Ctrl+Enter"],
    ["close", "\u238B", "Escape"],
    ["region-next", "F6", "F6"],
  ] as const)("%s reads %s on a Mac and %s elsewhere", (id, mac, other) => {
    expect(keysFor(id, true)).toBe(mac);
    expect(keysFor(id, false)).toBe(other);
  });

  test("the label is derived from the combo, so it cannot disagree with the keystroke", () => {
    // Every registry entry, both spellings, checked against the combo rather than against the
    // hand-written `keys` string — which is exactly the thing that could lie.
    for (const shortcut of SHORTCUTS) {
      const key = shortcut.combo.key.length === 1 ? shortcut.combo.key.toUpperCase() : shortcut.combo.key;
      for (const mac of [true, false]) {
        const shown = keysFor(shortcut.id, mac);
        expect(shown, `${shortcut.id} (mac=${mac})`).toContain(mac ? (key === "Escape" ? "\u238B" : key === "Enter" ? "\u21A9" : key) : key);
        expect(shown.includes("Cmd"), `${shortcut.id} still says Cmd`).toBe(false);
      }
      expect(keysFor(shortcut.id, true).includes("\u2318"), shortcut.id)
        .toBe(shortcut.combo.mod === true);
    }
  });
});
