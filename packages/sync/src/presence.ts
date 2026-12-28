// Ephemeral collaborative presence (remote selections + carets) built strictly on `@zettel/editor`'s
// public surface: durable `Anchor`s for selections, `BlockDecoration`s (O(decorated + depth)) for
// range highlights, and `editor.rectAt(anchor)` for viewport caret coordinates.
import {
  anchorAt, resolveAnchor,
  type Anchor, type Decoration, type Doc, type Editor, type PositionId, type Rect,
} from "@zettel/editor";

/** A peer's selection in durable `Anchor` coordinates (survives concurrent edits & reordering). */
export interface PresenceSelection {
  readonly anchor: Anchor;
  readonly focus: Anchor;
}

/** What a peer broadcasts about itself: JSON-safe `user` metadata plus its live selection. */
export interface PeerPresence<U = Record<string, unknown>> {
  readonly peer: string;
  readonly user: U;
  readonly selection: PresenceSelection | null;
  readonly updatedAt: number;
}

/** Remote peer presence resolved against the local `Editor`'s current `Doc` and DOM geometry. */
export interface ResolvedPeerPresence<U = Record<string, unknown>> extends PeerPresence<U> {
  /** Resolved live document offsets `[from, to)` and direction; null if the peer has no selection
   *  or its anchors reference positions not yet present in the local doc. */
  readonly range: { readonly from: number; readonly to: number; readonly backward: boolean } | null;
  /** Viewport-relative bounding box of the peer's caret (`focus`), or null when headless/unrendered. */
  readonly caretRect: Rect | null;
}

export interface PresenceOptions<U = Record<string, unknown>> {
  /** Initial metadata for this local peer (e.g. `{ name: "Ada", color: "#2563eb" }`). */
  readonly user: U;
  /** Sends a serialized ephemeral presence frame to the relay/transport. */
  readonly send: (message: string) => void;
  /** CSS class applied to remote selection ranges (default: `"z-remote-selection"`). */
  readonly selectionClass?: string | ((peer: PeerPresence<U>) => string) | undefined;
  /** Expire silent peers after `ttlMs` (default: 30_000 ms; pass `0` to disable expiry). */
  readonly ttlMs?: number | undefined;
  /** Clock for timestamps/expiry (default: `Date.now`). */
  readonly now?: (() => number) | undefined;
}

export interface Presence<U = Record<string, unknown>> {
  /** Updates local peer metadata and broadcasts immediately. */
  setUser(user: U): void;
  /** Broadcasts the local peer's current selection and metadata now (e.g. after reconnect). */
  broadcast(): void;
  /** Feeds an incoming serialized message; returns true if it was a valid presence frame. */
  receive(message: string): boolean;
  /** Drops peers silent longer than `ttlMs`; returns how many expired. */
  prune(): number;
  /** Current remote peers (excluding this editor's own `peer`), resolved against `editor.doc`. */
  peers(): readonly ResolvedPeerPresence<U>[];
  /** Calls `listener` when remote peers change or when doc edits shift their resolved positions. */
  subscribe(listener: () => void): () => void;
  /** Broadcasts departure, removes decorations and listeners, and stops broadcasting. */
  destroy(): void;
}

interface PresenceWire {
  readonly presence: {
    readonly peer: string;
    readonly user?: unknown;
    readonly selection?: PresenceSelection | null;
    readonly leave?: true;
  };
}

const isAnchor = (v: unknown): v is Anchor => {
  if (typeof v !== "object" || v === null) return false;
  const a = v as Record<string, unknown>;
  if (a["bias"] !== "before" && a["bias"] !== "after") return false;
  const ref = a["ref"];
  if (ref === "doc-start" || ref === "doc-end") return true;
  if (typeof ref !== "object" || ref === null) return false;
  const p = ref as Record<string, unknown>;
  return typeof p["peer"] === "string" && typeof p["counter"] === "number" && Number.isSafeInteger(p["counter"]) && p["counter"] >= 0;
};

const isPresenceSelection = (v: unknown): v is PresenceSelection => {
  if (typeof v !== "object" || v === null) return false;
  const s = v as Record<string, unknown>;
  return isAnchor(s["anchor"]) && isAnchor(s["focus"]);
};

const parsePresenceFrame = (message: string): PresenceWire["presence"] | null => {
  let parsed: unknown;
  try { parsed = JSON.parse(message); } catch { return null; }
  if (typeof parsed !== "object" || parsed === null) return null;
  const envelope = (parsed as Record<string, unknown>)["presence"];
  if (typeof envelope !== "object" || envelope === null) return null;
  const p = envelope as Record<string, unknown>;
  if (typeof p["peer"] !== "string" || p["peer"].length === 0) return null;
  if (p["leave"] === true) return { peer: p["peer"], leave: true };
  const sel = p["selection"];
  if (sel !== null && sel !== undefined && !isPresenceSelection(sel)) return null;
  return {
    peer: p["peer"],
    user: p["user"],
    selection: sel === undefined ? null : sel,
  };
};

/** Returns true if `message` is a serialized presence frame (for multiplexing with `connect`). */
export const isPresenceMessage = (message: string): boolean => parsePresenceFrame(message) !== null;

const hasAnchorInDoc = (doc: Doc, anchor: Anchor): boolean =>
  typeof anchor.ref !== "object" || doc.store.offsetOf(anchor.ref) !== null;

const resolveRangeInDoc = (
  doc: Doc,
  selection: PresenceSelection | null,
): { readonly from: number; readonly to: number; readonly backward: boolean } | null => {
  if (selection === null) return null;
  if (!hasAnchorInDoc(doc, selection.anchor) || !hasAnchorInDoc(doc, selection.focus)) return null;
  const a = resolveAnchor(doc, selection.anchor);
  const f = resolveAnchor(doc, selection.focus);
  return f < a
    ? { from: f, to: a, backward: true }
    : { from: a, to: f, backward: false };
};

// Converts a live doc range `[from, to)` into block-relative `BlockDecoration[]` without scanning
// the whole store: O(spanned blocks * log n + spanned block length).
const blockDecorationsForRange = (
  doc: Doc,
  from: number,
  to: number,
  className: string,
): Decoration[] => {
  if (to <= from) return [];
  const out: Decoration[] = [];
  const total = doc.store.liveLength();
  let cur = Math.max(0, Math.min(from, total));
  const end = Math.max(cur, Math.min(to, total));
  while (cur < end) {
    const blockId: PositionId | null = doc.store.blockAt(cur);
    if (blockId === null) break;
    const blockOff = doc.store.offsetOf(blockId);
    if (blockOff === null) break;
    let blockEnd = blockOff + 1;
    let sawSelf = false;
    for (const run of doc.store.runsFrom(blockId)) {
      if (run.deleted === true) continue;
      if (!sawSelf) {
        if (run.kind === "marker" && run.id.peer === blockId.peer && run.id.counter === blockId.counter) {
          sawSelf = true;
          continue;
        }
        continue;
      }
      if (run.kind === "marker") break;
      blockEnd += run.kind === "text" ? run.text.length : 1;
      if (blockEnd >= end) break;
    }
    const segStart = Math.max(cur, blockOff + 1);
    const segEnd = Math.min(end, blockEnd);
    if (segEnd > segStart) {
      out.push({
        block: blockId,
        from: segStart - (blockOff + 1),
        to: segEnd - (blockOff + 1),
        className,
      });
    }
    cur = blockEnd + 1; // advance past next block marker
  }
  return out;
};

const selectionAnchorsOf = (editor: Editor): PresenceSelection | null => {
  const off = editor.selectionOffsets();
  if (off === null) return null;
  const doc = editor.doc;
  if (off.from === off.to) {
    const pt = anchorAt(doc, off.from, "before");
    return { anchor: pt, focus: pt };
  }
  const lo = anchorAt(doc, off.from, "before");
  const hi = anchorAt(doc, off.to, "after");
  return off.backward === true ? { anchor: hi, focus: lo } : { anchor: lo, focus: hi };
};

/**
 * Attaches ephemeral collaborative presence to `editor` (headless or mounted).
 * Broadcasts local selection moves as durable `Anchor` pairs, paints remote selection ranges via
 * `editor.addDecorations` (`BlockDecoration[]`), and resolves remote caret rects via `editor.rectAt`.
 */
export const createPresence = <U = Record<string, unknown>>(
  editor: Editor,
  options: PresenceOptions<U>,
): Presence<U> => {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? 30_000;
  const selClass = options.selectionClass;
  const classFor = typeof selClass === "function"
    ? selClass
    : (): string => selClass ?? "z-remote-selection";

  let user: U = options.user;
  let destroyed = false;
  const remote = new Map<string, PeerPresence<U>>();
  const listeners = new Set<() => void>();

  const emit = (): void => {
    for (const l of [...listeners]) l();
  };

  const broadcast = (): void => {
    if (destroyed) return;
    const frame: PresenceWire = {
      presence: {
        peer: editor.peer,
        user,
        selection: selectionAnchorsOf(editor),
      },
    };
    options.send(JSON.stringify(frame));
  };

  const removeDecorations = editor.addDecorations((doc) => {
    if (remote.size === 0) return [];
    const out: Decoration[] = [];
    for (const peer of remote.values()) {
      const range = resolveRangeInDoc(doc, peer.selection);
      if (range === null || range.from === range.to) continue;
      const cls = classFor(peer);
      for (const deco of blockDecorationsForRange(doc, range.from, range.to, cls)) out.push(deco);
    }
    return out;
  });

  const stopSel = editor.onSelectionChange(() => broadcast());
  const stopDoc = editor.subscribe(() => {
    if (remote.size > 0) emit();
  });

  // Announce initial presence immediately.
  broadcast();

  const prune = (): number => {
    if (ttlMs <= 0 || remote.size === 0) return 0;
    const cutoff = now() - ttlMs;
    let removed = 0;
    for (const [id, p] of remote) {
      if (p.updatedAt < cutoff) {
        remote.delete(id);
        removed++;
      }
    }
    if (removed > 0) {
      editor.refresh();
      emit();
    }
    return removed;
  };

  return {
    setUser(next) {
      user = next;
      broadcast();
    },
    broadcast,
    receive(message) {
      if (destroyed) return false;
      const frame = parsePresenceFrame(message);
      if (frame === null) return false;
      if (frame.peer === editor.peer) return true; // ignore own echo
      if (frame.leave === true) {
        if (remote.delete(frame.peer)) {
          editor.refresh();
          emit();
        }
        return true;
      }
      const entry: PeerPresence<U> = Object.freeze({
        peer: frame.peer,
        user: frame.user as U,
        selection: frame.selection ?? null,
        updatedAt: now(),
      });
      remote.set(frame.peer, entry);
      editor.refresh();
      emit();
      return true;
    },
    prune,
    peers() {
      const doc = editor.doc;
      const out: ResolvedPeerPresence<U>[] = [];
      for (const p of remote.values()) {
        const range = resolveRangeInDoc(doc, p.selection);
        const caretRect = p.selection === null || range === null ? null : editor.rectAt(p.selection.focus);
        out.push(Object.freeze({ ...p, range, caretRect }));
      }
      return out;
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    destroy() {
      if (destroyed) return;
      destroyed = true;
      stopSel();
      stopDoc();
      remote.clear();
      removeDecorations();
      listeners.clear();
      const leave: PresenceWire = { presence: { peer: editor.peer, leave: true } };
      options.send(JSON.stringify(leave));
    },
  };
};

export interface PresenceOverlayOptions<U = Record<string, unknown>> {
  readonly label?: ((peer: ResolvedPeerPresence<U>) => string) | undefined;
  readonly color?: ((peer: ResolvedPeerPresence<U>) => string) | undefined;
}

/** Minimal DOM overlay that positions remote caret bars + labels inside `container` (which should
 *  be `position: relative` or `fixed` over the editor). Returns a teardown function. */
export const mountPresenceOverlay = <U = Record<string, unknown>>(
  presence: Presence<U>,
  container: HTMLElement,
  opts?: PresenceOverlayOptions<U>,
): (() => void) => {
  const labelOf = opts?.label ?? ((p) => {
    const u = p.user as Record<string, unknown> | null | undefined;
    return typeof u?.["name"] === "string" ? u["name"] : p.peer;
  });
  const colorOf = opts?.color ?? ((p) => {
    const u = p.user as Record<string, unknown> | null | undefined;
    return typeof u?.["color"] === "string" ? u["color"] : "#2563eb";
  });

  const layer = document.createElement("div");
  layer.className = "z-presence-layer";
  layer.setAttribute("aria-hidden", "true");
  layer.style.position = "absolute";
  layer.style.inset = "0";
  layer.style.pointerEvents = "none";
  container.append(layer);

  const render = (): void => {
    const base = container.getBoundingClientRect();
    layer.replaceChildren();
    for (const peer of presence.peers()) {
      const r = peer.caretRect;
      if (r === null) continue;
      const color = colorOf(peer);
      const caret = document.createElement("div");
      caret.className = "z-remote-caret";
      caret.dataset["peer"] = peer.peer;
      caret.style.position = "absolute";
      caret.style.left = `${r.left - base.left}px`;
      caret.style.top = `${r.top - base.top}px`;
      caret.style.height = `${Math.max(r.height, 16)}px`;
      caret.style.borderLeft = `2px solid ${color}`;

      const tag = document.createElement("span");
      tag.className = "z-remote-caret-label";
      tag.textContent = labelOf(peer);
      tag.style.background = color;
      caret.append(tag);
      layer.append(caret);
    }
  };

  render();
  const stop = presence.subscribe(render);
  const onLayout = (): void => render();
  window.addEventListener("resize", onLayout);
  window.addEventListener("scroll", onLayout, true);

  return () => {
    stop();
    window.removeEventListener("resize", onLayout);
    window.removeEventListener("scroll", onLayout, true);
    layer.remove();
  };
};
