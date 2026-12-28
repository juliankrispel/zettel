import { useEffect, useRef, useSyncExternalStore } from "react";
import {
  createEditor,
  type DecorationSource, type Editor, type EditorOptions, type Rect,
} from "@zettel/editor";

/** Shallow object equality for `useEditorState` object selectors (e.g. toolbar mark flags). */
export const shallowEqual = <T>(a: T, b: T): boolean => {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || a === null || typeof b !== "object" || b === null) return false;
  const ka = Object.keys(a as Record<string, unknown>);
  const kb = Object.keys(b as Record<string, unknown>);
  if (ka.length !== kb.length) return false;
  for (const k of ka) {
    if (!Object.prototype.hasOwnProperty.call(b, k)) return false;
    if (!Object.is((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k])) return false;
  }
  return true;
};

const rectEqual = (a: Rect | null, b: Rect | null): boolean =>
  a === b || (
    a !== null && b !== null &&
    a.left === b.left && a.top === b.top &&
    a.right === b.right && a.bottom === b.bottom &&
    a.width === b.width && a.height === b.height
  );

/**
 * Creates and owns a stable Zettel `Editor` instance for the lifetime of the component.
 * Safe under React 18/19 StrictMode double-invoked effects: destroys extension `setup` hooks
 * only on true unmount, never on StrictMode's simulated unmount/remount.
 */
export const useZettelEditor = (
  options?: EditorOptions | (() => EditorOptions),
): Editor => {
  const editorRef = useRef<Editor | null>(null);
  if (editorRef.current === null) {
    const resolved = typeof options === "function" ? options() : options;
    editorRef.current = createEditor(resolved);
  }
  const activeRef = useRef(false);
  useEffect(() => {
    activeRef.current = true;
    const editor = editorRef.current!;
    return () => {
      activeRef.current = false;
      queueMicrotask(() => {
        if (!activeRef.current) editor.destroy();
      });
    };
  }, []);
  return editorRef.current;
};

/**
 * Subscribes to a derived slice of `editor` (document and selection changes), re-rendering only
 * when `equals(prev, next)` is false (defaults to `Object.is`; pass `shallowEqual` for objects).
 */
export const useEditorState = <T>(
  editor: Editor,
  selector: (editor: Editor) => T,
  equals: (a: T, b: T) => boolean = Object.is,
): T => {
  const selectorRef = useRef(selector);
  selectorRef.current = selector;
  const equalsRef = useRef(equals);
  equalsRef.current = equals;

  const cacheRef = useRef<{ readonly editor: Editor; hasValue: boolean; value: T }>({
    editor,
    hasValue: false,
    value: undefined as T,
  });
  if (cacheRef.current.editor !== editor) {
    cacheRef.current = { editor, hasValue: false, value: undefined as T };
  }

  const subscribe = (onStoreChange: () => void): (() => void) => {
    const stopDoc = editor.subscribe(onStoreChange);
    const stopSel = editor.onSelectionChange(onStoreChange);
    return () => {
      stopDoc();
      stopSel();
    };
  };

  const getSnapshot = (): T => {
    const next = selectorRef.current(editor);
    const cache = cacheRef.current;
    if (cache.hasValue && equalsRef.current(cache.value, next)) return cache.value;
    cache.hasValue = true;
    cache.value = next;
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
};

/**
 * Returns the live viewport-relative `Rect` of `editor`'s selection (or `null` when unmounted or
 * blurred), updating on document edits, selection moves, scroll, and resize — without re-rendering
 * when the rect coordinates are unchanged.
 */
export const useSelectionRect = (editor: Editor): Rect | null => {
  const lastRef = useRef<Rect | null>(null);

  const subscribe = (onStoreChange: () => void): (() => void) => {
    const stopDoc = editor.subscribe(onStoreChange);
    const stopSel = editor.onSelectionChange(onStoreChange);
    const hasWindow = typeof window !== "undefined";
    if (hasWindow) {
      window.addEventListener("resize", onStoreChange);
      window.addEventListener("scroll", onStoreChange, true);
    }
    return () => {
      stopDoc();
      stopSel();
      if (hasWindow) {
        window.removeEventListener("resize", onStoreChange);
        window.removeEventListener("scroll", onStoreChange, true);
      }
    };
  };

  const getSnapshot = (): Rect | null => {
    const next = editor.selectionRect();
    if (rectEqual(lastRef.current, next)) return lastRef.current;
    lastRef.current = next;
    return next;
  };

  return useSyncExternalStore(subscribe, getSnapshot, () => null);
};

/**
 * Declaratively attaches a `DecorationSource` to `editor` for the lifetime of the component,
 * refreshing the view whenever `deps` change and removing the source on unmount.
 */
export const useDecorations = (
  editor: Editor,
  source: DecorationSource,
  deps: readonly unknown[] = [],
): void => {
  const sourceRef = useRef(source);
  sourceRef.current = source;

  useEffect(() => {
    return editor.addDecorations((doc) => sourceRef.current(doc));
  }, [editor]);

  const firstRef = useRef(true);
  useEffect(() => {
    if (firstRef.current) {
      firstRef.current = false;
      return;
    }
    editor.refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, ...deps]);
};
