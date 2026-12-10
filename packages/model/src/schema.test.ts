import { test, expect, describe } from "vitest";
import { createSchema, defineBlock, defineInlineObject, defineIsland, defineMark, RESERVED_MARKS, ROOT } from "./schema.js";

const base = { name: "t", version: 1, textBlock: "paragraph" };

test("lists nest to any depth and flatten in order", () => {
  const p = defineBlock("paragraph", { group: "text-block" });
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [[p], [[defineMark("bold", { expands: true })]]] });
  expect(s.knowsBlock("paragraph")).toBe(true);
  expect(s.mark("bold")?.expands).toBe(true);
});

test("the same definition object supplied twice is not a clash", () => {
  const p = defineBlock("paragraph");
  expect(() => createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [p, [p]] })).not.toThrow();
});

test("prototype keys are unknown blocks, not lookups", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: defineBlock("paragraph") });
  for (const k of ["constructor", "toString", "__proto__", "hasOwnProperty"]) {
    expect(s.knowsBlock(k)).toBe(false);
    expect(s.canContain(k, "paragraph")).toBe(false);
    expect(s.canContain(ROOT, k)).toBe(false);
    expect(s.attrNamesOf(k)).toEqual([]);
    expect(s.mark(k)).toBeUndefined();
  }
});

test("multiline is carried to the schema and its data only when set", () => {
  const s = createSchema({ ...base, use: [defineBlock("paragraph", { multiline: false }), defineBlock("verse", { multiline: true })] });
  expect([s.block("paragraph")?.multiline, s.block("verse")?.multiline, "multiline" in s.data.blocks["paragraph"]!, s.data.blocks["verse"]?.multiline])
    .toEqual([undefined, true, false, true]);
});

test("groups resolve in contains and in root", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", root: ["text-block"], use: [
    defineBlock("paragraph", { group: "text-block" }),
    defineBlock("heading", { group: "text-block" }),
    defineBlock("box", { text: false, contains: ["text-block"] }),
  ] });
  expect(s.canContain("box", "heading")).toBe(true);
  expect(s.canContain("box", "box")).toBe(false);
  expect(s.canContain(ROOT, "paragraph")).toBe(true);
  expect(s.canContain(ROOT, "box")).toBe(false);
  expect(s.data.blocks["box"]!.contains).toEqual(["paragraph", "heading"]);
});

test("root defaults to every block that declares no default container", () => {
  const s = createSchema({ ...base, use: [defineBlock("paragraph"), defineBlock("box", { text: false })] });
  expect(s.canContain(ROOT, "paragraph")).toBe(true);
  expect(s.canContain(ROOT, "box")).toBe(true);
  expect(s.data.root).toEqual(["paragraph", "box"]);
});

test("with no root given, a block that declares a default container is not allowed at root", () => {
  const s = createSchema({ ...base, use: [
    defineBlock("paragraph"),
    defineBlock("item", { defaultContainer: "box" }),
    defineBlock("box", { text: false, contains: ["item"] }),
  ] });
  expect(s.canContain(ROOT, "item")).toBe(false);
  expect(s.canContain(ROOT, "box")).toBe(true);
  expect(s.canContain(ROOT, "paragraph")).toBe(true);
  expect(s.data.root).toEqual(["paragraph", "box"]);
});

test("an explicit root may still allow a block that declares a default container", () => {
  const s = createSchema({ ...base, root: ["paragraph", "item"], use: [
    defineBlock("paragraph"),
    defineBlock("item", { defaultContainer: "box" }),
    defineBlock("box", { text: false, contains: ["item"] }),
  ] });
  expect(s.canContain(ROOT, "item")).toBe(true);
  expect(s.canContain(ROOT, "box")).toBe(false);
});

test("with no root given, a text block that declares a default container is refused", () => {
  expect(() => createSchema({ ...base, use: [
    defineBlock("paragraph", { defaultContainer: "box" }),
    defineBlock("box", { text: false, contains: ["paragraph"] }),
  ] })).toThrow('schema: root does not allow textBlock "paragraph"');
});

test("a name used as both a group and a block resolves to the block plus the group's members", () => {
  const s = createSchema({ ...base, use: [
    defineBlock("paragraph"),
    defineBlock("list", { text: false, contains: ["list"], group: "other" }),
    defineBlock("bullet", { text: false, group: "list" }),
    defineBlock("ordered", { text: false, group: "list" }),
    defineBlock("wrap", { text: false, contains: ["list"] }),
  ] });
  expect(s.data.blocks["wrap"]!.contains).toEqual(["list", "bullet", "ordered"]);
  expect(s.canContain("wrap", "list")).toBe(true);
  expect(s.canContain("wrap", "bullet")).toBe(true);
  expect(s.canContain("wrap", "paragraph")).toBe(false);
});

test("canContain is false when either side is unknown", () => {
  const s = createSchema({ ...base, use: defineBlock("paragraph") });
  expect(s.canContain("nope", "paragraph")).toBe(false);
  expect(s.canContain(ROOT, "nope")).toBe(false);
});

test("markBias: structural marks and attributes never expand", () => {
  const s = createSchema({ name: "t", version: 1, textBlock: "paragraph", use: [
    defineBlock("paragraph", { attrs: { tone: ["a", "b"] } }), defineMark("bold", { expands: true }), defineMark("link", { expands: false, value: "string" }),
  ] });
  const fixed = { startBias: "before", endBias: "after" }, grows = { startBias: "after", endBias: "before" };
  for (const n of ["blockType", "parent", "tone", "link"]) expect(s.markBias(n)).toEqual(fixed);
  for (const n of ["bold", "never-declared"]) expect(s.markBias(n)).toEqual(grows);
});

test("attrNamesOf and isAttr report declared attributes", () => {
  const s = createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { tone: "string", n: "number" } })] });
  expect([...s.attrNamesOf("paragraph")].sort()).toEqual(["n", "tone"]);
  expect(s.isAttr("tone")).toBe(true);
  expect(s.isAttr("bold")).toBe(false);
});

test("defaultContainerOf names the declared container", () => {
  const s = createSchema({ ...base, use: [
    defineBlock("paragraph"),
    defineBlock("item", { text: true, defaultContainer: "list" }),
    defineBlock("list", { text: false, contains: ["item"] }),
  ] });
  expect(s.defaultContainerOf("item")).toBe("list");
  expect(s.defaultContainerOf("paragraph")).toBeUndefined();
  expect(s.defaultContainerOf("nope")).toBeUndefined();
});

test("inline objects are kept in the data", () => {
  const s = createSchema({ ...base, use: [defineBlock("paragraph"), defineInlineObject("mention", { props: { who: "string" } })] });
  expect(s.data.inlineObjects["mention"]).toEqual({ props: { who: "string" } });
});

test("data is JSON-serializable and frozen", () => {
  const s = createSchema({ name: "t", version: 2, textBlock: "paragraph", use: defineBlock("paragraph") });
  expect(JSON.parse(JSON.stringify(s.data))).toEqual(s.data);
  expect(Object.isFrozen(s.data) && Object.isFrozen(s.data.blocks)).toBe(true);
});

test("the schema, its blocks and its marks are deeply frozen", () => {
  const s = createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { t: ["a"] }, contains: [] }), defineMark("bold", { expands: true })] });
  expect(Object.isFrozen(s)).toBe(true);
  expect(Object.isFrozen(s.block("paragraph"))).toBe(true);
  expect(Object.isFrozen(s.block("paragraph")!.attrs)).toBe(true);
  expect(Object.isFrozen(s.block("paragraph")!.contains)).toBe(true);
  expect(Object.isFrozen(s.mark("bold"))).toBe(true);
  expect(Object.isFrozen(s.data.root)).toBe(true);
  expect(Object.isFrozen(s.data.blocks["paragraph"]!.attrs["t"])).toBe(true);
});

test("RESERVED_MARKS lists the structural names", () => {
  expect([...RESERVED_MARKS].sort()).toEqual(["blockType", "class", "parent"]);
});

test("throws on two different definitions with one name", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), defineBlock("paragraph")] }))
    .toThrow('schema: two definitions named "paragraph"');
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), defineMark("bold", { expands: true }), defineMark("bold", { expands: false })] }))
    .toThrow('schema: two definitions named "bold"');
});

test("throws on a reserved mark, attribute or block name", () => {
  const p = defineBlock("paragraph");
  expect(() => createSchema({ ...base, use: [p, defineMark("parent", { expands: false })] })).toThrow('schema: "parent" is a reserved name');
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { class: "string" } })] })).toThrow('schema: "class" is a reserved name');
  expect(() => createSchema({ ...base, use: [p, defineBlock("blockType")] })).toThrow('schema: "blockType" is a reserved name');
});

test("throws on a block or group named root", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), defineBlock("root")] })).toThrow('schema: "root" is a reserved name');
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { group: "root" })] })).toThrow('schema: "root" is a reserved name');
});

test("throws when contains names something no block or group provides", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { contains: ["ghost"] })] }))
    .toThrow('schema: "paragraph" contains "ghost", which no block or group provides');
});

test("throws when root names something no block or group provides", () => {
  expect(() => createSchema({ ...base, root: ["ghost"], use: [defineBlock("paragraph")] }))
    .toThrow('schema: root allows "ghost", which no block or group provides');
});

test("throws when textBlock is not a block that holds text", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("other")] })).toThrow('schema: textBlock "paragraph" is not a block that holds text');
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { text: false })] })).toThrow('schema: textBlock "paragraph" is not a block that holds text');
});

test("throws when root cannot hold the text block", () => {
  expect(() => createSchema({ ...base, root: ["box"], use: [defineBlock("paragraph"), defineBlock("box", { contains: ["paragraph"] })] }))
    .toThrow('schema: root does not allow textBlock "paragraph"');
});

test("a root that allows the text block through a group builds", () => {
  const s = createSchema({ ...base, root: ["prose"], use: [defineBlock("paragraph", { group: "prose" }), defineBlock("heading", { group: "prose" })] });
  expect(s.canContain(ROOT, "paragraph")).toBe(true);
});

test("throws when an attribute is also a mark", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { bold: "string" } }), defineMark("bold", { expands: true })] }))
    .toThrow('schema: attribute "bold" of "paragraph" is also a mark');
});

test("throws when two blocks declare an attribute with different types", () => {
  expect(() => createSchema({ ...base, use: [
    defineBlock("paragraph", { attrs: { tone: "string" } }),
    defineBlock("heading", { attrs: { tone: ["a", "b"] } }),
  ] })).toThrow('schema: attribute "tone" is declared with different types by "paragraph" and "heading"');
  expect(() => createSchema({ ...base, use: [
    defineBlock("paragraph", { attrs: { tone: ["a", "b"] } }),
    defineBlock("heading", { attrs: { tone: ["a", "b"] } }),
  ] })).not.toThrow();
});

test("throws when a default container cannot contain its block", () => {
  expect(() => createSchema({ ...base, use: [
    defineBlock("paragraph", { defaultContainer: "box" }),
    defineBlock("box", { text: false }),
  ] })).toThrow('schema: "paragraph" has default container "box", which cannot contain it');
});

const PROTO_KEYS = ["constructor", "toString", "__proto__", "hasOwnProperty"];

test("prototype keys answer nothing on every lookup", () => {
  const s = createSchema({ ...base, use: defineBlock("paragraph") });
  for (const k of PROTO_KEYS) {
    expect(s.block(k)).toBeUndefined();
    expect(s.defaultContainerOf(k)).toBeUndefined();
    expect(s.isAttr(k)).toBe(false);
    expect(s.markBias(k)).toEqual({ startBias: "after", endBias: "before" });
  }
});

test("prototype keys in contains and root are unknown names", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { contains: ["constructor"] })] }))
    .toThrow('schema: "paragraph" contains "constructor", which no block or group provides');
  expect(() => createSchema({ ...base, root: ["toString"], use: [defineBlock("paragraph")] }))
    .toThrow('schema: root allows "toString", which no block or group provides');
});

test("the schema owns its data: the caller's objects are neither frozen nor aliased", () => {
  const attrs = { tone: ["a", "b"] as string[] };
  const contains = ["paragraph"];
  const s = createSchema({ ...base, use: [defineBlock("paragraph", { attrs, contains })] });
  expect(Object.isFrozen(attrs)).toBe(false);
  expect(Object.isFrozen(attrs.tone)).toBe(false);
  expect(Object.isFrozen(contains)).toBe(false);
  attrs.tone.push("c");
  contains.push("ghost");
  expect(s.data.blocks["paragraph"]!.attrs["tone"]).toEqual(["a", "b"]);
  expect(s.data.blocks["paragraph"]!.contains).toEqual(["paragraph"]);
});

test("a caller-frozen outer object with a mutable inner array still yields frozen data", () => {
  const attrs = Object.freeze({ tone: ["a", "b"] as string[] });
  const props = Object.freeze({ kind: ["x"] as string[] });
  const s = createSchema({ ...base, use: [defineBlock("paragraph", { attrs }), defineInlineObject("obj", { props })] });
  expect(Object.isFrozen(s.data.blocks["paragraph"]!.attrs["tone"])).toBe(true);
  expect(Object.isFrozen(s.data.inlineObjects["obj"]!.props["kind"])).toBe(true);
  expect(Object.isFrozen(s.block("paragraph")!.attrs["tone"])).toBe(true);
});

test("a definition holds copies: changing the caller's arrays afterwards changes nothing", () => {
  const contains = ["paragraph"];
  const tone = ["a", "b"];
  const attrs: Record<string, string[]> = { tone };
  const b = defineBlock("box", { contains, attrs });
  contains.push("ghost");
  tone.push("c");
  attrs["extra"] = ["x"];
  expect(b.contains).toEqual(["paragraph"]);
  expect(b.attrs).toEqual({ tone: ["a", "b"] });
  expect(Object.isFrozen(contains) || Object.isFrozen(tone) || Object.isFrozen(attrs)).toBe(false);

  const props: Record<string, string[]> = { kind: ["x"] };
  const o = defineInlineObject("obj", { props });
  props["kind"]!.push("y");
  expect(o.props).toEqual({ kind: ["x"] });
});

test("a definition is frozen, its contains, attrs and props included", () => {
  const b = defineBlock("box", { contains: ["paragraph"], attrs: { tone: ["a", "b"] } });
  const m = defineMark("bold", { expands: true });
  const o = defineInlineObject("obj", { props: { kind: ["x"] } });
  expect(Object.isFrozen(b) && Object.isFrozen(b.contains) && Object.isFrozen(b.attrs) && Object.isFrozen(b.attrs["tone"])).toBe(true);
  expect(Object.isFrozen(m)).toBe(true);
  expect(Object.isFrozen(o) && Object.isFrozen(o.props) && Object.isFrozen(o.props["kind"])).toBe(true);
  expect(() => { (b.contains as string[]).push("ghost"); }).toThrow(TypeError);
  expect(b.contains).toEqual(["paragraph"]);
});

test("one frozen definition supplied twice is still not a clash", () => {
  const p = defineBlock("paragraph", { attrs: { tone: "string" } });
  const s = createSchema({ ...base, use: [p, [p, [p]]] });
  expect(s.attrNamesOf("paragraph")).toEqual(["tone"]);
});

test("root is not a valid default container", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { defaultContainer: "root" })] }))
    .toThrow('schema: "paragraph" has default container "root", which cannot contain it');
});

test("only root is reserved as a group name", () => {
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { group: "class" }), defineBlock("h", { group: "parent" })] })).not.toThrow();
});

test("a non-definition in use is refused", () => {
  const msg = 'schema: "use" holds something that is not a definition';
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), undefined as never] })).toThrow(msg);
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), null as never] })).toThrow(msg);
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), { name: "x" } as never] })).toThrow(msg);
  expect(() => createSchema({ ...base, use: [defineBlock("paragraph"), { kind: "nope", name: "x" } as never] })).toThrow(msg);
});

describe("island definitions", () => {
  const p = defineBlock("paragraph");
  const figure = defineIsland("figure", { attrs: { width: "number" }, props: { src: "string" } });

  test("defineIsland returns frozen data built from copies, its props included", () => {
    const attrs: Record<string, "number"> = { width: "number" };
    const props: Record<string, "string" | string[]> = { src: "string", fit: ["cover"] };
    const d = defineIsland("figure", { attrs, props });
    attrs["height"] = "number";
    props["alt"] = "string";
    (props["fit"] as string[]).push("contain");
    expect(d).toEqual({ kind: "island", name: "figure", attrs: { width: "number" }, props: { src: "string", fit: ["cover"] } });
    expect(Object.isFrozen(d)).toBe(true);
    expect(Object.isFrozen(d.attrs)).toBe(true);
    expect(Object.isFrozen(d.props) && Object.isFrozen(d.props["fit"])).toBe(true);
    expect([defineIsland("card").attrs, defineIsland("card").props]).toEqual([{}, {}]);
  });

  test("data.islands describes an island's attributes and props", () => {
    const s = createSchema({ ...base, use: [p, figure] });
    expect(s.data.islands).toEqual({ figure: { attrs: { width: "number" }, props: { src: "string" } } });
    expect(Object.isFrozen(s.data.islands["figure"]!.props)).toBe(true);
    expect(Object.isFrozen(s.data.islands)).toBe(true);
    expect(createSchema({ ...base, use: p }).data.islands).toEqual({});
  });

  test("an island attribute gets the fixed edge rule; without the definition the name expands", () => {
    const s = createSchema({ ...base, use: [p, figure] });
    expect(s.isAttr("width")).toBe(true);
    expect(s.markBias("width")).toEqual({ startBias: "before", endBias: "after" });
    expect(createSchema({ ...base, use: p }).markBias("width")).toEqual({ startBias: "after", endBias: "before" });
  });

  test("an island definition is refused when it clashes", () => {
    expect(() => createSchema({ ...base, use: [p, figure, defineIsland("figure")] })).toThrow('two definitions named "figure"');
    expect(() => createSchema({ ...base, use: [p, figure, defineMark("width", { expands: false })] }))
      .toThrow('attribute "width" of "figure" is also a mark');
    expect(() => createSchema({ ...base, use: [p, defineIsland("figure", { attrs: { blockType: "string" } })] }))
      .toThrow('"blockType" is a reserved name');
    expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { width: "string" } }), figure] }))
      .toThrow('attribute "width" is declared with different types by');
  });

  test("a prop named like an attribute is not a clash: the stored prop is the attribute's first value", () => {
    expect(() => createSchema({ ...base, use: [p, defineIsland("figure", { attrs: { width: "number" }, props: { width: "number" } })] })).not.toThrow();
  });

  test("a block and an island may declare one attribute name with the same type", () => {
    expect(() => createSchema({ ...base, use: [defineBlock("paragraph", { attrs: { width: "number" } }), figure] })).not.toThrow();
  });

  test("an island may share a block's name, as an inline object may", () => {
    expect(() => createSchema({ ...base, use: [p, defineInlineObject("paragraph")] })).not.toThrow();
    expect(() => createSchema({ ...base, use: [p, defineIsland("paragraph")] })).not.toThrow();
  });

  test("data.islands has no prototype, so an island named __proto__ is a key", () => {
    const s = createSchema({ ...base, use: [p, defineIsland("__proto__", { attrs: { a: "number" } })] });
    expect(Object.hasOwn(s.data.islands, "__proto__")).toBe(true);
  });
});
