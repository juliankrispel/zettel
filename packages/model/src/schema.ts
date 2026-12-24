// A schema describes block nesting and mark edge behaviour as data, so a host
// can supply its own vocabulary instead of a hard-coded table.
import type { Bias } from "./anchor.js";
import type { MarkTypeConfig } from "./marks.js";

/** The type a definition declares for one attribute: a string, a finite number, a boolean, or one
 *  of a list of values (an enum). */
export type AttrType = "string" | "number" | "boolean" | readonly (string | number | boolean)[];
/** What a definition declares, name by name, and the values that fit it: an enum declares its members. */
export type AttrTypes = Readonly<Record<string, AttrType>>;
/** The values that fit `T`: `"number"` is `number`, an enum its members. */
export type AttrValue<T extends AttrType> =
  T extends "string" ? string : T extends "number" ? number : T extends "boolean" ? boolean : T extends readonly (infer M)[] ? M : never;
/** Attributes as a definition declaring `A` types them, each optional: what a view's `draw` and
 *  `attrsOf` hand a host. */
export type AttrValues<A extends AttrTypes> = { readonly [K in keyof A]?: AttrValue<A[K]> };

// Each definition remembers what it declares: `defineBlock("p")` is a `BlockDef<{}>`, and
// `defineMark("bold", { expands: true })` a `MarkDef<undefined>`. The default type arguments hold
// any definition of the kind.
/** A block type, as `defineBlock` makes it. `BlockDef` alone holds any block type. */
export interface BlockDef<A extends AttrTypes = AttrTypes> {
  /** Tells it from the other definitions. */
  readonly kind: "block";
  /** The block type's name, as documents store it. */
  readonly name: string;
  /** A group it belongs to: another block's `contains` can name the group to allow all its members. */
  readonly group?: string;
  /** Whether it holds text of its own; a container (a list, say) does not. */
  readonly text: boolean;
  /** Set when its text holds line breaks: Enter adds one there rather than splitting the block. */
  readonly multiline?: true;
  /** The blocks and groups it may hold. In a schema's `block()`, groups are already resolved to
   *  their blocks. */
  readonly contains: readonly string[];
  /** The attributes it declares, and their types. */
  readonly attrs: A;
  /** The block it belongs inside: one standing at the top level, where it may not, is read inside
   *  a container of this type. */
  readonly defaultContainer?: string;
  /** Set when a delete that takes its marker makes the block again around the blocks it holds that
   *  stay. Unset, they are let go, as a list's items are. A delete of only the marker of such a
   *  block whose own line is empty makes it again as it was: what Backspace does there is for the
   *  keys to say. */
  readonly stays?: true;
}
/** A mark, as `defineMark` makes it. `MarkDef` alone holds any mark. */
export interface MarkDef<V extends "string" | "number" | "boolean" | undefined = "string" | "number" | "boolean" | undefined> {
  /** Tells it from the other definitions. */
  readonly kind: "mark";
  /** The mark's name, as documents store it. */
  readonly name: string;
  /** Whether text typed at either edge of marked text gets it too (bold does; a link does not). */
  readonly expands: boolean;
  /** The type of its value; a mark without one is on or off. */
  readonly value?: V;
}
/** An inline object type, as `defineInlineObject` makes it. `InlineObjectDef` alone holds any. */
export interface InlineObjectDef<P extends AttrTypes = AttrTypes> {
  /** Tells it from the other definitions. */
  readonly kind: "inline-object";
  /** The type's name, as documents store it. */
  readonly name: string;
  /** The props it declares, and their types. */
  readonly props: P;
}
/** An island type, as `defineIsland` makes it. `IslandDef` alone holds any. */
export interface IslandDef<A extends AttrTypes = AttrTypes, P extends AttrTypes = AttrTypes> {
  /** Tells it from the other definitions. */
  readonly kind: "island";
  /** The type's name, as documents store it. */
  readonly name: string;
  /** The attributes it declares, and their types. */
  readonly attrs: A;
  /** The props it declares, and their types: what its view is handed of an island's props. */
  readonly props: P;
}
/** Any one definition: a block, mark, inline object or island type. */
export type Definition = BlockDef | MarkDef | InlineObjectDef | IslandDef;
/** Definitions, in lists nested as deep as a host likes: what `createSchema`'s `use` and a
 *  vocabulary's `definitions` take. */
export type Definitions = Definition | readonly Definitions[];

const deepFreeze = <T>(v: T): T => {
  if (v !== null && typeof v === "object" && !Object.isFrozen(v)) {
    Object.freeze(v);
    for (const k of Object.keys(v)) deepFreeze((v as Record<string, unknown>)[k]);
  }
  return v;
};

const copyType = (t: AttrType): AttrType => (typeof t === "string" ? t : [...t]);
// Left out, a record is empty.
const copyTypes = <A extends AttrTypes>(r: A | undefined): A =>
  Object.fromEntries(Object.entries<AttrType>(r ?? {}).map(([k, t]) => [k, copyType(t)])) as A;

// Each `define*` returns plain frozen data built from copies of the caller's arrays and records,
// so neither a later change to what the caller passed nor a write to the result can change a
// definition.
/** A block type named `name`, declaring what `spec` says; frozen, and copied from `spec`. */
export const defineBlock = <const A extends AttrTypes = {}>(name: string, spec: {
  readonly group?: string; readonly text?: boolean; readonly multiline?: boolean; readonly contains?: readonly string[];
  readonly attrs?: A; readonly defaultContainer?: string; readonly stays?: boolean;
} = {}): BlockDef<A> => deepFreeze({
  kind: "block",
  name,
  ...(spec.group !== undefined ? { group: spec.group } : {}),
  text: spec.text ?? true,
  ...(spec.multiline === true ? { multiline: true as const } : {}),
  contains: [...(spec.contains ?? [])],
  attrs: copyTypes(spec.attrs),
  ...(spec.defaultContainer !== undefined ? { defaultContainer: spec.defaultContainer } : {}),
  ...(spec.stays === true ? { stays: true as const } : {}),
});
/** A mark named `name`, declaring what `spec` says; frozen, and copied from `spec`. */
export const defineMark = <const V extends MarkDef["value"] = undefined>(name: string, spec: { readonly expands: boolean; readonly value?: V }): MarkDef<V> => deepFreeze({
  kind: "mark",
  name,
  expands: spec.expands,
  ...(spec.value !== undefined ? { value: spec.value } : {}),
});
/** An inline object type named `name`, declaring what `spec` says; frozen, and copied from `spec`. */
export const defineInlineObject = <const P extends AttrTypes = {}>(name: string, spec: { readonly props?: P } = {}): InlineObjectDef<P> => deepFreeze({
  kind: "inline-object",
  name,
  props: copyTypes(spec.props),
});
/** An island type named `name`, declaring what `spec` says; frozen, and copied from `spec`. A prop
 *  may share an attribute's name: the stored prop is then the attribute's value until a change
 *  sets it, and the view is handed both. */
export const defineIsland = <const A extends AttrTypes = {}, const P extends AttrTypes = {}>(name: string, spec: { readonly attrs?: A; readonly props?: P } = {}): IslandDef<A, P> => deepFreeze({
  kind: "island",
  name,
  attrs: copyTypes(spec.attrs),
  props: copyTypes(spec.props),
});

// Names the model itself writes; a host vocabulary may not reuse them.
export const RESERVED_MARKS: ReadonlySet<string> = new Set(["blockType", "parent", "class"]);
/** The name of the top level, where a block with no parent sits: `canContain(ROOT, type)` says
 *  whether a block may stand there. No block, mark or group may be named it. */
export const ROOT = "root";

type BlockSpec = Omit<BlockDef, "kind" | "name">;
export interface SchemaData {
  readonly name: string; readonly version: number; readonly textBlock: string;
  readonly root: readonly string[];
  readonly blocks: Readonly<Record<string, BlockSpec>>;
  readonly marks: Readonly<Record<string, { expands: boolean; value?: string }>>;
  readonly inlineObjects: Readonly<Record<string, { props: Readonly<Record<string, AttrType>> }>>;
  readonly islands: Readonly<Record<string, { attrs: Readonly<Record<string, AttrType>>; props: Readonly<Record<string, AttrType>> }>>;
}
/** The rules a document is read and edited by: its block, mark, inline object and island types,
 *  and which blocks may hold which. A host gets one from `schemaOf` or `editor.schema` and passes
 *  it to `project` and `toMarkdown`. */
export interface Schema {
  /** The name it was made with. */
  readonly name: string;
  /** The version it was made with. */
  readonly version: number;
  /** The block an empty document starts with and a plain split makes. */
  readonly textBlock: string;
  /** Everything it declares, as plain data. */
  readonly data: SchemaData;
  /** Whether it declares a block type named `type`. */
  knowsBlock(type: string): boolean;
  /** The block type named `type`, its `contains` resolved to block names; undefined when it
   *  declares none. */
  block(type: string): BlockDef | undefined;
  /** The mark named `name`; undefined when it declares none. */
  mark(name: string): MarkDef | undefined;
  /** Whether a block of `childType` may sit inside one of `parentType` (`ROOT` for the top level). */
  canContain(parentType: string, childType: string): boolean;
  /** The container a block of `childType` belongs inside; undefined when it names none. */
  defaultContainerOf(childType: string): string | undefined;
  /** The attribute names `blockType` declares, in declared order; none for an unknown type. */
  attrNamesOf(blockType: string): readonly string[];
  /** Whether some block or island type declares an attribute named `name`. */
  isAttr(name: string): boolean;
  /** Which way a mark of `name`'s ends lean, so whether text typed at an edge gets it. */
  markBias(name: string): MarkTypeConfig;
}

const FIXED: MarkTypeConfig = { startBias: "before" satisfies Bias, endBias: "after" satisfies Bias };
const EXPANDING: MarkTypeConfig = { startBias: "after" satisfies Bias, endBias: "before" satisfies Bias };

const fail = (message: string): never => { throw new Error(`schema: ${message}`); };

const flatten = (defs: Definitions, out: Definition[] = []): Definition[] => {
  if (Array.isArray(defs)) for (const d of defs as readonly Definitions[]) flatten(d, out);
  else out.push(defs as Definition);
  return out;
};

const isDefinition = (d: unknown): d is Definition => {
  if (d === null || typeof d !== "object") return false;
  const { kind, name } = d as { kind?: unknown; name?: unknown };
  return typeof name === "string" && (kind === "block" || kind === "mark" || kind === "inline-object" || kind === "island");
};

const copyDefinition = (d: Definition): Definition =>
  d.kind === "block" ? { ...d, contains: [...d.contains], attrs: copyTypes(d.attrs) }
  : d.kind === "mark" ? { ...d }
  : d.kind === "island" ? { ...d, attrs: copyTypes(d.attrs), props: copyTypes(d.props) }
  : { ...d, props: copyTypes(d.props) };

const sameType = (a: AttrType, b: AttrType): boolean =>
  typeof a === "string" || typeof b === "string"
    ? a === b
    : a.length === b.length && a.every((v, i) => v === b[i]);

// Records keyed by author-supplied names must not inherit from Object.prototype.
const record = <V>(): Record<string, V> => Object.create(null) as Record<string, V>;

/** A schema named `name` at `version`, declaring the definitions in `use`, with `textBlock` as its
 *  text block. Throws for something in `use` that is not a definition, two definitions of one
 *  kind with one name (a block and a mark may share one), a reserved name, a `contains` or `root`
 *  naming no block or group, a text block that holds no text or may not stand at the top level,
 *  a default container that cannot hold its block, and an attribute that is also a mark or is
 *  declared with two types. A host with a vocabulary calls `schemaOf` instead. */
export const createSchema = (spec: {
  name: string; version: number; textBlock: string;
  /**
   * The blocks and groups allowed at the top level. Left out, it is every block that declares
   * no `defaultContainer`: a block that names a default container belongs inside one, so a stray
   * block of that type at the top level is wrapped in that container when read. Either way the
   * top level must allow `textBlock`.
   */
  root?: readonly string[];
  use: Definitions;
}): Schema => {
  const blocks = new Map<string, BlockDef>();
  const marks = new Map<string, MarkDef>();
  const objects = new Map<string, InlineObjectDef>();
  const islands = new Map<string, IslandDef>();
  const seen = new Set<Definition>();

  const reserve = (name: string): void => {
    if (RESERVED_MARKS.has(name) || name === ROOT) fail(`"${name}" is a reserved name`);
  };
  for (const d of flatten(spec.use)) {
    if (!isDefinition(d)) fail('"use" holds something that is not a definition');
    if (seen.has(d)) continue;
    seen.add(d);
    const table: Map<string, Definition> =
      d.kind === "block" ? blocks : d.kind === "mark" ? marks : d.kind === "island" ? islands : objects;
    if (table.has(d.name)) fail(`two definitions named "${d.name}"`);
    if (d.kind === "block" || d.kind === "mark") reserve(d.name);
    if (d.kind === "block" && d.group === ROOT) fail(`"${ROOT}" is a reserved name`);
    if (d.kind === "block" || d.kind === "island") {
      for (const a of Object.keys(d.attrs)) if (RESERVED_MARKS.has(a)) fail(`"${a}" is a reserved name`);
    }
    // The schema keeps its own copy, so freezing it never touches the caller's objects.
    table.set(d.name, copyDefinition(d));
  }

  // A name resolves to the block of that name plus every block in the group of that name.
  const resolve = (names: readonly string[], onMissing: (x: string) => never): string[] => {
    const out: string[] = [];
    for (const x of names) {
      const hits: string[] = [];
      if (blocks.has(x)) hits.push(x);
      for (const b of blocks.values()) if (b.group === x) hits.push(b.name);
      if (hits.length === 0) onMissing(x);
      for (const h of hits) if (!out.includes(h)) out.push(h);
    }
    return out;
  };

  const resolved = new Map<string, BlockDef>();
  for (const b of blocks.values()) {
    const contains = resolve(b.contains, (x) => fail(`"${b.name}" contains "${x}", which no block or group provides`));
    resolved.set(b.name, { ...b, contains });
  }
  const root = spec.root === undefined
    ? [...blocks.values()].filter((b) => b.defaultContainer === undefined).map((b) => b.name)
    : resolve(spec.root, (x) => fail(`root allows "${x}", which no block or group provides`));

  if (!(blocks.get(spec.textBlock)?.text)) fail(`textBlock "${spec.textBlock}" is not a block that holds text`);

  const attrOwners = new Map<string, { owner: string; type: AttrType }>();
  for (const o of [...resolved.values(), ...islands.values()]) {
    for (const [attr, type] of Object.entries(o.attrs)) {
      if (marks.has(attr)) fail(`attribute "${attr}" of "${o.name}" is also a mark`);
      const prior = attrOwners.get(attr);
      if (prior === undefined) attrOwners.set(attr, { owner: o.name, type });
      else if (!sameType(prior.type, type)) fail(`attribute "${attr}" is declared with different types by "${prior.owner}" and "${o.name}"`);
    }
  }

  const children = new Map<string, ReadonlySet<string>>();
  for (const b of resolved.values()) children.set(b.name, new Set(b.contains));
  children.set(ROOT, new Set(root));
  const canContain = (parent: string, child: string): boolean => children.get(parent)?.has(child) ?? false;

  for (const b of resolved.values()) {
    if (b.defaultContainer !== undefined && (b.defaultContainer === ROOT || !canContain(b.defaultContainer, b.name))) {
      fail(`"${b.name}" has default container "${b.defaultContainer}", which cannot contain it`);
    }
  }
  // The editor places a block of this type at root on its own: an empty doc's first block, a
  // repaired doc's block, the block leading text before any marker, and a plain split. Checked
  // after the default containers, so a default container that cannot hold its block is
  // reported as that, not as the root it leaves out.
  if (!root.includes(spec.textBlock)) fail(`root does not allow textBlock "${spec.textBlock}"`);

  const dataBlocks = record<BlockSpec>();
  for (const b of resolved.values()) {
    dataBlocks[b.name] = {
      ...(b.group !== undefined ? { group: b.group } : {}),
      text: b.text, ...(b.multiline === true ? { multiline: true as const } : {}), contains: b.contains, attrs: b.attrs,
      ...(b.defaultContainer !== undefined ? { defaultContainer: b.defaultContainer } : {}),
      ...(b.stays === true ? { stays: true as const } : {}),
    };
  }
  const dataMarks = record<{ expands: boolean; value?: string }>();
  for (const m of marks.values()) dataMarks[m.name] = { expands: m.expands, ...(m.value !== undefined ? { value: m.value } : {}) };
  const dataObjects = record<{ props: Readonly<Record<string, AttrType>> }>();
  for (const o of objects.values()) dataObjects[o.name] = { props: o.props };
  const dataIslands = record<{ attrs: Readonly<Record<string, AttrType>>; props: Readonly<Record<string, AttrType>> }>();
  for (const i of islands.values()) dataIslands[i.name] = { attrs: i.attrs, props: i.props };

  const data: SchemaData = {
    name: spec.name, version: spec.version, textBlock: spec.textBlock,
    root, blocks: dataBlocks, marks: dataMarks, inlineObjects: dataObjects, islands: dataIslands,
  };

  const schema: Schema = {
    name: spec.name, version: spec.version, textBlock: spec.textBlock, data,
    knowsBlock: (type) => resolved.has(type),
    block: (type) => resolved.get(type),
    mark: (name) => marks.get(name),
    canContain,
    defaultContainerOf: (child) => resolved.get(child)?.defaultContainer,
    attrNamesOf: (type) => Object.keys(resolved.get(type)?.attrs ?? {}),
    isAttr: (name) => attrOwners.has(name),
    markBias: (name) => {
      if (name === "blockType" || name === "parent" || attrOwners.has(name)) return FIXED;
      const m = marks.get(name);
      return m !== undefined && !m.expands ? FIXED : EXPANDING;
    },
  };
  for (const b of resolved.values()) deepFreeze(b);
  for (const m of marks.values()) deepFreeze(m);
  for (const o of objects.values()) deepFreeze(o);
  for (const i of islands.values()) deepFreeze(i);
  deepFreeze(FIXED); deepFreeze(EXPANDING);
  return deepFreeze(schema);
};
