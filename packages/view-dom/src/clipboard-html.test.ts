// @vitest-environment jsdom
// What the HTML reader makes of a paste's comments: Word, and Chrome on Windows, wrap what they
// copy in <!--StartFragment--> ... <!--EndFragment-->.
import { expect, test } from "vitest";
import { createAllocator } from "@zettel/model";
import { schemaOf } from "@zettel/editor";
import { kit } from "@zettel/kit";
import { htmlContent } from "./clipboard-html.js";

// Each run as `type#counter` for a marker or its text quoted.
const read = (html: string): string[] =>
  htmlContent({ source: html, plain: "", block: true }, createAllocator("p"), 0, undefined, schemaOf(kit), kit.views)!
    .content.map((r) => r.kind === "marker" ? `${r.markerType}#${r.id.counter}` : r.kind === "text" ? JSON.stringify(r.text) : r.kind);

test.fails("a comment beside the pasted blocks makes no block", () => {
  expect(read("<!--StartFragment--><p>Red</p><!--EndFragment-->")).toEqual(["paragraph#0", '"Red"']);
  expect(read("<html><body><!--StartFragment--><p>a</p><!--x--><p>b</p><!--EndFragment--></body></html>")).toEqual(["paragraph#0", '"a"', "paragraph#2", '"b"']);
});

test("a comment inside loose text leaves the one paragraph that text makes", () => {
  expect(read("<!--StartFragment-->one <b>two</b><!--EndFragment--><p>three</p>")).toEqual(["paragraph#0", '"one two"', "paragraph#8", '"three"']);
});
