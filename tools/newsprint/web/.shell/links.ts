import type { Editor } from "@zettel/editor";
import { serializePositionId, spliceAt, text, type Allocator } from "@zettel/model";
import { bodyReadings, recordRangeIn, type BlockReading } from "../../../zettel-cli/src/reading.ts";
import { linkMatches } from "../../../zettel-cli/src/links.ts";
import type { Shelf } from "../../../zettel-cli/src/shelf-names.ts";
import { anchorPreviewHost, attachAnchorPreview, type AnchorPreviewState } from "../anchor-preview.tsx";
import { createBacklinksFootPresenter } from "../backlinks-foot.ts";
import type { BacklinkRow } from "../backlinks-view.tsx";
import { matchingDocuments } from "../documents.ts";
import { copyText } from "../record-tools.tsx";
import { installRecordLinks } from "../record-links-adapter.ts";
import { createRecordLinkOfferPresenter } from "../record-links-offer.tsx";
import { shelfFromEntries } from "../record-links.ts";
import { classify } from "../threads.ts";
import { shellNameFromPath, type IndexAnswer } from "./shelf.ts";

export interface RecordLinkCompletion {
  readonly from: number;
  readonly to: number;
  readonly query: string;
}

const displayOffsetFor = (block: BlockReading, recordOffset: number): number | null => {
  const relative = recordOffset - block.from;
  for (const segment of block.inlineSegments) {
    if (relative < segment.recordFrom || relative > segment.recordTo) continue;
    if (segment.object && relative !== segment.recordFrom && relative !== segment.recordTo) return null;
    return relative === segment.recordTo
      ? segment.displayTo
      : segment.displayFrom + relative - segment.recordFrom;
  }
  return relative === 0 && block.inlineSegments.length === 0 ? 0 : null;
};

/** The unfinished `[[query` immediately before a collapsed root-document caret. */
export const recordLinkCompletionAt = (editor: Pick<Editor, "doc" | "selectionOffsets">): RecordLinkCompletion | null => {
  const selection = editor.selectionOffsets();
  if (selection === null || selection.from !== selection.to) return null;
  const caret = selection.from;
  const block = bodyReadings(editor.doc).find((row) => caret >= row.from && caret <= row.to);
  if (block === undefined) return null;
  const displayCaret = displayOffsetFor(block, caret);
  if (displayCaret === null) return null;
  const opening = block.text.slice(0, displayCaret).lastIndexOf("[[");
  if (opening < 0) return null;
  const query = block.text.slice(opening + 2, displayCaret);
  if (query.includes("[") || query.includes("]") || query.includes("\n")) return null;
  const range = recordRangeIn(block, opening, displayCaret);
  return range === null ? null : {
    from: block.from + range.from,
    to: block.from + range.to,
    query,
  };
};

const backlinksFrom = (value: unknown): readonly BacklinkRow[] | null => {
  if (typeof value !== "object" || value === null || !("backlinks" in value)) return null;
  const rows = (value as { backlinks?: unknown }).backlinks;
  return Array.isArray(rows) && rows.every((row) => typeof row === "object" && row !== null
    && typeof (row as { record?: unknown }).record === "string"
    && typeof (row as { handle?: unknown }).handle === "string"
    && typeof (row as { snippet?: unknown }).snippet === "string")
    ? rows as readonly BacklinkRow[]
    : null;
};

const currentFragment = (win: Window): string | null => {
  const fragment = win.location.hash.slice(1);
  if (fragment === "") return null;
  try { return decodeURIComponent(fragment); } catch { return null; }
};

export interface ShellLinks {
  shelfChanged(): void;
  renamed(): void;
  syncPassage(): void;
  destroy(): void;
}

export const mountShellLinks = (opts: {
  readonly page: Document;
  readonly win: Window;
  readonly editor: Editor;
  readonly alloc: Allocator;
  readonly recordBase: string;
  readonly seat: string;
  readonly shelf: () => IndexAnswer | null;
  readonly fetch: typeof fetch;
  readonly followRecord: (name: string) => void;
  readonly clickRecord: (event: MouseEvent, name: string) => boolean;
  readonly followPassage: (handle: string) => void;
  readonly openThread: (handle: string) => void;
  readonly birthReceipt: (record: string, note: string | null) => void;
  readonly invalidateShelf: () => void;
  /**
   * Whether to attach the classic-shell anchor hovercard (author, claimed time, first line, an
   * "Open thread" control). Defaults to `true` so the classic page is untouched by construction.
   *
   * The zoom page (spec §3) passes `false`: its own mark IS the door -- a click zooms straight to
   * the conversation -- so a hovercard previewing the same thread and offering to open it is
   * duplicate chrome, and at Level 2 it was observed painting on top of the conversation's own
   * first turn. This is an opt-out at the attach site, not a CSS hide: `attachAnchorPreview` is
   * simply never called, so there is no element, no pointer listener, and nothing a later
   * z-index change could accidentally resurrect.
   */
  readonly anchorPreview?: boolean;
}): ShellLinks => {
  const editorHost = opts.page.getElementById("editor")!;
  const marginHost = opts.page.getElementById("margin")!;
  const completionHost = opts.page.getElementById("record-link-completion")!;
  const passageTools = opts.page.getElementById("passage-link-tools")!;
  const passageStatus = opts.page.getElementById("passage-link-status")!;
  const copyPassage = opts.page.getElementById("copy-passage-link") as HTMLButtonElement;
  const backlinksHost = opts.page.getElementById("backlinks-foot-host")!;
  const offerHost = opts.page.getElementById("record-link-offer")!;
  let lastIndex: IndexAnswer | null = null;
  let lastShelf: Shelf | null = null;
  let completion: RecordLinkCompletion | null = null;
  let selected = 0;
  let openThread: string | null = null;
  let alive = true;
  const doFetch = opts.fetch;

  const shelf = (): Shelf | null => {
    const index = opts.shelf();
    if (index?.error !== undefined || index === null) return null;
    if (index !== lastIndex) {
      lastIndex = index;
      lastShelf = shelfFromEntries(index.docs);
    }
    return lastShelf;
  };

  const offer = createRecordLinkOfferPresenter(offerHost, {
    create: async ({ name }) => {
      const response = await doFetch(new URL("/.well-known/zettel/records", opts.win.location.origin), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, seat: opts.seat }),
      });
      const result = await response.json() as { name?: unknown; keyNote?: unknown; error?: unknown };
      if (!response.ok) throw new Error(typeof result.error === "string"
        ? result.error : `Birth refused (HTTP ${response.status}).`);
      if (typeof result.name !== "string" || result.name === "") throw new Error("Birth returned no record name.");
      if (!alive) return;
      const note = typeof result.keyNote === "string" && result.keyNote !== "" ? result.keyNote : null;
      opts.birthReceipt(result.name, note);
      opts.invalidateShelf();
      opts.followRecord(result.name);
    },
  });
  const detachLinks = installRecordLinks(editorHost, {
    shelf,
    navigate: opts.followRecord,
    offerCreate: offer.show,
  });

  const normalizeLinkControls = (): void => {
    for (const element of editorHost.querySelectorAll<HTMLElement>(".record-link, .record-link-dangling, .record-link-ambiguous")) {
      const actionable = !element.classList.contains("record-link-ambiguous");
      if (actionable) {
        element.tabIndex = 0;
        element.setAttribute("role", element.classList.contains("record-link") ? "link" : "button");
      } else {
        element.removeAttribute("tabindex");
        element.removeAttribute("role");
      }
    }
  };

  const closeCompletion = (): void => {
    completion = null;
    completionHost.replaceChildren();
    completionHost.hidden = true;
    editorHost.setAttribute("aria-expanded", "false");
    editorHost.removeAttribute("aria-activedescendant");
  };

  const acceptCompletion = (name: string): void => {
    if (completion === null) return;
    const replacement = `[[${name}]]`;
    const parsed = linkMatches(replacement);
    if (parsed.length !== 1 || parsed[0]!.from !== 0 || parsed[0]!.to !== replacement.length) return;
    const remove = completion.to - completion.from;
    const insert = text(opts.alloc.alloc(replacement.length)[0]!, replacement);
    const op = remove === 0
      ? spliceAt(opts.editor.doc, completion.from, 0, [insert])
      : spliceAt(opts.editor.doc, completion.from, remove, [insert], undefined, undefined, opts.alloc.alloc(1)[0]!);
    const caret = completion.from + replacement.length;
    closeCompletion();
    opts.editor.dispatch(op, { select: { lo: caret, hi: caret } });
  };

  const paintCompletion = (): void => {
    const found = recordLinkCompletionAt(opts.editor);
    const index = opts.shelf();
    if (found === null || index === null || index.error !== undefined || opts.editor.isComposing()) {
      closeCompletion();
      return;
    }
    const matches = matchingDocuments(index.docs.map((d) => ({ ...d, active: d.active ?? undefined })), found.query);
    if (matches.length === 0) {
      closeCompletion();
      return;
    }
    const sameQuery = completion?.from === found.from && completion.to === found.to
      && completion.query === found.query;
    completion = found;
    selected = sameQuery ? Math.min(selected, matches.length - 1) : 0;
    completionHost.replaceChildren(...matches.map((record, at) => {
      const button = opts.page.createElement("button");
      button.type = "button";
      button.id = `record-link-completion-${at}`;
      button.role = "option";
      button.setAttribute("aria-selected", String(at === selected));
      button.textContent = record.title || record.name;
      if (record.title && record.title !== record.name) button.title = record.name;
      button.addEventListener("mousedown", (event) => { event.preventDefault(); });
      button.addEventListener("click", () => acceptCompletion(record.name));
      return button;
    }));
    completionHost.hidden = false;
    editorHost.setAttribute("aria-expanded", "true");
    editorHost.setAttribute("aria-activedescendant", `record-link-completion-${selected}`);
    const domSelection = opts.win.getSelection();
    if (domSelection?.rangeCount) {
      const rect = domSelection.getRangeAt(0).getBoundingClientRect?.();
      if (rect !== undefined) {
        completionHost.style.left = `${rect.left}px`;
        completionHost.style.top = `${rect.bottom + 6}px`;
      }
    }
  };

  const previewFor = (handle: string): AnchorPreviewState | null => {
    const views = classify(opts.editor.doc);
    const view = [...views.open, ...views.group].find((candidate) => candidate.thread.handle === handle);
    if (view === undefined) return null;
    const first = view.thread.replies.find((reply) => !reply.deleted);
    return {
      handle,
      ...(first === undefined ? {} : { author: first.author }),
      claimedTime: undefined,
      firstLine: first?.text ?? "No turns yet",
      liveness: view.orphaned ? "removed" : "live",
    };
  };
  const detachPreview = (opts.anchorPreview ?? true) ? attachAnchorPreview({
    editorEl: editorHost,
    hostEl: anchorPreviewHost(opts.page.body),
    previewFor,
    onOpen: opts.openThread,
  }) : (() => {});

  const syncOpenThread = (): void => {
    const handle = marginHost.querySelector<HTMLElement>('[data-thread][aria-expanded="true"]')?.dataset["thread"] ?? null;
    if (handle === null) {
      openThread = null;
      return;
    }
    if (handle === openThread) return;
    openThread = handle;
    const views = classify(opts.editor.doc);
    const thread = [...views.open, ...views.group].find((candidate) => candidate.thread.handle === handle)?.thread;
    if (thread?.scope !== "anchored" || thread.anchor === null) return;
    const block = opts.editor.doc.store.blockAt(thread.anchor.from);
    if (block !== null) opts.followPassage(serializePositionId(block));
  };

  const syncPassage = (): void => {
    const handle = currentFragment(opts.win);
    let valid = false;
    if (handle !== null) {
      try { valid = opts.editor.resolveBlockHandle(handle) !== null; } catch {}
    }
    passageTools.hidden = !valid;
    if (!valid) passageStatus.textContent = "";
  };

  const onCopyPassage = (): void => {
    copyPassage.disabled = true;
    void copyText(opts.win.location.href, opts.win).then(() => {
      passageStatus.textContent = "Passage link copied.";
    }, (error: unknown) => {
      passageStatus.textContent = `Could not copy passage link: ${error instanceof Error ? error.message : String(error)}`;
    }).finally(() => { copyPassage.disabled = false; });
  };
  copyPassage.addEventListener("click", onCopyPassage);

  const onEditorKeyDown = (event: KeyboardEvent): void => {
    const target = event.target instanceof Element
      ? event.target.closest<HTMLElement>(".record-link, .record-link-dangling") : null;
    if (target !== null && (event.key === "Enter" || event.key === " ")) {
      event.preventDefault();
      event.stopImmediatePropagation();
      target.click();
      return;
    }
    if (completion === null) return;
    const count = completionHost.children.length;
    if (event.key === "Escape") {
      event.preventDefault();
      closeCompletion();
    } else if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      selected = (selected + (event.key === "ArrowDown" ? 1 : -1) + count) % count;
      paintCompletion();
    } else if (event.key === "Enter" || event.key === "Tab") {
      event.preventDefault();
      (completionHost.children[selected] as HTMLButtonElement | undefined)?.click();
    }
  };
  const onEditorInput = (): void => { paintCompletion(); };
  const onEditorFocusOut = (event: FocusEvent): void => {
    if (!(event.relatedTarget instanceof Node) || !completionHost.contains(event.relatedTarget)) closeCompletion();
  };
  editorHost.addEventListener("keydown", onEditorKeyDown, true);
  editorHost.addEventListener("input", onEditorInput);
  editorHost.addEventListener("keyup", onEditorInput);
  editorHost.addEventListener("mouseup", onEditorInput);
  editorHost.addEventListener("focusout", onEditorFocusOut);
  editorHost.addEventListener("compositionend", onEditorInput);

  const observer = new MutationObserver(() => {
    normalizeLinkControls();
    syncOpenThread();
    paintCompletion();
  });
  observer.observe(editorHost, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
  observer.observe(marginHost, { childList: true, subtree: true, attributes: true, attributeFilter: ["aria-expanded"] });
  normalizeLinkControls();
  syncOpenThread();
  syncPassage();

  const backlinks = createBacklinksFootPresenter(backlinksHost, opts.win.location.search);
  const onBacklinkClick = (event: MouseEvent): void => {
    const anchor = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>("a") : null;
    if (anchor === null || !backlinksHost.contains(anchor)) return;
    const name = shellNameFromPath(new URL(anchor.href).pathname);
    if (name !== null) opts.clickRecord(event, name);
  };
  backlinksHost.addEventListener("click", onBacklinkClick);
  const refreshBacklinks = () => { const base = opts.recordBase; void doFetch(`${base}/backlinks`).then(async (response) => {
    if (!response.ok) return null;
    try { return backlinksFrom(await response.json()); } catch { return null; }
  }, () => null).then((rows) => { if (alive && base === opts.recordBase) backlinks.render(rows); }); };
  refreshBacklinks();

  return {
    renamed: refreshBacklinks,
    shelfChanged() {
      lastIndex = null;
      opts.editor.refresh();
      paintCompletion();
    },
    syncPassage,
    destroy() {
      alive = false;
      observer.disconnect();
      detachLinks();
      detachPreview();
      offer.dismiss();
      closeCompletion();
      editorHost.removeEventListener("keydown", onEditorKeyDown, true);
      editorHost.removeEventListener("input", onEditorInput);
      editorHost.removeEventListener("keyup", onEditorInput);
      editorHost.removeEventListener("mouseup", onEditorInput);
      editorHost.removeEventListener("focusout", onEditorFocusOut);
      editorHost.removeEventListener("compositionend", onEditorInput);
      copyPassage.removeEventListener("click", onCopyPassage);
      backlinksHost.removeEventListener("click", onBacklinkClick);
      backlinks.render([]);
      passageTools.hidden = true;
    },
  };
};
