// @vitest-environment jsdom
// A view is typed by what its definition declares. These assertions are compile-time: the
// typechecker (`node scripts/typecheck-all.mjs`) is what fails them, each `@ts-expect-error` line
// included.
import { expectTypeOf, test } from "vitest";
import { defineBlock, defineInlineObject, defineIsland, defineMark, type AttrValues, type IslandDef, type MarkDef } from "@zettel/model";
import { kit } from "@zettel/kit";
// That the kit's link mark view is handed a string is in packages/kit/src/view-types.test.ts.
import { view, type Block, type BlockCtx, type InlineObject, type Island, type Mark, type View } from "./islands/island-view.js";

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

const panel = view(defineBlock("callout", { attrs: { tone: ["info", "warn"], collapsed: "boolean" } }), (attrs, ctx) => {
  expectTypeOf(attrs.tone).toEqualTypeOf<"info" | "warn" | undefined>();
  expectTypeOf(attrs.collapsed).toEqualTypeOf<boolean | undefined>();
  // @ts-expect-error a name the definition does not declare
  void attrs.colour;
  // @ts-expect-error a member the enum does not declare
  const loud: typeof attrs.tone = "loud";
  const el = Object.assign(document.createElement("section"), { title: String(loud) });
  el.addEventListener("click", () => {
    ctx.setAttr("collapsed", true);
    // @ts-expect-error a string for a boolean attribute
    ctx.setAttr("collapsed", "yes");
    // @ts-expect-error a name the definition does not declare
    ctx.setAttr("open", true);
  });
  return el;
});

test("a block's view is handed its declared attributes and a ctx whose setAttr takes only those; an entry may leave its view out", () => {
  expectTypeOf(panel).toEqualTypeOf<Block<{ readonly tone: readonly ["info", "warn"]; readonly collapsed: "boolean" }>>();
  expectTypeOf(view(defineBlock("p"), () => document.createElement("p")).view).toEqualTypeOf<((attrs: AttrValues<{}>, ctx: BlockCtx<{}>) => HTMLElement) | undefined>();
  const plain: Block = { definition: defineBlock("plain") };
  expectTypeOf(plain).toEqualTypeOf<Block>();
});

// A figure-like island: its view reads its declared props typed, and nothing else.
const picture = view(defineIsland("picture", { attrs: { width: "number" }, props: { src: "string", alt: "string" } }), (node) => {
  expectTypeOf(node.props.src).toEqualTypeOf<string | undefined>();
  expectTypeOf(node.props.alt).toEqualTypeOf<string | undefined>();
  expectTypeOf(node.attrs.width).toEqualTypeOf<number | undefined>();
  // @ts-expect-error a prop the definition does not declare
  void node.props.asset;
  return document.createElement("figure");
});

test("an island's view is handed its declared attributes, and its ctx.setAttr takes only those", () => {
  expectTypeOf(callout).toEqualTypeOf<Island<{ readonly tone: readonly ["info", "warn"]; readonly collapsed: "boolean"; readonly width: "number" }, {}>>();
});

test("an island's view is handed its declared props; one that declares none is handed no prop", () => {
  expectTypeOf(picture).toEqualTypeOf<Island<{ readonly width: "number" }, { readonly src: "string"; readonly alt: "string" }>>();
  expectTypeOf(defineIsland("bare")).toEqualTypeOf<IslandDef<{}, {}>>();
  view(defineIsland("bare"), (node) => {
    // @ts-expect-error an island that declares no props is handed none
    void node.props.src;
    return document.createElement("div");
  });
  const any: Island = picture;
  expectTypeOf(any.definition).toEqualTypeOf<IslandDef>();
});

test("a mark that declares nothing is handed exactly true; a valued mark its value's type", () => {
  expectTypeOf(defineMark("bold", { expands: true })).toEqualTypeOf<MarkDef<undefined>>();
  expectTypeOf(highlight.view).parameter(0).toEqualTypeOf<true>();
  expectTypeOf(comment.view).parameter(0).toEqualTypeOf<string>();
});

test("an inline object's view is handed its declared props", () => {
  expectTypeOf(date).toEqualTypeOf<InlineObject<{ readonly iso: "string" }>>();
});

test("one list holds typed entries of every kind beside the defaults, with no cast", () => {
  const views: readonly View[] = [...kit.views, panel, { definition: defineBlock("plain") }, callout, picture, comment, highlight, date];
  const islands: readonly Island[] = [callout, picture];
  const marks: readonly Mark[] = [comment, highlight];
  expectTypeOf(views).toEqualTypeOf<readonly View[]>();
  expectTypeOf(islands).toEqualTypeOf<readonly Island[]>();
  expectTypeOf(marks).toEqualTypeOf<readonly Mark[]>();
});
