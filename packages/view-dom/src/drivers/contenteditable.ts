import { positionCount } from "@zettel/model";
import { intentOf, isComposition, kindAt, type Sel } from "@zettel/editor-core";
import { blockTextOf } from "../block-text.js";
import { keyOf, type Command } from "../commands.js";
import { targetRangeToModel, type StaticRangeLike } from "../range.js";
import { domPointToOffset, inBlock } from "../selection.js";
import { chooseRange } from "../valve.js";
import type { AttachedDriver, DriverHost, InputDriver } from "../driver.js";

/** Creates a mount-scoped `contenteditable` `InputDriver` (Adapter 1 of `InputDriver`).
 *  Shared across the root binding and any nested island-slot bindings of one mount so
 *  keydown/beforeinput double-fire deduplication (`handled`, `urArmed`) coordinates cleanly
 *  even when undo/redo shifts focus between hosts. */
export const createContentEditableDriver = (): InputDriver & {
  readonly isHandled: () => boolean;
  readonly isClaimedBy: (e: Event) => boolean;
  readonly markHandled: (by?: Event | null) => void;
} => {
  // Single-gesture deduplication between keydown and its paired beforeinput.
  let handled = false;
  let claimedBy: Event | null = null;
  const markHandled = (by: Event | null = null): void => {
    handled = true;
    claimedBy = by;
    queueMicrotask(() => { handled = false; claimedBy = null; });
  };

  // Undo/redo deduplication across macrotask boundaries: pairs opposite signal types
  // (keydown <-> beforeinput) or the same bubbling event across hosts, while allowing two
  // distinct Cmd+Z keydowns (or two historyUndo beforeinputs) in one task to undo two units.
  const urArmed = new Set<Event>();
  const urPaired = (e: Event): boolean => {
    if (urArmed.has(e)) return true;
    for (const armed of urArmed) {
      if (armed.type === e.type) continue;
      urArmed.delete(armed);
      return true;
    }
    urArmed.add(e);
    setTimeout(() => urArmed.delete(e), 0);
    return false;
  };

  const attach = (host: DriverHost): AttachedDriver => {
    const { hostEl, schema, loop, domSel, inverter, tracker } = host;

    let pendingPaste: { readonly text: string; readonly html: string } | undefined;
    let enterPending: "Enter" | "Shift-Enter" | undefined;

    const onPasteEvent = (e: ClipboardEvent): void => {
      const text = e.clipboardData?.getData("text/plain") ?? "";
      const html = e.clipboardData?.getData("text/html") ?? "";
      pendingPaste = text || html ? { text, html } : undefined;
      if (pendingPaste !== undefined) setTimeout(() => { pendingPaste = undefined; }, 0);
    };

    const takePaste = (): { readonly text: string; readonly html: string } | undefined => {
      const held = pendingPaste;
      pendingPaste = undefined;
      return held;
    };

    // Triple-click selects the clicked block's own text without spilling into the next block or host.
    const onMouseDown = (e: MouseEvent): void => {
      if (e.detail !== 3 || !(e.target instanceof Node) || domSel.isViewOwnedEvent(e.target)) return;
      const map = host.getMap();
      let el: Node | null = e.target;
      for (; el !== null && el !== hostEl && !(el instanceof HTMLElement && map.blocks.has(el)); el = el.parentNode) {
        if (el instanceof Element && el.hasAttribute("data-z-island")) return;
      }
      const entry = el instanceof HTMLElement ? map.blocks.get(el) : undefined;
      if (el === null || entry === undefined || blockTextOf(entry).includes("\n")) return;
      const doc = host.getDoc();
      const lo = domPointToOffset(doc, map, el, 0);
      let hi = lo;
      while (hi < positionCount(doc) && kindAt(doc, hi) !== "marker") hi++;
      e.preventDefault();
      domSel.writeSelection({ lo, hi });
    };

    const claimGesture = (
      e: Event,
      r: Sel | null,
      commands: readonly Command[],
      key: string,
      at: Sel | null = r,
      once = true,
    ): boolean => {
      if (handled && (claimedBy === null || claimedBy === e || claimedBy.type !== e.type)) {
        e.preventDefault();
        return true;
      }
      const ok = host.claim(e, r, commands, key, at, once);
      if (ok && once) markHandled(e);
      return ok;
    };

    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === "Enter" && !e.isComposing) {
        enterPending = e.shiftKey ? "Shift-Enter" : "Enter";
        setTimeout(() => { enterPending = undefined; }, 0);
      }
      if (domSel.isViewOwnedEvent(e.target) && !(e.target instanceof HTMLInputElement && e.target.type === "checkbox")) return;
      if (domSel.isForeign(domSel.selContainer() ?? (e.target instanceof Node ? e.target : null))) return;

      const key = e.key.toLowerCase();
      if ((key === "backspace" || key === "delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const islandEl = domSel.selectedAtomicIsland();
        const range = islandEl === null ? null : domSel.resolveRange();
        if (range !== null && range.lo < range.hi) {
          e.preventDefault();
          markHandled();
          loop.runExclusive(() => host.commitAtomicDelete(range));
          return;
        }
      }
      if (key === "arrowdown" && e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey && domSel.selectedAtomicIsland() !== null) {
        e.preventDefault();
        hostEl.focus({ preventScroll: true });
        domSel.writeCaret(positionCount(host.getDoc()));
        return;
      }
      if ((key === "backspace" || key === "delete") && !e.metaKey && !e.ctrlKey && !e.altKey) {
        const r = domSel.resolveRange();
        const composing = e.isComposing || host.getGate().composing();
        const name = keyOf(e);
        const commands = composing ? [] : host.boundTo(name);
        if (commands.length > 0 && claimGesture(e, r, commands, name)) return;
        const bi = key === "backspace" && r !== null && r.lo === r.hi ? host.blockInfo(r.lo) : null;
        const atStart = r !== null && bi !== null && r.lo === bi.off + 1 ? bi : null;
        if (r === null || atStart === null) return;
        const leaf = host.isBlockEmpty(atStart) && !host.hasChildBlocks(atStart.markerId);
        const precedingIslandId = leaf ? host.islandImmediatelyBefore(atStart) : null;
        if (precedingIslandId !== null) {
          e.preventDefault();
          markHandled();
          loop.runExclusive(() => host.commitEmptyBlockBeforeIsland(atStart, r, precedingIslandId));
          return;
        }
        if (!composing && atStart.off === 0 && leaf) {
          e.preventDefault();
          markHandled();
        }
        return;
      }
      const mod = e.metaKey || e.ctrlKey;
      if (mod && key === "z") {
        e.preventDefault();
        if (urPaired(e)) return;
        loop.runExclusive(() => host.doHistory(e.shiftKey ? "redo" : "undo"));
        return;
      }
      const name = keyOf(e);
      const commands = name === "Enter" || e.isComposing || host.getGate().composing() ? [] : host.boundTo(name);
      if (commands.length > 0 && claimGesture(e, domSel.resolveRange(), commands, name)) return;
    };

    const onInput = (e: InputEvent): void => {
      if (domSel.isViewOwnedEvent(e.target) || e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (domSel.isForeign(domSel.selContainer() ?? (e.target instanceof Node ? e.target : null))) return;

      if (e.inputType === "historyUndo" || e.inputType === "historyRedo") {
        e.preventDefault();
        if (!urPaired(e)) {
          loop.runExclusive(() => host.doHistory(e.inputType === "historyUndo" ? "undo" : "redo"));
        }
        return;
      }

      const formatCommands = e.inputType.startsWith("format") ? host.boundTo(`input:${e.inputType}`) : [];
      if (formatCommands.length > 0) {
        const targetRanges: readonly StaticRangeLike[] =
          typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
        const { range, source } = chooseRange(targetRanges, domSel.readSelectionRange());
        if (claimGesture(e, domSel.selOfRange(range), formatCommands, `input:${e.inputType}`)) {
          if (source === "fallback") host.onFallback();
          else if (source === "multi-first") host.onMultiRange();
          return;
        }
      }

      const deleteCommands = e.inputType.startsWith("delete") && !e.isComposing && !host.getGate().composing()
        ? host.boundTo(`input:${e.inputType}`)
        : [];
      if (deleteCommands.length > 0 && claimGesture(e, domSel.resolveRange(), deleteCommands, `input:${e.inputType}`)) return;

      if (handled) {
        e.preventDefault();
        return;
      }
      if (isComposition(e.inputType) || !e.cancelable) {
        host.onBail();
        return;
      }

      const inputType = e.inputType === "insertLineBreak" && enterPending === "Enter" ? "insertParagraph"
        : e.inputType === "insertParagraph" && enterPending === "Shift-Enter" ? "insertLineBreak"
        : e.inputType;
      enterPending = undefined;

      const enterKey = inputType === "insertParagraph" ? "Enter" : inputType === "insertLineBreak" ? "Shift-Enter" : undefined;
      const flush = enterKey !== undefined && host.getGate().composing() && (enterKey === "Enter" || !inverter.caretInProse())
        ? inverter.flushComposition()
        : undefined;
      if (flush !== undefined && flush !== true) {
        tracker.countDecline(flush);
        tracker.enterDeclines.add(flush);
        e.preventDefault();
        return;
      }
      const flushed = flush === true;
      if (flushed) {
        inverter.endComposition();
        host.onFlushedEnter();
      }

      const refuse = (detail: string): void => {
        e.preventDefault();
        host.onBail();
        host.onSkip?.({ code: "unsupported-input", detail: `${detail}; the gesture was cancelled` });
      };
      if (enterKey !== undefined && host.getGate().composing()) {
        refuse(`beforeinput inputType "${e.inputType}" is not modelled by this surface`);
        return;
      }

      const doc = host.getDoc();
      const map = host.getMap();
      const targetRanges: readonly StaticRangeLike[] =
        !flushed && typeof e.getTargetRanges === "function" ? e.getTargetRanges() : [];
      const selRange = domSel.readSelectionRange();
      let { range, source } = chooseRange(targetRanges, selRange);
      const place = (r: StaticRangeLike | null): { lo: number; hi: number } | null => {
        if (r === null) return null;
        try { return targetRangeToModel(r, doc, map); } catch { return null; }
      };
      const readable = (n: Node): boolean => inBlock(map, n) && !domSel.isForeign(n);
      let placed = source === "fallback" || range === null || (readable(range.startContainer) && readable(range.endContainer))
        ? place(range)
        : null;
      if (placed === null && source !== "fallback") {
        range = selRange;
        source = "fallback";
        placed = place(selRange);
      }
      if (source === "fallback" && !flushed) host.onFallback();
      else if (source === "multi-first") host.onMultiRange();
      if (placed === null || range === null) {
        refuse(`beforeinput inputType "${e.inputType}" names a range this surface cannot place in the document`);
        return;
      }

      let { lo, hi } = placed;
      if (source !== "fallback" && selRange !== null) {
        const own = place(selRange);
        const breaksOnly = (a: number, b: number): boolean => {
          for (let o = a; o < b; o++) if (kindAt(doc, o) !== "marker") return false;
          return true;
        };
        if (own !== null && own.lo < own.hi && breaksOnly(Math.min(lo, own.lo), own.lo) && breaksOnly(own.hi, Math.max(hi, own.hi))) {
          ({ lo, hi } = own);
        }
      }

      const domSpan = range.startContainer !== range.endContainer || range.startOffset !== range.endOffset;
      if ((source === "fallback" || domSpan) && lo === hi) {
        const isBackwardDelete =
          e.inputType === "deleteContentBackward" ||
          e.inputType === "deleteWordBackward" ||
          e.inputType === "deleteHardLineBackward" ||
          e.inputType === "deleteSoftLineBackward";
        const isForwardDelete =
          e.inputType === "deleteContentForward" ||
          e.inputType === "deleteWordForward" ||
          e.inputType === "deleteHardLineForward" ||
          e.inputType === "deleteSoftLineForward";
        const caret = lo;
        if (isBackwardDelete) lo = lo - 1;
        else if (isForwardDelete) hi = hi + 1;
        if (lo !== hi && !(domSel.renders(doc, lo) && domSel.renders(doc, hi))) { lo = caret; hi = caret; }
      }

      const pasteEvent = e.inputType === "insertFromPaste" || e.inputType === "insertFromPasteAsQuotation";
      const held = pasteEvent ? takePaste() : undefined;
      const payload = pasteEvent ? (e.dataTransfer?.getData("text/plain") || held?.text) ?? null : e.data;
      const htmlPayload = pasteEvent ? e.dataTransfer?.getData("text/html") || held?.html || undefined : undefined;

      const caretBlock = host.blockInfo(lo);
      const multiline = caretBlock !== null && schema.block(caretBlock.type)?.multiline === true;
      const intent = intentOf(inputType, payload, lo, hi, multiline);

      const selBefore: Sel = domSel.selectionBackward() ? { lo, hi, backward: true } : { lo, hi };

      if (pasteEvent) {
        const clipboard = { text: payload ?? "", html: htmlPayload ?? "" };
        const handlers = clipboard.text === "" && clipboard.html === ""
          ? []
          : host.paste.map((handler): Command => (state) => handler(clipboard, state));
        if (handlers.length > 0 && claimGesture(e, selBefore, handlers, "paste", selBefore, false)) return;
      }
      if (!intent) {
        refuse(pasteEvent
          ? "the clipboard held no text to paste, and no paste handler claimed it"
          : `beforeinput inputType "${e.inputType}" is not modelled by this surface`);
        return;
      }

      const line = multiline && intent.kind === "replace" && intent.text === "\n" ? enterKey : undefined;
      const typed = host.asksText && e.inputType === "insertText" && e.data ? `text:${e.data}` : undefined;
      const asked = intent.kind === "split" ? "Enter" : line ?? typed;
      const shut = host.getGate().composing() || (asked === typed && e.isComposing);
      const commands = asked === undefined || shut ? [] : host.boundTo(asked);
      if (asked !== undefined && commands.length > 0 && claimGesture(e, selBefore, commands, asked, selBefore, false)) return;

      e.preventDefault();
      host.applyIntent(intent, {
        selBefore,
        curBlock: domSel.blockKeyOf(range.startContainer),
        inputType: e.inputType,
      });
    };

    hostEl.addEventListener("paste", onPasteEvent);
    hostEl.addEventListener("mousedown", onMouseDown);
    hostEl.addEventListener("beforeinput", onInput as EventListener);
    hostEl.addEventListener("keydown", onKeyDown);
    hostEl.addEventListener("compositionstart", inverter.onCompositionStart);
    hostEl.addEventListener("compositionend", inverter.onCompositionEnd);

    return {
      destroy() {
        hostEl.removeEventListener("beforeinput", onInput as EventListener);
        hostEl.removeEventListener("paste", onPasteEvent);
        hostEl.removeEventListener("mousedown", onMouseDown);
        hostEl.removeEventListener("keydown", onKeyDown);
        hostEl.removeEventListener("compositionstart", inverter.onCompositionStart);
        hostEl.removeEventListener("compositionend", inverter.onCompositionEnd);
      },
    };
  };

  return {
    name: "contenteditable",
    attach,
    isHandled: () => handled,
    isClaimedBy: (e) => claimedBy === e,
    markHandled,
  };
};
