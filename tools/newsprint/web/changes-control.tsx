/** @jsxImportSource preact */
// tools/newsprint/web/changes-control.tsx
//
// The masthead glyph that opens the Changes pane, and the one dot that says the record has
// moved since this reader last looked.
//
// ONE ELEMENT OWNS ALL THREE OF `aria-pressed`, `aria-label` AND `title`, in one paint. That is
// the whole reason this is a component rather than three `setAttribute` calls at the call site:
// a control whose announced action can drift from its visual state is a control that lies to
// exactly the readers who cannot see it. The deleted `scrub-control.tsx` was built the same way
// and this is deliberately its shape.
//
// The unseen dot is a `data-` attribute, not a second element: the CSS draws it as a
// pseudo-element on the button (`#changes-open[data-unseen]::after`), so there is no extra node
// for assistive technology to land on -- the fact rides in the label instead, where it is read
// out as part of the action.
import { render } from "preact";

export interface ChangesControl {
  setState(opts: { readonly open: boolean; readonly unseen: boolean }): void;
  onToggle(action: () => void): void;
}

export const createChangesControl = (host: HTMLElement): ChangesControl => {
  let open = false;
  let unseen = false;
  let toggle = (): void => {};
  const paint = (): void => {
    const label = open ? "Close changes" : "Changes — what happened to this document";
    render(<button
      type="button"
      id="changes-open"
      aria-pressed={open}
      aria-label={unseen ? `${label} (unseen changes)` : label}
      title={label}
      {...(unseen ? { "data-unseen": "" } : {})}
      onClick={() => toggle()}
    ><span aria-hidden="true">≡</span></button>, host);
  };
  paint();
  return {
    setState(next) { open = next.open; unseen = next.unseen; paint(); },
    onToggle(action) { toggle = action; paint(); },
  };
};
