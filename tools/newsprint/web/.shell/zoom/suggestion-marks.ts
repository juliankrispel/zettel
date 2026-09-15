import { POPOVER_HOVER_DELAY_MS, POPOVER_LEAVE_GRACE_MS } from "../../floating-toolbar.tsx";
import { parsePositionId, type Doc } from "@zettel/model";
import { isRewrite, proposalInsertions, readProposalVersions, readThreads, type Thread } from "@zettel/marginalia";
import { selectorFor } from "../../thread-class.ts";
import type { ConversationLevel } from "./levels.ts";
import { createTimeLookup, shortTime } from "./conversation/times.ts";

// Hide only owned atoms: later human text can inherit an ins mark and must remain readable.
export const suggestionDecorations = (doc: Doc) => proposalInsertions(doc, readThreads(doc))
  .map(span => ({ ...span, className: "suggestion-pending-insert" }));

/** One margin control per block, outside the editor's reconciliation and clipboard. */
export const mountSuggestionMarks = (
  editor: HTMLElement, record: () => Doc, go: (level: ConversationLevel) => void,
  files: () => readonly { readonly json: string }[] = () => [],
) => {
  const page = editor.ownerDocument, win = page.defaultView!;
  const times = createTimeLookup();
  const layer = page.body.appendChild(page.createElement("div"));
  layer.className = "zoom-suggestion-marks";
  let lastDoc: Doc | null = null;
  let marks: { block: HTMLElement; control: HTMLElement; label: () => void }[] = [];
  const close = (control: HTMLElement) => {
    control.querySelector("button")!.setAttribute("aria-expanded", "false");
    const sheet = control.querySelector<HTMLElement>(".zoom-suggestion-sheet")!;
    sheet.hidden = true; sheet.inert = true;
  };
  // Looked up once, above position(), because position() measures against it: #zoom-frame carries
  // the margin-left the sidebar opens and closes.
  const frame = page.getElementById("zoom-frame");
  const position = () => {
    for (const { block, control } of marks) {
      const rect = block.getBoundingClientRect();
      control.hidden = editor.hidden || editor.hasAttribute("data-aperture") || rect.height === 0;
      if (control.hidden) close(control);
      // All block kinds share the reading column's gutter, including indented list items.
      const gutter = editor.getBoundingClientRect().left - 26;
      control.style.left = `${gutter}px`;
      control.style.top = `${rect.top}px`;
      control.style.height = `${rect.height}px`;
      // ROOM FOR THE SENTENCE, MEASURED RATHER THAN ASSUMED. The mark is fixed to the viewport,
      // so the room to hang in is the gutter minus wherever the frame starts -- which is 260px in
      // from the left while the sidebar is open, and 0 when it is shut. A sentence given the
      // whole gutter would have run underneath the sidebar at this width. Below MIN_MARGIN there
      // is no margin worth the name and it drops below the block instead.
      const MIN_MARGIN = 180;
      // 10px of air beside the spine, 16px before the frame's own edge -- a sentence running flush
      // into the window edge (or into the pane) reads as clipped rather than placed.
      const room = Math.floor(gutter - (frame?.getBoundingClientRect().left ?? 0) - 26);
      control.style.setProperty("--sheet-room", `${Math.max(room, 0)}px`);
      if (room >= MIN_MARGIN) control.removeAttribute("data-below");
      else control.setAttribute("data-below", "");
    }
  };
  const refresh = () => {
    const doc = record();
    times.refresh(files());
    if (doc === lastDoc && marks.every(m => m.block.isConnected)) {
      marks.forEach(m => m.label());
      position(); return;
    }
    lastDoc = doc;
    const threads = readThreads(doc).filter(t => !t.deleted && t.proposal?.status === "open");
    const versions = readProposalVersions(doc, threads);
    const blocks = new Map<HTMLElement, Set<Thread>>();
    for (const thread of threads) {
      for (const span of editor.querySelectorAll<HTMLElement>(selectorFor(thread.handle))) {
        const block = span.closest<HTMLElement>("[data-z]");
        if (!block || block.matches("ul, ol, details")) continue;
        if (!blocks.has(block)) blocks.set(block, new Set());
        blocks.get(block)!.add(thread);
      }
    }
    for (const { block } of marks) block.removeAttribute("data-open-suggestion");
    marks = [...blocks].map(([block, set], index) => {
      block.setAttribute("data-open-suggestion", "");
      const rows = [...set];
      const control = page.createElement("div");
      control.className = "zoom-suggestion-mark";
      const trigger = page.createElement("button");
      trigger.type = "button";
      trigger.className = "zoom-suggestion-trigger";
      trigger.setAttribute("aria-expanded", "false");
      const sheet = page.createElement("div");
      sheet.className = "zoom-suggestion-sheet";
      sheet.id = `suggestion-sheet-${index}`;
      sheet.hidden = true; sheet.inert = true;
      trigger.setAttribute("aria-controls", sheet.id);
      const links = rows.map(thread => {
        const button = page.createElement("button");
        button.type = "button";
        button.onclick = () => go({ kind: "conversation", handle: thread.proposal!.conversation?.thread ?? thread.handle });
        sheet.append(button);
        return button;
      });
      const label = () => {
        rows.forEach((thread, i) => {
          const wording = thread.proposal!.wording ?? versions.get(thread.handle)!;
          const kind = block.matches("li") ? "list item" : "paragraph";
          const what = isRewrite(wording.original, wording.proposed) ? `rewrites most of this ${kind}` : "changes wording";
          links[i]!.textContent = `Suggested by ${parsePositionId(thread.handle).agent} · ${shortTime(times.of(thread.handle))} · ${what}. Open to accept or reject ›`;
        });
        trigger.setAttribute("aria-label", rows.length === 1 ? links[0]!.textContent! : `${rows.length} suggested edits`);
      };
      // A 2px TARGET IS EASY TO CROSS BY ACCIDENT, so the pointer waits before the sentence
      // appears and the wait is abandoned the moment the pointer leaves. Focus never waits: a
      // keyboard reader arrived here on purpose. Milliseconds live here rather than in the
      // stylesheet — zoom.css may spend only the ruled duration tokens.
      let waiting: ReturnType<typeof setTimeout> | undefined;
      const stopWaiting = () => { if (waiting !== undefined) { clearTimeout(waiting); waiting = undefined; } };
      const show = () => {
        stopWaiting();
        for (const mark of marks) if (mark.control !== control) close(mark.control);
        label();
        sheet.hidden = false; sheet.inert = false;
        trigger.setAttribute("aria-expanded", "true");
      };
      // ONE PRESS OPENS THE CONVERSATION (Julian, 2026-09-12: "I would expect that when I press
      // the mark that the suggestion thread will come up"). The sentence is a PREVIEW, not a gate:
      // it appears on hover and focus, and pressing the mark goes where the sentence would have
      // sent you. Two presses to reach a decision was reading the board's "second level" as a
      // step rather than as information.
      //
      // WITH SEVERAL PROPOSALS ON ONE BLOCK there is nothing to open yet -- a press cannot know
      // which -- so the sheet earns its place and lists them. That is the only case where the mark
      // reveals instead of going.
      trigger.onclick = () => {
        if (rows.length !== 1) { show(); return; }
        const only = rows[0]!;
        go({ kind: "conversation", handle: only.proposal!.conversation?.thread ?? only.handle });
      };
      control.addEventListener("pointerenter", () => {
        stopWaiting();
        waiting = setTimeout(show, POPOVER_HOVER_DELAY_MS);
      });
      control.addEventListener("focusin", show);
      control.addEventListener("pointerleave", () => {
        stopWaiting();
        if (!control.contains(page.activeElement)) waiting = setTimeout(() => close(control), POPOVER_LEAVE_GRACE_MS);
      });
      control.addEventListener("focusout", event => { if (!control.contains(event.relatedTarget as Node | null)) close(control); });
      control.onkeydown = event => {
        if (event.key === "Escape") { event.stopPropagation(); trigger.focus(); close(control); }
      };
      control.append(trigger, sheet);
      label();
      return { block, control, label };
    });
    layer.replaceChildren(...marks.map(m => m.control));
    position();
  };
  const outside = (event: PointerEvent) => {
    for (const { control } of marks) if (!control.contains(event.target as Node)) close(control);
  };
  page.addEventListener("pointerdown", outside);
  // Pinning changes the editor's transform and subject without committing a record change.
  const observer = new MutationObserver(position);
  observer.observe(editor, { attributes: true, subtree: true,
    attributeFilter: ["style", "hidden", "data-aperture", "data-aperture-subject"] });
  const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(position);
  resize?.observe(editor);
  // THE COLUMN CAN MOVE WITHOUT RESIZING, and the sidebar is how. The reading measure is fixed
  // (`--measure-doc`) and centred, so closing the pane TRANSLATES the column without changing its
  // width: a ResizeObserver on the editor never fires, the spine keeps the left it was given, and
  // it lands in the middle of the prose. Observing the frame catches the mutation, and following
  // it until it stops moving catches the 240ms slide -- one reposition at the start would place
  // every spine where the column was about to leave.
  const follow = () => {
    let last = Number.NaN;
    const step = () => {
      const now = editor.getBoundingClientRect().left;
      position();
      if (now === last) return;
      last = now;
      win.requestAnimationFrame(step);
    };
    win.requestAnimationFrame(step);
  };
  const nav = new MutationObserver(follow);
  nav.observe(page.body, { attributes: true, attributeFilter: ["data-nav"] });
  const frameResize = frame === null || typeof ResizeObserver === "undefined"
    ? null : new ResizeObserver(position);
  frameResize?.observe(frame!);
  win.addEventListener("scroll", position, true);
  win.addEventListener("resize", position);
  return { refresh, destroy: () => {
    observer.disconnect(); resize?.disconnect(); nav.disconnect(); frameResize?.disconnect();
    page.removeEventListener("pointerdown", outside);
    win.removeEventListener("scroll", position, true);
    win.removeEventListener("resize", position);
    for (const { block } of marks) block.removeAttribute("data-open-suggestion");
    layer.remove();
  } };
};
