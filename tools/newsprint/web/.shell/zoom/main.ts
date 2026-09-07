// The zoom shell's entry. A level shows its children and nothing else; this slice renders
// Level 0 -- the page -- and routes the rest so the levels above it are reachable and testable
// before they exist.
//
// What this file deliberately does NOT import: margin, minimap, changes, toolbar, shelf, cards.
// `bootShell` itself reaches shelf.ts and links.ts for route helpers, which is bundle weight
// rather than a surface -- nothing mounts. `minimap.ts` is untouched precisely because it pulls
// the whole margin in through `openMarginThreads`.

import { registerCommentIsland } from "@zettel/island-comment";
import { createEditorMount } from "../../editor-mount.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import { bootShell } from "../boot.ts";
import { withZoomPage } from "./mount.ts";
import { createLevelRouter, type Level } from "./levels.ts";

// READ BEFORE ANY THREAD IS READ. `readThreads` decodes comment-thread islands through a type
// registry that is empty until this runs, and an unregistered read does not fail -- every thread
// comes back with `replies: []`, so the state dot and the foot would quietly count nothing.
registerCommentIsland();

const style = document.createElement("link");
style.rel = "stylesheet";
style.href = "../zoom.css";
document.head.append(style);

const topbarHost = document.getElementById("zoom-topbar")!;
const footHost = document.getElementById("zoom-foot")!;
const editorHost = document.getElementById("editor")!;
const pageHost = document.getElementById("zoom-page")!;

const seat = new URL(location.href).searchParams.get("as")?.trim() ?? "";

/**
 * ARRIVES IN Z2. Levels 1-3 render their crumb and this sentence, so the router is exercisable
 * end to end -- push, back, and scroll restore are testable against a real page today rather than
 * waiting on the levels that will fill it.
 */
const PENDING = "Arrives in Z2.";

const paint = (level: Level): void => {
  // Only Level 0 shows the text. The editor is not destroyed on the way down -- it is the same
  // document either way, and remounting it would lose the caret and cost a full render.
  const atDocument = level.kind === "document";
  editorHost.hidden = !atDocument;
  footHost.hidden = !atDocument;

  const existing = document.getElementById("zoom-pending");
  if (atDocument) {
    existing?.remove();
    return;
  }
  const pending = existing ?? pageHost.appendChild(document.createElement("p"));
  pending.id = "zoom-pending";
  pending.textContent = PENDING;
};

const router = createLevelRouter({
  win: window,
  render: paint,
  scrollTop: () => window.scrollY,
  scrollTo: (top) => window.scrollTo(0, top),
});

/*
 * ESCAPE'S OTHER HALF. The float consumes the first Escape by calling preventDefault() on the
 * document (select.ts explains why it cannot use bindDismissible); this bails on exactly that
 * signal, so one keypress never closes a transient AND changes level.
 *
 * At Level 0 with nothing open, `router.up()` returns false and this does nothing at all -- it
 * must not call history.back(), which would walk the reader out of the record entirely.
 */
const onEscape = (event: KeyboardEvent): void => {
  if (event.key !== "Escape" || event.defaultPrevented) return;
  if (router.up()) event.preventDefault();
};
document.addEventListener("keydown", onEscape);

const page = withZoomPage(createEditorMount, {
  topbarHost,
  footHost,
  seat,
  go: (level) => router.go(level),
  title: () => document.title,
});

/*
 * THE RECORD IS AT THE PARENT PATH, AND bootShell MUST BE TOLD SO.
 *
 * This page is served from `/<record>/zoom/` so that its own relative `src`/`href` resolve to the
 * shared stylesheets and its own bundle -- but `bootShell` derives the record NAME from the
 * pathname it is given, and would read `<record>/zoom` and then fetch `/<record>/zoom/doc`, which
 * is a 404 and a page that never boots. Handing it the parent URL is what `ShellBootOptions.url`
 * is for: the document is fetched from `/<record>/`, while the page itself stays where its assets
 * are. The seat query rides along untouched.
 */
const recordUrl = new URL(location.href);
recordUrl.pathname = recordUrl.pathname.replace(/zoom\/?$/, "");

void bootShell(page.mount, {
  url: recordUrl,
  onPresence: page.setPresence,
  onRecordClosed: page.closed,
  onRecordMounted: ({ name }) => page.opened(name),
  openThread: (handle) => router.go({ kind: "conversation", handle }),
});

window.addEventListener("pagehide", () => {
  document.removeEventListener("keydown", onEscape);
  router.destroy();
  page.destroy();
});
