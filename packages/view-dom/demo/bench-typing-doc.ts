import { doc, marker, pid, sumTree, text, type Doc, type PositionId, type Run } from "@zettel/model";
import { cellKey, tableIsland } from "@zettel/island-table";
import { figureIsland } from "@zettel/island-figure";

// A generated document of about `n` blocks for the typing bench (bench-typing.ts, and the jsdom
// comparison): mostly paragraphs, a heading every 40 blocks, a list of 3 to 5 items every 30,
// a code block every 100, and one table and one figure a little past the middle. Every id is
// the peer "seed"'s; a text run claims one counter per character.

const WORDS = [
  "the", "record", "keeps", "every", "edit", "as", "a", "small", "transaction", "and", "readers",
  "follow", "along", "while", "someone", "types", "into", "paragraph", "near", "middle", "of", "long",
  "document", "with", "lists", "headings", "code", "notes", "margins", "quiet", "afternoon", "light",
];

// Deterministic prose of 80 to 160 characters for block `i`.
const sentence = (i: number): string => {
  const want = 80 + ((i * 37) % 81);
  let s = "", k = i * 7;
  while (s.length < want) { s += (s === "" ? "" : " ") + WORDS[k % WORDS.length]!; k += 3 + (i % 5); }
  return s.charAt(0).toUpperCase() + s.slice(1) + ".";
};

export interface BenchDoc {
  readonly doc: Doc;
  /** Markers made (each block, each list container, each list item). */
  readonly blocks: number;
  /** data-z of paragraphs near the start, the middle and the end, and of a list item and the table. */
  readonly targets: { readonly start: string; readonly middle: string; readonly end: string; readonly listItem: string; readonly table: string };
}

const z = (id: PositionId): string => `${id.peer}:${id.counter}`;

export const benchDoc = (n: number): BenchDoc => {
  const runs: Run[] = [];
  let counter = 0;
  const next = (len = 1): PositionId => { const id = pid("seed", counter); counter += len; return id; };
  const t = (s: string): void => { runs.push(text(next(s.length), s)); };
  let blocks = 0;
  const islandAt = n >> 1;
  let start = "", middle = "", end = "", listItem = "", table = "";
  for (let i = 0; blocks < n; i++) {
    if (i === islandAt + 3) {
      const tbl = next(), r0 = next(), r1 = next(), c0 = next(), c1 = next();
      let cc = 0;
      const cell = (s: string): Doc => {
        const m = pid("cell", cc++), at = pid("cell", cc);
        cc += s.length;
        return doc(marker(m, "paragraph"), text(at, s));
      };
      const m = next();
      runs.push(marker(m, "paragraph"), tableIsland(tbl, [r0, r1], [c0, c1], {
        [cellKey(r0, c0)]: cell("First cell of the table"), [cellKey(r0, c1)]: cell("Second cell"),
        [cellKey(r1, c0)]: cell("Third cell"), [cellKey(r1, c1)]: cell("Fourth cell"),
      }));
      table = z(m);
      blocks++;
      continue;
    }
    if (i === islandAt + 10) {
      const media = doc(marker(pid("fig", 0), "paragraph"), text(pid("fig", 1), "media"));
      const caption = doc(marker(pid("fig", 10), "paragraph"), text(pid("fig", 11), "A figure caption"));
      runs.push(marker(next(), "paragraph"), figureIsland(next(), media, caption));
      blocks++;
      continue;
    }
    if (i % 40 === 5) {
      runs.push(marker(next(), i % 80 === 5 ? "heading" : "heading-2"));
      t(`Section ${i}: ${WORDS[i % WORDS.length]}`);
      blocks++;
      continue;
    }
    if (i % 30 === 17) {
      const list = next();
      runs.push(marker(list, "list"));
      blocks++;
      const items = 3 + (i % 3);
      for (let k = 0; k < items; k++) {
        const item = next();
        runs.push(marker(item, "list-item", {}, list));
        t(sentence(i + k).slice(0, 60));
        blocks++;
        if (listItem === "" && i > islandAt && k === 1) listItem = z(item);
      }
      continue;
    }
    if (i % 100 === 53) {
      runs.push(marker(next(), "code", { lang: "ts" }));
      t(`const value${i} = compute(${i});\nif (value${i} > 0) return value${i};\nreturn 0;`);
      blocks++;
      continue;
    }
    const p = next();
    runs.push(marker(p, "paragraph"));
    t(sentence(i));
    blocks++;
    if (start === "" && i >= 2) start = z(p);
    if (middle === "" && i >= (n >> 1) - 20 && i % 40 !== 4) middle = z(p);
    if (blocks <= n - 3) end = z(p);
  }
  return { doc: { store: sumTree(runs), markOps: [] }, blocks, targets: { start, middle, end, listItem, table } };
};
