import { addMark, apply, createSchema, defaultDefinitions, defineBlock, defineMark, doc, marker, materialize, pid, text, tx, type Skip } from "@zettel/model";
import { builtinViews, createEditor, view } from "../../editor/src/index.js";

// A host's own block and mark, declared, drawn and read back from pasted HTML outside the
// packages: what an outside developer writes. See ../e2e/paste-views.e2e.ts.
const callout = defineBlock("callout", { attrs: { tone: ["info", "warn"] } });
const highlight = defineMark("highlight", { expands: true });

const calloutView = view(callout, ({ tone }) => {
  const el = document.createElement("aside");
  el.className = "callout";
  if (tone !== undefined) el.dataset["tone"] = tone;
  return el;
}, { fromHtml: (el) => el.matches("aside.callout") ? { tone: el.dataset["tone"] } : null });
const highlightView = view(highlight, () => document.createElement("mark"), { fromHtml: (el) => el.tagName === "MARK" });

const schema = createSchema({ name: "paste-views", version: 1, textBlock: "paragraph", use: [defaultDefinitions, callout, highlight] });
let start = doc(
  marker(pid("base", 0), "paragraph"),
  text(pid("base", 1), "before"),
  marker(pid("base", 10), "callout"),
  text(pid("base", 11), "note text"),
  marker(pid("base", 30), "paragraph"),
  text(pid("base", 31), "after"),
);
start = apply(start, tx({ origin: "seed", peer: "base" },
  addMark(start, 7, 8, "tone", pid("base", 50), "warn", undefined, schema),
  addMark(start, 13, 17, "highlight", pid("base", 51), undefined, undefined, schema),
));

// Every skip the surface reports: a refused gesture (what mount's `bailed()` counts on paste) or a
// view that threw. The editor's handle has no `bailed()`.
const skips: Skip[] = [];
const editor = createEditor({ peer: "user", doc: start, views: [calloutView, highlightView, ...builtinViews], onSkip: (skip) => skips.push(skip) }).mount(document.getElementById("editor")!);

(window as unknown as { __editor: typeof editor }).__editor = editor; // for the e2e
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(editor.doc);
(window as unknown as { __skips: Skip[] }).__skips = skips;
