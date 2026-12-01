// @vitest-environment jsdom
// A view is typed by what its definition declares. These assertions are compile-time: the
// typechecker (`node scripts/typecheck-all.mjs`) is what fails them, each `@ts-expect-error` line
// included.
import { expectTypeOf, test } from "vitest";
import { defaultMarks, defineInlineObject, defineIsland, defineMark, type MarkDef } from "@zettel/model";
import { defaultViews } from "./default-views.js";
import { view, type InlineObject, type Island, type Mark, type View } from "./islands/island-view.js";

const callout = view(defineIsland("callout", { attrs: { tone: ["info", "warn"], collapsed: "boolean", width: "number" } }), (node, ctx) => {
  expectTypeOf(node.attrs.tone).toEqualTypeOf<"info" | "warn" | undefined>();
  expectTypeOf(node.attrs.collapsed).toEqualTypeOf<boolean | undefined>();
  expectTypeOf(node.attrs.width).toEqualTypeOf<number | undefined>();
  // @ts-expect-error a name the definition does not declare
  void node.attrs.colour;
  const el = document.createElement("aside");
  el.addEventListener("click", () => {
    ctx.setAttr("tone", "warn");
    ctx.setAttr("width", 300);
    // @ts-expect-error a member the enum does not declare
    ctx.setAttr("tone", "loud");
    // @ts-expect-error a string for a number attribute
    ctx.setAttr("width", "x");
    // @ts-expect-error a name the definition does not declare
    ctx.setAttr("colour", "red");
  });
  return el;
});
const comment = view(defineMark("comment", { expands: false, value: "string" }), (value) => {
  expectTypeOf(value).toEqualTypeOf<string>();
  // @ts-expect-error a string value read as a number
  const n: number = value;
  return Object.assign(document.createElement("span"), { title: String(n) });
});
const highlight = view(defineMark("highlight", { expands: true }), () => document.createElement("mark"));
const date = view(defineInlineObject("date", { props: { iso: "string" } }), (props) => {
  expectTypeOf(props.iso).toEqualTypeOf<string | undefined>();
  // @ts-expect-error a name the definition does not declare
  void props.when;
  return document.createElement("time");
});

test("an island's view is handed its declared attributes, and its ctx.setAttr takes only those", () => {
  expectTypeOf(callout).toEqualTypeOf<Island<{ readonly tone: readonly ["info", "warn"]; readonly collapsed: "boolean"; readonly width: "number" }>>();
});

test("a mark that declares nothing is handed exactly true; a valued mark its value's type", () => {
  expectTypeOf(defineMark("bold", { expands: true })).toEqualTypeOf<MarkDef<undefined>>();
  expectTypeOf(highlight.view).parameter(0).toEqualTypeOf<true>();
  expectTypeOf(comment.view).parameter(0).toEqualTypeOf<string>();
});

test("the default link mark's view is handed a string", () => {
  expectTypeOf(defaultMarks.link).toEqualTypeOf<MarkDef<"string">>();
  expectTypeOf(view(defaultMarks.link, () => document.createElement("a")).view).parameter(0).toEqualTypeOf<string>();
});

test("an inline object's view is handed its declared props", () => {
  expectTypeOf(date).toEqualTypeOf<InlineObject<{ readonly iso: "string" }>>();
});

test("one list holds typed entries of every kind beside the defaults, with no cast", () => {
  const views: readonly View[] = [...defaultViews, callout, comment, highlight, date];
  const islands: readonly Island[] = [callout];
  const marks: readonly Mark[] = [comment, highlight];
  expectTypeOf(views).toEqualTypeOf<readonly View[]>();
  expectTypeOf(islands).toEqualTypeOf<readonly Island[]>();
  expectTypeOf(marks).toEqualTypeOf<readonly Mark[]>();
});
