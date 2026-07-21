import { doc, marker, text, pid } from "@zettel/model";
import { mount } from "../src/index.js";

// Readable playground demo (M3.2b Task 2): consumes Task 1's programmatic
// mark API (toggleMark/link/activeMarks/subscribe) to drive a toolbar UI.
// The toolbar itself -- buttons, styling, active-state reflection -- lives
// entirely here, not in @zettel/view-dom: the framework stays headless, this
// demo is just one consumer of it. See ../e2e/toolbar.e2e.ts for the
// real-Chromium proof that clicking a button preserves focus/selection and
// that the active state tracks both doc changes and caret movement.
const start = doc(marker(pid("base", 0), "paragraph"), text(pid("base", 1), "Select me and use the toolbar."));

const host = document.getElementById("editor")!;
(host as HTMLElement).style.whiteSpace = "pre-wrap";

const handle = mount(host as HTMLElement, start);
(window as unknown as { __editor: typeof handle }).__editor = handle; // for the e2e

const bBold = document.getElementById("tb-bold")!;
const bItalic = document.getElementById("tb-italic")!;
const bLink = document.getElementById("tb-link")!;

// Focus/selection preservation: preventDefault on mousedown so clicking a
// toolbar button does NOT blur the contenteditable / collapse the selection
// before the command runs (a plain click would otherwise fire mousedown ->
// browser moves focus/caret toward the button -> click handler sees a
// collapsed or wrong selection).
for (const b of [bBold, bItalic, bLink]) b.addEventListener("mousedown", (e) => e.preventDefault());

bBold.addEventListener("click", () => handle.toggleMark("bold"));
bItalic.addEventListener("click", () => handle.toggleMark("italic"));
bLink.addEventListener("click", () => {
  const active = handle.activeMarks();
  const url = window.prompt("Link URL:", active.link ?? "");
  if (url !== null) handle.link(url); // "" removes; null (cancel) is a no-op
});

const refresh = (): void => {
  const m = handle.activeMarks();
  bBold.classList.toggle("active", m.bold === true);
  bBold.setAttribute("aria-pressed", String(m.bold === true));
  bItalic.classList.toggle("active", m.italic === true);
  bItalic.setAttribute("aria-pressed", String(m.italic === true));
  bLink.classList.toggle("active", typeof m.link === "string");
  bLink.setAttribute("aria-pressed", String(typeof m.link === "string"));
};

handle.subscribe(refresh); // doc changes
document.addEventListener("selectionchange", refresh); // caret/selection moves
refresh();
