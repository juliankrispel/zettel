// tools/newsprint/web/shortcuts.ts
//
// THE SHORTCUT REGISTRY, AND THE MATCHER. One file, and that is the whole design.
//
// What this replaces is a hand-kept list of seven strings inside `record-tools.tsx`, rendered
// into a popover behind a ⌨ button. That list was not wrong; it was UNREACHABLE. A shortcut
// index is a thing you have to already suspect exists, open, read, and remember -- and the
// place you are standing when you want a shortcut is never in front of the index. It is in
// front of the control.
//
// So the replacement is not a better index. It is a rule: EVERY SHORTCUT IS DISCOVERABLE AT THE
// PLACE ITS ACTION LIVES -- the control's own accessible description names its key. `home` below
// is where the gate goes looking, and a shortcut whose action has no control has nowhere to be
// named, which is why adding this registry forced two buttons into existence (Bold and Italic
// were live keystrokes with no control at all) and one skip control (F6).
//
// WHY THE MATCHER LIVES HERE TOO, and this is the part that keeps the gate honest. A registry
// beside the handlers is a list of claims about them, and a gate over such a list COUNTS NAMES
// instead of constraining behaviour: nothing stops a handler firing on a combination the
// registry never heard of, and nothing stops an entry describing a key no handler reads. Every
// newsprint-owned handler matches through `matchShortcut`, so an unregistered shortcut has no
// way to fire, and a registered one cannot drift from the keys it claims.
//
// TWO SHORTCUTS ARE MATCHED ELSEWHERE, deliberately, and the seam is stated rather than hidden.
// The mark and heading keystrokes (Cmd/Ctrl+B/I/U, Cmd/Ctrl+Shift+X, Cmd/Ctrl+K/E and
// Cmd/Ctrl+Alt+0-3) are read inside
// `@zettel/view-dom`'s mount and `@zettel/editor`'s `matchHeadingBinding` -- library code, not
// newsprint's, and out of this slice's scope. Their entries here are therefore CLAIMS about
// another module, so `shortcuts.test.ts` verifies them by DISPATCHING synthesized events at that
// module and asserting it acts, never by reading its source.

export type ShortcutId =
  | "region-next"
  | "quick-find"
  | "selection-tools"
  | "comment"
  | "attach-file"
  | "send"
  | "bold"
  | "italic"
  | "underline"
  | "strikethrough"
  | "link"
  | "inline-code"
  | "paragraph"
  | "heading-1"
  | "heading-2"
  | "heading-3"
  | "collapse"
  | "nav-toggle"
  | "archive-record"
  | "rename-record"
  | "close";

/** The shape a `KeyboardEvent` has to have. `mod` is Cmd on macOS and Ctrl everywhere else. */
export interface KeyCombo {
  /** Compared case-insensitively against `KeyboardEvent.key`. */
  readonly key: string;
  readonly mod?: boolean;
  readonly shift?: boolean;
  readonly alt?: boolean;
  /**
   * Shift is not part of this shortcut's identity -- it picks a DIRECTION.
   *
   * F6 and Shift+F6 are one shortcut with two directions, not two shortcuts, and the handler
   * reads `event.shiftKey` itself to choose. Stated as a flag rather than left to a caller
   * constructing a shift-less copy of the event: spreading a `KeyboardEvent` copies none of its
   * accessors, so `{ ...event, shiftKey: false }` arrives here with `key === undefined` and
   * matches nothing -- silently, and only for the one shortcut that needed it.
   */
  readonly shiftEither?: true;
}

export interface Shortcut {
  readonly id: ShortcutId;
  /** What a human reads, and the string the control's description must contain. */
  readonly keys: string;
  /** What assistive technology reads, for `aria-keyshortcuts`. */
  readonly ariaKeyShortcuts: string;
  /** The action, in words -- for a tooltip, and for the gate's failure message. */
  readonly action: string;
  /**
   * A CSS selector for the control that PERFORMS this action.
   *
   * Not "a control that mentions it": the control whose click does the same thing the keystroke
   * does. That is what makes naming the key there discoverability rather than documentation.
   */
  readonly home: string;
  readonly combo: KeyCombo;
  /**
   * True when library code also supports the keystroke outside a selection toolbar.
   *
   * Not a licence -- a marker for the gate, which verifies these by dispatch instead of by
   * `matchShortcut`. See the header.
   */
  readonly matchedByLibrary?: boolean;
}

export const SHORTCUTS: readonly Shortcut[] = [
  {
    id: "attach-file",
    keys: "Cmd/Ctrl+Shift+U",
    ariaKeyShortcuts: "Meta+Shift+U Control+Shift+U",
    action: "attach a file",
    home: "[data-shortcut-home='attach-file']",
    combo: { key: "u", mod: true, shift: true },
  },
  {
    id: "quick-find",
    keys: "Cmd/Ctrl+P",
    ariaKeyShortcuts: "Meta+P Control+P",
    action: "quick find a document",
    // The Documents control opens the same shelf surface and is present in the static page, so
    // the shortcut stays discoverable even before the bundle has drawn the query field.
    home: "#shelf-link",
    combo: { key: "p", mod: true },
  },
  {
    id: "region-next",
    keys: "F6",
    ariaKeyShortcuts: "F6 Shift+F6",
    action: "move to the next region (Shift+F6 for the previous)",
    // F6 IS THE ONE THAT NEARLY DIED HERE. It moves between page regions, and regions are
    // landmarks, not controls -- so under this rule it had nowhere to be named and the only
    // honest options were "give it a control" or "cut it". Cutting it was not honest: the
    // document's Tab is an EDIT gesture (list depth), so F6 is the only keyboard route to
    // several regions, and removing it would have traded a popover nobody opened for an
    // accessibility regression. It gained a skip control instead: invisible until focused, so
    // it competes with nothing, and reachable by Tab from the top of every page.
    home: "#region-skip",
    combo: { key: "F6", shiftEither: true },
  },
  {
    id: "selection-tools",
    keys: "Alt+F10",
    ariaKeyShortcuts: "Alt+F10",
    action: "focus the tools for the selected text",
    home: ".floating-toolbar",
    combo: { key: "F10", alt: true },
  },
  {
    id: "comment",
    keys: "Cmd/Ctrl+Shift+M",
    ariaKeyShortcuts: "Meta+Shift+M Control+Shift+M",
    action: "comment on the selected document text",
    home: "[data-shortcut-home='comment']",
    combo: { key: "m", mod: true, shift: true },
  },
  {
    id: "send",
    keys: "Cmd/Ctrl+Enter",
    ariaKeyShortcuts: "Meta+Enter Control+Enter",
    action: "send a reply or save an edit",
    home: "[data-shortcut-home='send']",
    combo: { key: "Enter", mod: true },
  },
  {
    id: "bold",
    keys: "Cmd/Ctrl+B",
    ariaKeyShortcuts: "Meta+B Control+B",
    action: "bold",
    // NO CONTROL EXISTED. Cmd/Ctrl+B has worked since the editor could hold a mark, and the
    // selection toolbar offered paragraph, three heading levels, a code block, two list kinds, a
    // blockquote, inline code, a link and a comment -- and no way to embolden anything with a
    // mouse. Found by enumerating the shortcuts for this gate, which is the whole argument for
    // enumerating them.
    home: "[data-shortcut-home='bold']",
    combo: { key: "b", mod: true },
    matchedByLibrary: true,
  },
  {
    id: "italic",
    keys: "Cmd/Ctrl+I",
    ariaKeyShortcuts: "Meta+I Control+I",
    action: "italic",
    home: "[data-shortcut-home='italic']",
    combo: { key: "i", mod: true },
    matchedByLibrary: true,
  },
  {
    id: "underline",
    keys: "Cmd/Ctrl+U",
    ariaKeyShortcuts: "Meta+U Control+U",
    action: "underline",
    home: "[data-shortcut-home='underline']",
    combo: { key: "u", mod: true },
    matchedByLibrary: true,
  },
  {
    id: "strikethrough",
    keys: "Cmd/Ctrl+Shift+X",
    ariaKeyShortcuts: "Meta+Shift+X Control+Shift+X",
    action: "strikethrough",
    home: "[data-shortcut-home='strikethrough']",
    combo: { key: "x", mod: true, shift: true },
    matchedByLibrary: true,
  },
  {
    id: "link",
    keys: "Cmd/Ctrl+K",
    ariaKeyShortcuts: "Meta+K Control+K",
    action: "link",
    home: "[data-shortcut-home='link']",
    combo: { key: "k", mod: true },
    matchedByLibrary: true,
  },
  {
    id: "inline-code",
    keys: "Cmd/Ctrl+E",
    ariaKeyShortcuts: "Meta+E Control+E",
    action: "inline code",
    home: "[data-shortcut-home='inline-code']",
    combo: { key: "e", mod: true },
    matchedByLibrary: true,
  },
  {
    id: "paragraph",
    keys: "Cmd/Ctrl+Alt+0",
    ariaKeyShortcuts: "Meta+Alt+0 Control+Alt+0",
    action: "paragraph",
    home: "[data-shortcut-home='paragraph']",
    combo: { key: "0", mod: true, alt: true },
    matchedByLibrary: true,
  },
  {
    id: "heading-1",
    keys: "Cmd/Ctrl+Alt+1",
    ariaKeyShortcuts: "Meta+Alt+1 Control+Alt+1",
    action: "heading 1",
    home: "[data-shortcut-home='heading-1']",
    combo: { key: "1", mod: true, alt: true },
    matchedByLibrary: true,
  },
  {
    id: "heading-2",
    keys: "Cmd/Ctrl+Alt+2",
    ariaKeyShortcuts: "Meta+Alt+2 Control+Alt+2",
    action: "heading 2",
    home: "[data-shortcut-home='heading-2']",
    combo: { key: "2", mod: true, alt: true },
    matchedByLibrary: true,
  },
  {
    id: "heading-3",
    keys: "Cmd/Ctrl+Alt+3",
    ariaKeyShortcuts: "Meta+Alt+3 Control+Alt+3",
    action: "heading 3",
    home: "[data-shortcut-home='heading-3']",
    combo: { key: "3", mod: true, alt: true },
    matchedByLibrary: true,
  },
  // COLLAPSING A SELECTION. Julian, 2026-09-13: it needs a key. The control exists already — the
  // selection toolbar's "Collapse selection" — so under this registry's rule the key simply has a
  // home to be named at. Cmd/Ctrl+Shift+E is free here (Cmd/Ctrl+E alone is inline code) and does
  // not collide with a browser.
  {
    id: "collapse",
    keys: "Cmd/Ctrl+Shift+E",
    ariaKeyShortcuts: "Meta+Shift+E Control+Shift+E",
    action: "collapse the selected blocks into a disclosure",
    home: "[data-shortcut-home='collapse']",
    combo: { key: "e", mod: true, shift: true },
  },
  // THE PANE, OPEN AND SHUT. Julian, 2026-09-13: "I'd also really love a keyboard shortcut for
  // opening / closing the side panel."
  //
  // Cmd/Ctrl+\ is what a reader already expects — the pane key in Notion, Linear and VS Code's
  // primary sidebar — and nothing in this shell or in a browser owns it. Cmd/Ctrl+B, the other
  // convention, is Bold here and always has been.
  {
    id: "nav-toggle",
    keys: "Cmd/Ctrl+\\",
    ariaKeyShortcuts: "Meta+\\ Control+\\",
    action: "open or close the pane",
    home: "#zoom-nav-toggle",
    combo: { key: "\\", mod: true },
  },
  // THE RECORD'S OWN ACTS. Both live in the reading page's record menu (`zoom/record-menu.ts`),
  // which is where their controls are and therefore where their keys are named.
  //
  // CMD/CTRL+SHIFT, RULED BY JULIAN 2026-09-13: "can we make the shortcuts cmd+shift+(r/a)
  // instead? easier to do" — Alt is Option on a Mac and the Cmd+Alt chord is an awkward reach.
  // These shipped for one version as Cmd/Ctrl+Alt because of the objection below, which the
  // ruling overrides. What the objection was, and what is still true of it:
  //
  //   * Cmd/Ctrl+Shift+R is the browser's HARD RELOAD and cannot be taken by preventDefault. It
  //     costs nothing here: renaming moves a folder, which needs the native door, so the act is
  //     already unavailable in a browser and its control already says so. The key only ever has
  //     to work in the desktop app, where no browser owns it.
  //   * Cmd/Ctrl+Shift+A is Chrome's tab search. That one is a REAL cost: archiving works in the
  //     browser build, so in a browser tab the key may be swallowed before the page sees it while
  //     the control still names it. The act stays one press away in the menu, and this is the
  //     honest trade for a chord a person will actually use in the app they actually use.
  {
    id: "archive-record",
    keys: "Cmd/Ctrl+Shift+A",
    ariaKeyShortcuts: "Meta+Shift+A Control+Shift+A",
    action: "archive this record, or take it back",
    home: "[data-shortcut-home='archive-record']",
    combo: { key: "a", mod: true, shift: true },
  },
  {
    id: "rename-record",
    keys: "Cmd/Ctrl+Shift+R",
    ariaKeyShortcuts: "Meta+Shift+R Control+Shift+R",
    action: "rename this record's folder",
    home: "[data-shortcut-home='rename-record']",
    combo: { key: "r", mod: true, shift: true },
  },
  {
    id: "close",
    keys: "Escape",
    ariaKeyShortcuts: "Escape",
    action: "close the pane",
    home: "[data-shortcut-home='close']",
    combo: { key: "Escape" },
  },
];

const BY_ID = new Map<ShortcutId, Shortcut>(SHORTCUTS.map((s) => [s.id, s]));

/**
 * The entry, or a throw.
 *
 * NOT `undefined`, and not a default. A caller asking for a shortcut that does not exist has a
 * typo or a stale id, and handing it a silently inert combo would install a keystroke that
 * matches nothing -- the exact failure this registry exists to make impossible. Absence refuses.
 */
export const shortcutFor = (id: ShortcutId): Shortcut => {
  const found = BY_ID.get(id);
  if (found === undefined) throw new Error(`no shortcut registered as ${id}`);
  return found;
};

/**
 * Does this event fire that shortcut?
 *
 * EVERY MODIFIER IS CHECKED, present or absent. A predicate that tests only the modifiers it
 * wants lets a neighbouring chord through: `Cmd+Shift+M` would also fire on `Cmd+Ctrl+Shift+M`,
 * and the comment shortcut would steal a keystroke meant for something else. Absent means
 * absent.
 */
export const matchShortcut = (id: ShortcutId, event: KeyboardEvent): boolean => {
  const { combo } = shortcutFor(id);
  if (event.key.toLowerCase() !== combo.key.toLowerCase()) return false;
  if ((combo.mod === true) !== (event.metaKey || event.ctrlKey)) return false;
  if (combo.shiftEither !== true && (combo.shift === true) !== event.shiftKey) return false;
  if ((combo.alt === true) !== event.altKey) return false;
  return true;
};

/**
 * What a control says about its own key: `"Bold\nCmd/Ctrl+B"`.
 *
 * One helper rather than a convention, so a control cannot name its key in a shape the gate does
 * not recognise -- which would be a passing gate over an undiscoverable shortcut.
 */
/**
 * Is this a Mac? Read once, defensively, and never from a bare `navigator.platform` alone.
 *
 * `userAgentData.platform` is the supported reading and `platform` the deprecated fallback; in
 * jsdom and in node both are absent or empty, which resolves to "not a Mac" — the right default,
 * because the Cmd-less spelling is the one a reader on any other platform needs.
 */
const onMac = (win: Window | undefined = typeof window === "undefined" ? undefined : window): boolean => {
  const nav = win?.navigator as (Navigator & { userAgentData?: { platform?: string } }) | undefined;
  const named = nav?.userAgentData?.platform ?? nav?.platform ?? "";
  return /mac/iu.test(named);
};

/** The Mac spelling of each modifier, in the order Apple prints them. */
const MAC_KEY: Record<string, string> = { Escape: "\u238B", Enter: "\u21A9" };

/**
 * WHAT A READER ON THIS MACHINE ACTUALLY PRESSES.
 *
 * The registry's `keys` is the CANONICAL spelling — "Cmd/Ctrl+Shift+A" — which is what a
 * cross-platform document should say and what the gate pins. It is not what a person should
 * read on a control: Julian, 2026-09-13, "it should only ever show the platform relevant
 * shortcuts everywhere". Half of "Cmd/Ctrl" is always wrong for the person looking at it, and a
 * Mac prints modifiers as symbols with no separator.
 *
 * DERIVED FROM `combo`, never from `keys`. A hand-written label can disagree with the keystroke
 * it names — that is a lie the gate cannot catch, because the gate compares the label to itself.
 * Rendering from the combo makes the two unable to drift.
 */
export const keysFor = (id: ShortcutId, mac: boolean = onMac()): string => {
  const { combo } = shortcutFor(id);
  const key = combo.key.length === 1 ? combo.key.toUpperCase() : combo.key;
  if (mac) {
    return `${combo.mod === true ? "\u2318" : ""}${combo.shift === true ? "\u21E7" : ""}`
      + `${combo.alt === true ? "\u2325" : ""}${MAC_KEY[key] ?? key}`;
  }
  const parts = [
    ...(combo.mod === true ? ["Ctrl"] : []),
    ...(combo.shift === true ? ["Shift"] : []),
    ...(combo.alt === true ? ["Alt"] : []),
    key,
  ];
  return parts.join("+");
};

export const shortcutTooltip = (id: ShortcutId, label?: string): string => {
  const shortcut = shortcutFor(id);
  return `${label ?? shortcut.action}\n${keysFor(id)}`;
};

/** Match the registry and activate the advertised control; capture precedes native link prompts. */
export const bindToolbarShortcuts = (
  host: HTMLElement, toolbar: HTMLElement, refresh: () => void, composing: () => boolean,
): (() => void) => {
  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.defaultPrevented || event.isComposing || composing() || host.closest("[inert], [hidden]")) return;
    const selection = host.ownerDocument.getSelection();
    if (!selection || selection.isCollapsed || !host.contains(selection.anchorNode) || !host.contains(selection.focusNode)) return;
    // `matchedByLibrary` marks the keys @zettel/* reads for itself; the three named here are
    // newsprint's own, matched and dispatched to their control by this binder. `collapse` is one
    // of them — the library has no details keystroke, and claiming it did would have made the
    // gate's dispatch check a statement about a module that never sees the key.
    const shortcut = SHORTCUTS.find(s =>
      (s.matchedByLibrary || s.id === "comment" || s.id === "selection-tools" || s.id === "collapse")
      && matchShortcut(s.id, event));
    if (!shortcut) return;
    refresh();
    const button = shortcut.id === "selection-tools"
      ? toolbar.querySelector<HTMLElement>("summary, button:not(:disabled)")
      : toolbar.querySelector<HTMLButtonElement>(`button[data-shortcut-home="${shortcut.id}"]:not(:disabled)`);
    if (!button || button.closest("[hidden]")) return;
    event.preventDefault();
    // view-dom does not test defaultPrevented: stop this selection action firing twice.
    event.stopImmediatePropagation();
    if (shortcut.id === "selection-tools") button.focus();
    else button.click();
  };
  host.addEventListener("keydown", onKeyDown, true);
  return () => host.removeEventListener("keydown", onKeyDown, true);
};
