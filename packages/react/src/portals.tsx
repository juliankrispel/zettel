import { Fragment, useRef, useSyncExternalStore, type ComponentType, type ReactElement } from "react";
import { createPortal } from "react-dom";
import {
  view,
  type AttrTypes, type AttrValue, type AttrValues, type Block, type BlockDef, type Island, type IslandDef,
} from "@zettel/editor";

export interface PortalEntry {
  readonly key: string;
  readonly container: HTMLElement;
  readonly element: ReactElement;
}

/** Reactive registry of React portals mounted inside Zettel block and island views. */
export interface PortalStore {
  mount(key: string, container: HTMLElement, element: ReactElement): void;
  unmount(key: string): void;
  /** Removes entries whose DOM container has been disconnected by Zettel's reconciler. */
  prune(): void;
  snapshot(): readonly PortalEntry[];
  subscribe(listener: () => void): () => void;
}

/** Creates a `PortalStore` for rendering React block/island views via `<ZettelPortals />`. */
export const createPortalStore = (): PortalStore => {
  const entries = new Map<string, PortalEntry>();
  const listeners = new Set<() => void>();
  let snap: readonly PortalEntry[] = Object.freeze([]);

  const emit = (): void => {
    snap = Object.freeze([...entries.values()]);
    for (const l of [...listeners]) l();
  };

  return {
    mount(key, container, element) {
      entries.set(key, Object.freeze({ key, container, element }));
      emit();
    },
    unmount(key) {
      if (entries.delete(key)) emit();
    },
    prune() {
      let changed = false;
      for (const [key, entry] of entries) {
        if (!entry.container.isConnected) {
          entries.delete(key);
          changed = true;
        }
      }
      if (changed) emit();
    },
    snapshot: () => snap,
    subscribe(listener) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
};

/** Creates a stable `PortalStore` scoped to the calling React component. */
export const usePortalStore = (): PortalStore => {
  const ref = useRef<PortalStore | null>(null);
  if (ref.current === null) ref.current = createPortalStore();
  return ref.current;
};

/** Renders every live React portal registered in `store` (inheriting enclosing React Context). */
export const ZettelPortals = ({ store }: { readonly store: PortalStore }): ReactElement => {
  const entries = useSyncExternalStore(store.subscribe, store.snapshot, () => [] as readonly PortalEntry[]);
  return (
    <Fragment>
      {entries.map((entry) => createPortal(entry.element, entry.container, entry.key))}
    </Fragment>
  );
};

export interface ReactBlockViewProps<A extends AttrTypes> {
  readonly attrs: AttrValues<A>;
  readonly editable: boolean;
  readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void;
}

export interface ReactBlockViewOptions<A extends AttrTypes> {
  readonly portals: PortalStore;
  readonly tag?: keyof HTMLElementTagNameMap | undefined;
  readonly className?: string | undefined;
  /** When true (default), creates an editable text container alongside the React chrome. */
  readonly editableText?: boolean | undefined;
  readonly fromHtml?: Block<A>["fromHtml"];
}

let portalSeq = 0;

/**
 * Wraps a React component as a standard Zettel block `View`. The React component renders inside a
 * `contentEditable="false"` chrome container via React Portal, keeping Zettel's editable text
 * container and `toHtml` output clean.
 */
export const reactBlockView = <A extends AttrTypes>(
  definition: BlockDef<A>,
  Component: ComponentType<ReactBlockViewProps<A>>,
  opts: ReactBlockViewOptions<A>,
): Block<A> => {
  const draw: NonNullable<Block<A>["view"]> = (attrs, ctx) => {
    const host = document.createElement(opts.tag ?? "div");
    if (opts.className !== undefined) host.className = opts.className;
    if (!ctx.editable) return host;

    const chrome = document.createElement("div");
    chrome.setAttribute("contenteditable", "false");
    chrome.dataset["zReactChrome"] = "true";
    host.append(chrome);

    if (opts.editableText !== false) {
      const textEl = document.createElement("div");
      textEl.dataset["zReactText"] = "true";
      host.append(textEl);
      ctx.text(textEl);
    }

    const key = `rb-${++portalSeq}`;
    opts.portals.mount(
      key,
      chrome,
      <Component attrs={attrs} editable={ctx.editable} setAttr={ctx.setAttr} />,
    );
    return host;
  };
  return opts.fromHtml === undefined ? view(definition, draw) : view(definition, draw, { fromHtml: opts.fromHtml });
};

export interface ReactIslandViewProps<A extends AttrTypes, P extends AttrTypes> {
  readonly props: AttrValues<P>;
  readonly attrs: AttrValues<A>;
  readonly editable: boolean;
  readonly setAttr: <K extends keyof A & string>(name: K, value: AttrValue<A[K]>) => void;
  /** Ref callback that places Zettel's pre-painted editable slot `slotId` inside a JSX element. */
  readonly slot: (slotId: string) => (el: HTMLElement | null) => void;
}

export interface ReactIslandViewOptions<A extends AttrTypes, P extends AttrTypes> {
  readonly portals: PortalStore;
  readonly tag?: keyof HTMLElementTagNameMap | undefined;
  readonly className?: string | undefined;
  /** Slot ids this island renders (pre-painted synchronously during draw, placed via `slot(id)`). */
  readonly slots?: readonly string[] | undefined;
  readonly fromHtml?: Island<A, P>["fromHtml"];
}

/**
 * Wraps a React component as a standard Zettel island `View`. Declare editable slot ids in
 * `opts.slots` and pass `slot("name")` as a JSX `ref` inside `Component` to place Zettel's
 * recursive editable island slots anywhere in your React UI.
 */
export const reactIslandView = <A extends AttrTypes, P extends AttrTypes>(
  definition: IslandDef<A, P>,
  Component: ComponentType<ReactIslandViewProps<A, P>>,
  opts: ReactIslandViewOptions<A, P>,
): Island<A, P> => {
  const draw: Island<A, P>["view"] = (node, ctx) => {
    const host = document.createElement(opts.tag ?? "div");
    if (opts.className !== undefined) host.className = opts.className;

    // Pre-paint declared slots synchronously during draw (per `IslandRenderCtx.slot` contract).
    const paintedSlots = new Map<string, HTMLElement>();
    for (const slotId of opts.slots ?? Object.keys(node.slots)) {
      const slotEl = document.createElement("div");
      slotEl.dataset["zReactSlot"] = slotId;
      paintedSlots.set(slotId, ctx.slot(slotId, slotEl));
    }

    if (!ctx.editable) {
      for (const el of paintedSlots.values()) host.append(el);
      return host;
    }

    const slotRef = (slotId: string) => (placeholder: HTMLElement | null): void => {
      if (placeholder === null) return;
      const painted = paintedSlots.get(slotId);
      if (painted !== undefined && painted.parentNode !== placeholder) {
        placeholder.replaceChildren(painted);
      }
    };

    const key = `ri-${++portalSeq}`;
    opts.portals.mount(
      key,
      host,
      <Component
        props={node.props}
        attrs={node.attrs}
        editable={ctx.editable}
        setAttr={ctx.setAttr}
        slot={slotRef}
      />,
    );
    return host;
  };
  return opts.fromHtml === undefined ? view(definition, draw) : view(definition, draw, { fromHtml: opts.fromHtml });
};
