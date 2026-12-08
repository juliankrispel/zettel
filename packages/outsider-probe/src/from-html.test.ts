// @vitest-environment jsdom
// `fromHtml` and `fromMarkdown` with the probe's own views, from the public surface only.
import { expect, test } from "vitest";
import { createEditor, fromHtml, schemaOf, toHtml, type Doc, type Vocabulary } from "@zettel/editor";
import { fromMarkdown, kit, toMarkdown } from "@zettel/kit";
import { callout, calloutMd, highlight, highlightMd } from "./index.js";
import { shape } from "./harness.js";

const probe: Vocabulary = { ...kit, views: [...kit.views, callout, highlight] };
const outline = (d: Doc): string => shape(createEditor({ ...probe, doc: d }));
const HTML = '<p>A <mark data-color="pink">highlight</mark>.</p><aside class="callout" data-tone="warn"><p>Careful</p></aside>';

test("a callout with its tone and a highlight with its colour come back from their own HTML", () => {
  const d = fromHtml(HTML, probe);
  expect(outline(d)).toBe('paragraph "A highlight."\ncallout[tone=warn]\n  paragraph "Careful"');
  expect(toHtml(d, probe)).toContain('<mark data-color="pink">highlight</mark>');
  const back = fromHtml(toHtml(d, probe), probe);
  expect(outline(back)).toBe(outline(d));
  expect(toHtml(back, probe)).toBe(toHtml(d, probe));
});

test("GAP: Markdown reads no host block or mark: the callout and the highlight come back as their spelling", () => {
  const md = toMarkdown(fromHtml(HTML, probe), { writers: [calloutMd, highlightMd], schema: schemaOf(probe) });
  expect(md).toBe("A ==highlight==.\n\n> [!warn]\n> Careful\n");
  expect(outline(fromMarkdown(md, probe))).toBe('paragraph "A ==highlight==."\nblockquote "[!warn] Careful"');
});
