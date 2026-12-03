// @vitest-environment jsdom
// `fromHtml` and `fromMarkdown` with the probe's own views, from the public surface only.
import { expect, test } from "vitest";
import { builtinViews, createEditor, fromHtml, fromMarkdown, toHtml, toMarkdown, type Doc } from "@zettel/editor";
import { callout, calloutMd, highlight, highlightMd } from "./index.js";
import { shape } from "./harness.js";

const views = [...builtinViews, callout, highlight];
const outline = (d: Doc): string => shape(createEditor({ views, doc: d }));
const HTML = '<p>A <mark data-color="pink">highlight</mark>.</p><aside class="callout" data-tone="warn"><p>Careful</p></aside>';

test("a callout with its tone and a highlight with its colour come back from their own HTML", () => {
  const d = fromHtml(HTML, { views });
  expect(outline(d)).toBe('paragraph "A highlight."\ncallout[tone=warn]\n  paragraph "Careful"');
  expect(toHtml(d, { views })).toContain('<mark data-color="pink">highlight</mark>');
  const back = fromHtml(toHtml(d, { views }), { views });
  expect(outline(back)).toBe(outline(d));
  expect(toHtml(back, { views })).toBe(toHtml(d, { views }));
});

test("GAP: Markdown reads no host block or mark: the callout and the highlight come back as their spelling", () => {
  const md = toMarkdown(fromHtml(HTML, { views }), { writers: [calloutMd, highlightMd], schema: createEditor({ views }).schema });
  expect(md).toBe("A ==highlight==.\n\n> [!warn]\n> Careful\n");
  expect(outline(fromMarkdown(md, { views }))).toBe('paragraph "A ==highlight==."\nblockquote "[!warn] Careful"');
});
