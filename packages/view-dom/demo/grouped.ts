import { doc, marker, materialize, pid, sumTree, text, type Doc, type PositionId, type Run } from "@zettel/model";
import { cellKey, table, tableIsland } from "@zettel/island-table";
import { createEditor } from "../../editor/src/index.js";
import { groupCss, kit } from "../../kit/src/index.js";

// Grouped top-level blocks in a real browser (../e2e/grouped.e2e.ts): `createEditor(kit)` with the
// table view on `?n=` blocks (2,000 when omitted), grouped by `?groups=` (100 when omitted, 0 for
// the ungrouped control) with the kit's `groupCss` on the page. Block i is the paragraph
// "Paragraph i." except block 99, a list of three items ("Item a", "Item b", "Item c"), and block
// 100, a paragraph holding a two-by-two table: so at 100 to a group the list ends the first group
// and the table begins the second.

const params = new URLSearchParams(location.search);
const n = Number(params.get("n") ?? "2000");
const size = Number(params.get("groups") ?? "100");

const build = (): Doc => {
  const runs: Run[] = [];
  let counter = 0;
  const next = (len = 1): PositionId => { const id = pid("seed", counter); counter += len; return id; };
  const t = (s: string): void => { runs.push(text(next(s.length), s)); };
  for (let i = 0; i < n; i++) {
    if (i === 99) {
      const list = next();
      runs.push(marker(list, "list"));
      for (const item of ["a", "b", "c"]) { runs.push(marker(next(), "list-item", {}, list)); t(`Item ${item}`); }
      continue;
    }
    if (i === 100) {
      const tbl = next(), r0 = next(), r1 = next(), c0 = next(), c1 = next();
      let cc = 0;
      const cell = (s: string): Doc => { const m = pid("cell", cc++), at = pid("cell", cc); cc += s.length; return doc(marker(m, "paragraph"), text(at, s)); };
      runs.push(marker(next(), "paragraph"), tableIsland(tbl, [r0, r1], [c0, c1], {
        [cellKey(r0, c0)]: cell("Cell one"), [cellKey(r0, c1)]: cell("Cell two"),
        [cellKey(r1, c0)]: cell("Cell three"), [cellKey(r1, c1)]: cell("Cell four"),
      }));
      continue;
    }
    runs.push(marker(next(), "paragraph"));
    t(`Paragraph ${i}.`);
  }
  return { store: sumTree(runs), markOps: [] };
};

const host = document.getElementById("editor")!;
if (size > 0) {
  const style = document.createElement("style");
  style.textContent = groupCss;
  document.head.append(style);
}
const editor = createEditor({ ...kit, views: [...kit.views, table], doc: build(), peer: "user", ...(size > 0 ? { groups: { size } } : {}) });
editor.mount(host);

// The top-level block elements in order, grouped or not.
const blocks = (): HTMLElement[] => [...host.children].flatMap((c) => c.hasAttribute("data-z-group") ? [...c.children] : [c]) as HTMLElement[];

const api = {
  editor,
  blocks: () => blocks().length,
  /** The text of each top-level block. */
  texts: () => blocks().map((el) => el.textContent ?? ""),
  /** The index of the top-level block holding the selection's focus, or -1. */
  focusBlock: (): number => {
    const focus = window.getSelection()?.focusNode ?? null;
    return focus === null ? -1 : blocks().findIndex((el) => el.contains(focus));
  },
  /** Puts the caret in top-level block `i`, at the end of its first text node (or `at`). */
  caretIn: (i: number, where: "start" | "end" = "end"): void => {
    const el = blocks()[i]!;
    const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    const first = w.nextNode() as Text | null;
    host.focus();
    const r = document.createRange();
    if (first === null) r.setStart(el, 0);
    else r.setStart(first, where === "start" ? 0 : first.length);
    r.collapse(true);
    const s = window.getSelection()!;
    s.removeAllRanges();
    s.addRange(r);
  },
  /** For each group, its block count and whether it is marked near; [] ungrouped. */
  groups: () => [...host.querySelectorAll(":scope > [data-z-group]")].map((g) => ({ blocks: g.children.length, near: g.hasAttribute("data-z-near") })),
  materialize: () => materialize(editor.doc),
};

(window as unknown as { __grouped: typeof api }).__grouped = api;
