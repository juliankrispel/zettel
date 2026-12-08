// Tests and fuzz only. The core takes its vocabulary as a required `schema`; these are the same
// functions under the same names, each calling the real one, with the schema optional and the
// kit's vocabulary (`schemaOf(kit)`) filled in when it is left out, so a test written against
// the kit's vocabulary need not name it at every call. Non-test source of a shipped package must
// not import this module: rule 2 of scripts/schema-is-explicit.test.ts fails if one does.
import * as M from "@zettel/model";
import * as P from "@zettel/projection";
import { segment as segmentWith } from "@zettel/projection/src/segment.js";
// Not exported by the package (its `exports` field names the index and `./island-view` only).
import { reconcile as reconcileWith } from "../../view-dom/src/reconcile.js";
import * as C from "@zettel/editor-core";
import * as V from "@zettel/view-dom";
import { schemaOf } from "@zettel/editor";
import { adjacentCompatibleLists as adjacentWith, bindings, kit, todoSiblings, type ListFamily } from "@zettel/kit";
// The kit's Markdown internals: its index exports `toMarkdown` with the schema already optional.
import * as D from "../../kit/src/markdown/index.js";
import type { Allocator, Doc, History, MarkOpId, Path, PositionId, Schema, SkipSink, Transaction } from "@zettel/model";

const s = schemaOf(kit);
/** The schema every bound call fills in: `schemaOf(kit)`, derived once here. */
export const kitSchema = s;
type Arg<F extends (...a: never) => unknown, I extends number> = Parameters<F>[I];
// An options bag with its `schema` optional; `bag` fills it.
type Bag<O> = Omit<NonNullable<O>, "schema"> & { readonly schema?: Schema | undefined };
const bag = <O extends { readonly schema?: Schema | undefined }>(o: O | undefined) => ({ ...o, schema: o?.schema ?? s });
type Decorations = readonly P.Decoration[];

export const undo = (h: History, doc: Doc, alloc: Allocator, clock: number, schema = s) => M.undo(h, doc, alloc, clock, schema);
export const redo = (h: History, doc: Doc, alloc: Allocator, clock: number, schema = s) => M.redo(h, doc, alloc, clock, schema);
export const addMark = (doc: Doc, from: number, to: number, type: string, id: MarkOpId, value?: Arg<typeof M.addMark, 5>, path?: Path, schema = s) =>
  M.addMark(doc, from, to, type, id, value, path, schema);
export const removeMark = (doc: Doc, from: number, to: number, type: string, id: MarkOpId, path?: Path, schema = s) =>
  M.removeMark(doc, from, to, type, id, path, schema);
export const invertWith = (t: Transaction, before: Doc, alloc: Allocator | undefined, mode: Arg<typeof M.invertWith, 3>, schema = s) =>
  M.invertWith(t, before, alloc, mode, schema);
export const invert = (t: Transaction, before: Doc, alloc?: Allocator, schema = s) => M.invert(t, before, alloc, schema);
export const diffMarks = (before: Doc, after: Doc, ops: Arg<typeof M.diffMarks, 2>, alloc: Allocator, mode?: Arg<typeof M.diffMarks, 4>, schema = s) =>
  M.diffMarks(before, after, ops, alloc, mode, schema);

export const project = (doc: Doc, decorations?: Decorations, opts?: Bag<Arg<typeof P.project, 2>>) => P.project(doc, decorations, bag(opts));
export const segment = (doc: Doc, decorations?: Decorations, opts?: Bag<Arg<typeof segmentWith, 2>>) => segmentWith(doc, decorations, bag(opts));
export const readBlockProjection = (doc: Doc, id: PositionId, opts?: Bag<Arg<typeof P.readBlockProjection, 2>>) =>
  P.readBlockProjection(doc, id, bag(opts));
export const corrections = (doc: Doc, schema = s) => P.corrections(doc, schema);
export const projector = (schema = s) => P.projector(schema);
export const adjacentCompatibleLists = (doc: Doc, blockId: PositionId, family: ListFamily, schema = s) =>
  adjacentWith(doc, blockId, family, schema);
export const diffReading = (doc: Doc, changes: P.ChangeSet, decorations?: Decorations, schema = s) => P.diffReading(doc, changes, decorations, schema);

export const createTxnLoop = (doc: Doc, opts?: Bag<Arg<typeof C.createTxnLoop, 1>>) => C.createTxnLoop(doc, bag(opts));
export const planEdit = (doc: Doc, alloc: Allocator, intent: V.Intent, group: string | undefined, spans: Arg<typeof V.planEdit, 4>, schema = s) =>
  V.planEdit(doc, alloc, intent, group, spans, schema);
// The views a surface drew when it was passed none: the kit's views its schema declares.
const viewsFor = <O extends { readonly schema: Schema; readonly views?: readonly V.View[] | undefined }>(o: O) =>
  ({ ...o, views: o.views ?? V.declaredViews(o.schema, kit.views) });
// `mount` with the vocabulary it filled in when passed none: the kit's bindings (no Markdown
// typing), its views and todo-aware paste.
export const mount = (root: Arg<typeof V.mount, 0>, doc: Doc, opts?: Bag<Arg<typeof V.mount, 2>>) =>
  V.mount(root, doc, { keys: [V.keymap(bindings)], paste: [V.defaultPaste({ siblingAttrs: todoSiblings })], ...viewsFor(bag(opts)) });
export const toHtml = (doc: Doc, opts?: Bag<Arg<typeof V.toHtml, 1>>) => V.toHtml(doc, viewsFor(bag(opts)));
// The renderers, with the views they drew when passed none: every view of the kit.
type Views = { readonly views?: readonly V.View[] | undefined };
const allViews = <O extends Views>(o: O | undefined) => ({ ...o, views: o?.views ?? kit.views });
export const render = (tree: Arg<typeof V.render, 0>, opts?: Arg<typeof V.render, 1>) => V.render(tree, allViews(opts));
export const renderInert = (tree: Arg<typeof V.renderInert, 0>, opts?: Arg<typeof V.renderInert, 1>) => V.renderInert(tree, allViews(opts));
export const reconcile = (root: Arg<typeof reconcileWith, 0>, tree: Arg<typeof reconcileWith, 1>, prev?: Arg<typeof reconcileWith, 2>, opts?: Arg<typeof reconcileWith, 3>) =>
  reconcileWith(root, tree, prev, allViews(opts));
// What `markAt` reads for each mark of the schema, keeping those the selection carries: a plain
// mark as true, a mark with a value as its value. Empty without a state.
export const carriedMarks = (state: V.EditorState | null | undefined): Record<string, unknown> => {
  const read: (state: V.EditorState, mark: M.MarkDef) => unknown = V.markAt;
  return Object.fromEntries(Object.keys(state?.schema.data.marks ?? {}).flatMap((name) => {
    const value = read(state!, state!.schema.mark(name)!);
    return value === false || value === undefined ? [] : [[name, value]];
  }));
};
export const fromDoc =(doc: Doc, onSkip?: SkipSink, schema = s, writers?: Arg<typeof D.fromDoc, 3>) => D.fromDoc(doc, onSkip, schema, writers);
export const toMarkdown = (doc: Doc, opts?: Bag<Arg<typeof D.toMarkdown, 1>>) => D.toMarkdown(doc, bag(opts));
