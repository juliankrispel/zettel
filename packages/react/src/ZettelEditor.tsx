import { Fragment, useEffect, useRef, type HTMLAttributes, type ReactElement } from "react";
import type { Editor } from "@zettel/editor";
import { ZettelPortals, type PortalStore } from "./portals.tsx";

export interface ZettelEditorProps extends Omit<HTMLAttributes<HTMLDivElement>, "children"> {
  readonly editor: Editor;
  /** Optional `PortalStore` whose React block/island views should render inside this tree. */
  readonly portals?: PortalStore | undefined;
}

/**
 * Mounts a Zettel `Editor` into a `<div>` with `white-space: pre-wrap` and tears down only the DOM
 * mount on unmount (StrictMode-safe). Renders `<ZettelPortals />` alongside when `portals` is given.
 */
export const ZettelEditor = ({ editor, portals, style, ...rest }: ZettelEditorProps): ReactElement => {
  const hostRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = hostRef.current;
    if (el === null) return;
    editor.mount(el);
    portals?.prune();
    const stop = portals ? editor.subscribe(() => portals.prune()) : undefined;
    return () => {
      stop?.();
      editor.unmount();
      portals?.prune();
    };
  }, [editor, portals]);

  return (
    <Fragment>
      <div ref={hostRef} style={{ whiteSpace: "pre-wrap", ...style }} {...rest} />
      {portals !== undefined ? <ZettelPortals store={portals} /> : null}
    </Fragment>
  );
};
