// @vitest-environment jsdom
// Tables written before merged cells were dropped: a peer may still send a merge change, and a
// stored record may still carry merge data in `props`. Neither is read any more.
import { expect, test } from "vitest";
import { apply, createAllocator, doc, marker, pid, requireIsland, text, tx, type Doc, type Skip } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "@zettel/view-dom";
import { tableIsland, cellKey, invertTableChange, registerTableIsland, tableView, type TableChange } from "./index.js";

registerTableIsland();

const T = pid("t", 0);
const [r0, r1, c0, c1] = [pid("r", 0), pid("r", 1), pid("c", 0), pid("c", 1)];
const cell = (peer: string, s: string): Doc => doc(marker(pid(peer, 0), "paragraph"), text(pid(peer, 1), s));
const twoByTwo = () => tableIsland(T, [r0, r1], [c0, c1], {
  [cellKey(r0, c0)]: cell("a", "A"), [cellKey(r0, c1)]: cell("b", "B"),
  [cellKey(r1, c0)]: cell("c", "C"), [cellKey(r1, c1)]: cell("d", "D"),
});
const mergeChange = { kind: "mergeCells", id: pid("m", 0), anchorRow: r0, anchorCol: c0, rows: [r0, r1], cols: [c0, c1] };

test("a mergeCells change from an older peer is a no-op and reports no throw", () => {
  const before = doc(marker(pid("p", 0), "paragraph"), twoByTwo());
  const skips: Skip[] = [];
  let after: Doc | undefined;
  expect(() => { after = apply(before, tx({ peer: "old", origin: "peer" }, { op: "island", islandId: T, change: mergeChange }), (s) => skips.push(s)); }).not.toThrow();
  expect(requireIsland(after!, T).island.props).toEqual(requireIsland(before, T).island.props);
  expect(skips).toEqual([]);
  expect(invertTableChange(twoByTwo(), mergeChange as unknown as TableChange, createAllocator("u", 1))).toBeNull();
});

test("a table whose props still carry a merges array renders as a plain grid", () => {
  const t = twoByTwo();
  const stale = { ...t, props: { ...t.props, merges: [{ id: pid("m", 0), anchorRow: r0, anchorCol: c0, rows: [r0, r1], cols: [c0, c1] }], mergeLiveness: {} } };
  const d = doc(marker(pid("p", 0), "paragraph"), stale);
  const { root } = render(d, project(d), { views: { table: tableView } });
  const tds = [...root.querySelectorAll("td")];
  expect(tds).toHaveLength(4);
  expect(tds.map((td) => td.textContent)).toEqual(["A", "B", "C", "D"]);
  for (const td of tds) {
    expect(td.hasAttribute("rowspan")).toBe(false);
    expect(td.hasAttribute("colspan")).toBe(false);
  }
});
