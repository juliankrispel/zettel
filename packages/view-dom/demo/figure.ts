import {
  doc, marker, text, island, pid, materialize, docAtPath,
  type Doc, type SlotId,
} from "@zettel/model";
import { mount, defaultPaste, keymap } from "../src/index.js";
import { probe } from "../src/testing.js";
import { schemaOf } from "../../editor/src/index.js";
import { bindings, kit, todoSiblings } from "../../kit/src/index.js";
import { figureIsland, figure } from "@zettel/island-figure";

// Editable-figure demo page (Task 5). A SEPARATE page from table.html/playground.html
// so it cannot perturb their pre-existing e2e suites (the show-deleted lesson). It
// mounts a FIXED figure fixture: a read-only media slot ("media" -- a placeholder
// paragraph, never bound as an editing host) + an editable caption slot ("caption"),
// plus a top-level "outer" text block so the undo seam can cross the caption host ->
// the outer text (the cross-boundary undo weld, review #b). See ../e2e/figure.e2e.ts.

// --- the figure's own id ---
const ISLAND = pid("fig", 0);
const LEGACY_ISLAND = pid("legacy-fig", 0);
const CAPTION: SlotId = "caption";
const MEDIA: SlotId = "media";

const seedDoc = (): Doc => {
  // The media slot: a read-only placeholder paragraph. Never bound as an editing
  // host (figure.ts's renderFigure gives it no data-z-slot), so it stays inert no
  // matter what's typed at it.
  const mediaDoc = doc(marker(pid("med", 0), "paragraph"), text(pid("medt", 0), "🖼 media"));
  // The caption slot: a short editable text -- the figure's one live host.
  const captionDoc = doc(marker(pid("cap", 0), "paragraph"), text(pid("capt", 0), "A caption"));
  const f = figureIsland(ISLAND, mediaDoc, captionDoc);
  // Compatibility fixture: records written before captions were persisted can
  // carry the figure without a caption slot. Its first click must materialise
  // that slot without returning focus to the outer document caret.
  const legacy = island(LEGACY_ISLAND, "figure", {}, { [MEDIA]: mediaDoc });
  // Block 0: the outer text paragraph. Block 1: a paragraph carrying the figure
  // island (an island renders inline within its block, so it needs its OWN marker
  // to stay out of the outer text block) -- same shape as table.ts's seedDoc.
  return doc(
    marker(pid("out", 0), "paragraph"), text(pid("out", 1), "Outer text"),
    marker(pid("figm", 0), "paragraph"), f,
    marker(pid("legacy-figm", 0), "paragraph"), legacy,
  );
};

// The figure registers nothing: list it for mount, under a schema that declares it.
const host = document.getElementById("figure-editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";
const views = [...kit.views, figure];
const schema = schemaOf({ ...kit, views });
const handle = mount(host as HTMLElement, seedDoc(), { views, schema, keys: [keymap(bindings)], paste: [defaultPaste({ siblingAttrs: todoSiblings })] });

// A deterministic dump of the doc's editable content: the top-level materialize
// plus the caption and media slots' own materialize, each on its own line -- so
// an e2e assertion can grep the dump for the caption's live text without reaching
// into @zettel/model itself (mirrors table.ts's dumpDoc).
const dumpDoc = (d: Doc): string => {
  const captionDoc = docAtPath(d, [{ islandId: ISLAND, slotId: CAPTION }]);
  const legacyCaptionDoc = docAtPath(d, [{ islandId: LEGACY_ISLAND, slotId: CAPTION }]);
  const mediaDoc = docAtPath(d, [{ islandId: ISLAND, slotId: MEDIA }]);
  return [
    `top=${materialize(d)}`,
    `caption=${materialize(captionDoc)}`,
    `legacyCaption=${materialize(legacyCaptionDoc)}`,
    `media=${materialize(mediaDoc)}`,
  ].join("\n");
};

// Instrumentation for the e2e (mirrors table.ts's window.__editor hooks).
(window as unknown as {
  __editor: {
    escapes(): number;
    bailed(): number;
    getDoc(): string;
    undo(): void;
  };
}).__editor = {
  escapes: () => probe(handle).escapes(),
  bailed: () => probe(handle).bailed(),
  getDoc: () => dumpDoc(handle.getDoc()),
  undo: () => handle.undo(),
};
