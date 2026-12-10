import { addMark, apply, defineBlock, defineMark, doc, marker, materialize, pid, text, tx, type Skip } from "@zettel/model";
import { schemaOf, view } from "../../editor/src/index.js";
import { mount } from "../src/index.js";
import { probe, type MountProbe } from "../src/testing.js";
import { kit } from "../../kit/src/index.js";
import { table } from "@zettel/island-table";
import { figure } from "@zettel/island-figure";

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

const vocabulary = { ...kit, views: [calloutView, highlightView, ...kit.views, table, figure] };
const schema = schemaOf(vocabulary);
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
// view that threw. Mounted with view-dom's `mount`, as `createEditor(vocabulary)` mounts, so the
// e2e can read the probe's `escapes()`.
const skips: Skip[] = [];
const handle = mount(document.getElementById("editor")!, start, {
  peer: "user", schema, views: vocabulary.views, keys: kit.keys, paste: kit.paste, onSkip: (skip) => skips.push(skip),
});

(window as unknown as { __editor: typeof handle }).__editor = handle; // for the e2e
(window as unknown as { __probe: MountProbe }).__probe = probe(handle);
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(handle.getDoc());
(window as unknown as { __skips: Skip[] }).__skips = skips;
