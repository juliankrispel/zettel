import { OBJECT_REPLACEMENT, blockModelTextOf } from "@zettel/editor-core";
import type { OffsetMapEntry } from "./render.js";

// THE ONE READER for block text. Block text (`blockTextOf`) and the production caret reader
// (`domPointToOffset`, selection.ts) both derive from the SAME `inlines` mapping render.ts
// builds, so the two reads cannot disagree about what "offset in this block" means.
// `blockModelTextOf` lives in @zettel/editor-core and is re-exported here so DOM callers and
// headless callers share the exact same O(block) model-space reader.
export const blockTextOf = (entry: OffsetMapEntry): string => {
  let out = "";
  for (const inline of entry.inlines) {
    out += inline.node.nodeType === Node.TEXT_NODE
      ? (inline.node.textContent ?? "")
      : OBJECT_REPLACEMENT.repeat(inline.len);
  }
  return out;
};

export { blockModelTextOf };
