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

test("a comment beside the pasted blocks makes no block", () => {
  expect(read("<!--StartFragment--><p>Red</p><!--EndFragment-->")).toEqual(["paragraph#0", '"Red"']);
  expect(read("<html><body><!--StartFragment--><p>a</p><!--x--><p>b</p><!--EndFragment--></body></html>")).toEqual(["paragraph#0", '"a"', "paragraph#2", '"b"']);
});

test("a comment inside loose text leaves the one paragraph that text makes", () => {
  expect(read("<!--StartFragment-->one <b>two</b><!--EndFragment--><p>three</p>")).toEqual(["paragraph#0", '"one two"', "paragraph#8", '"three"']);
});

test("a comment inside a list, an item, a quote or a table cell makes no block either", () => {
  expect(read("<ul><!--c--><li>a</li><!--c--><li>b</li><!--c--></ul>")).toEqual(["list#0", "list-item#1", '"a"', "list-item#3", '"b"']);
  expect(read("<ul><li><!--c--><p>a</p><!--c--><ul><li>b</li></ul></li></ul>")).toEqual(["list#0", "list-item#1", '"a"', "list#3", "list-item#4", '"b"']);
  expect(read("<blockquote><!--c--><p>a</p><!--c--></blockquote>")).toEqual(read("<blockquote><p>a</p></blockquote>"));
  expect(read("<table><tr><td><!--c--><p>a</p><!--c--></td></tr></table>")).toEqual(read("<table><tr><td><p>a</p></td></tr></table>"));
});
