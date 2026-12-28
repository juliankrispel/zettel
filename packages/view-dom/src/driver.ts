import type { Allocator, BlockInfo, Doc, PositionId, Schema, SkipSink } from "@zettel/model";
import type { Intent, Sel, TxnLoop } from "@zettel/editor-core";
import type { Command, Clipboard, PasteHandler } from "./commands.js";
import type { CompositionGate } from "./composition.js";
import type { CompositionInverter, EscapeTracker } from "./composition-inverter.js";
import type { DomSelection } from "./dom-selection.js";
import type { OffsetMap } from "./render.js";

/** Narrow interface a mounted host binding exposes to any `InputDriver` adapter. */
export interface DriverHost {
  readonly hostEl: HTMLElement;
  readonly schema: Schema;
  readonly alloc: Allocator;
  readonly loop: TxnLoop;
  readonly paste: readonly PasteHandler[];
  readonly asksText: boolean;
  readonly domSel: DomSelection;
  readonly inverter: CompositionInverter;
  readonly tracker: EscapeTracker;
  readonly getGate: () => CompositionGate;
  readonly onSkip?: SkipSink | undefined;
  getDoc(): Doc;
  getMap(): OffsetMap;
  boundTo(key: string): readonly Command[];
  blockInfo(offset: number): BlockInfo | null;
  infoForMarker(id: PositionId, doc?: Doc): BlockInfo | null;
  isBlockEmpty(bi: { markerId: PositionId }): boolean;
  hasChildBlocks(parentId: PositionId): boolean;
  islandImmediatelyBefore(block: { off: number }): PositionId | null;
  /** Runs `commands` at `at` (restoring `r` on undo). Returns true if a command claimed it. */
  claim(
    event: Event | null,
    r: Sel | null,
    commands: readonly Command[],
    key: string,
    at?: Sel | null,
    once?: boolean,
  ): boolean;
  /** Executes a resolved `Intent` (text replace, delete, split, plain-text paste) with burst
   *  coalescing, pending-mark consumption, DOM reconciliation, caret write, and anchor-backed undo. */
  applyIntent(
    intent: Intent,
    opts: { readonly selBefore: Sel; readonly curBlock: string | null; readonly inputType?: string | undefined },
  ): boolean;
  doHistory(kind: "undo" | "redo"): void;
  commitAtomicDelete(range: Sel): boolean;
  commitEmptyBlockBeforeIsland(block: { markerId: PositionId; off: number }, range: Sel, islandId: PositionId): void;
  onFallback(): void;
  onMultiRange(): void;
  onBail(): void;
  onFlushedEnter(): void;
}

/** An attached input driver instance for one host binding. */
export interface AttachedDriver {
  destroy(): void;
}

/** The swappable input seam in `@zettel/view-dom`: translates platform editing gestures into
 *  `DriverHost` operations (`contentEditableDriver` in production; `syntheticDriver` for
 *  programmatic contract verification; future `EditContext` adapter). */
export interface InputDriver {
  readonly name: string;
  attach(host: DriverHost): AttachedDriver;
}

/** Programmatic controller returned alongside `syntheticDriver` (Adapter 2 of `InputDriver`).
 *  Attaches zero `contenteditable` DOM event listeners and drives `DriverHost` directly, proving
 *  the mount binding carries no `contenteditable`-specific assumptions across the seam. */
export interface SyntheticDriverController {
  readonly driver: InputDriver;
  /** Dispatches a model `Intent` directly into the root (or specified) attached host. */
  dispatchIntent(intent: Intent, opts?: { selBefore?: Sel; inputType?: string }): boolean;
  /** Invokes keymap commands bound to `key` (e.g. `"Mod-b"`, `"Enter"`). */
  pressKey(key: string, sel?: Sel): boolean;
  /** Invokes registered paste handlers, falling back to a plain-text paste intent. */
  paste(clipboard: Clipboard, sel?: Sel): boolean;
  /** Triggers shared history undo/redo through the DriverHost seam. */
  undo(): void;
  redo(): void;
  /** Number of currently attached host bindings. */
  attachedCount(): number;
}

export const createSyntheticDriver = (): SyntheticDriverController => {
  const hosts: DriverHost[] = [];
  const primary = (): DriverHost => {
    const h = hosts[0];
    if (h === undefined) throw new Error("syntheticDriver: no host attached");
    return h;
  };

  const driver: InputDriver = {
    name: "synthetic",
    attach(host) {
      hosts.push(host);
      return {
        destroy() {
          const i = hosts.indexOf(host);
          if (i >= 0) hosts.splice(i, 1);
        },
      };
    },
  };

  return {
    driver,
    dispatchIntent(intent, opts) {
      const h = primary();
      const selBefore = opts?.selBefore ?? { lo: intent.lo, hi: intent.hi };
      return h.applyIntent(intent, { selBefore, curBlock: null, inputType: opts?.inputType });
    },
    pressKey(key, sel) {
      const h = primary();
      const commands = h.boundTo(key);
      if (commands.length === 0) return false;
      const r = sel ?? h.domSel.resolveRange();
      return h.claim(null, r, commands, key, r, false);
    },
    paste(clipboard, sel) {
      const h = primary();
      const r = sel ?? h.domSel.resolveRange();
      if (r === null) return false;
      const handlers = clipboard.text === "" && clipboard.html === ""
        ? []
        : h.paste.map((handler): Command => (state) => handler(clipboard, state));
      if (handlers.length > 0 && h.claim(null, r, handlers, "paste", r, false)) return true;
      if (clipboard.text === "") return false;
      return h.applyIntent({ kind: "paste", lo: r.lo, hi: r.hi, text: clipboard.text }, { selBefore: r, curBlock: null, inputType: "insertFromPaste" });
    },
    undo() {
      const h = primary();
      h.loop.runExclusive(() => h.doHistory("undo"));
    },
    redo() {
      const h = primary();
      h.loop.runExclusive(() => h.doHistory("redo"));
    },
    attachedCount: () => hosts.length,
  };
};
