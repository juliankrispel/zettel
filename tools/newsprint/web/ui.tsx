/** @jsxImportSource preact */
import { type ComponentChildren, type JSX } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";

/**
 * WHERE A TOOLTIP GOES, measured rather than declared.
 *
 * This used to be a fixed "above, centred", and the app grew places where that is wrong: the
 * masthead IS the top edge, so every one of its tooltips opened off-screen and was clipped to a
 * sliver -- on a header whose controls are glyphs, which are the one thing that needs naming.
 * Controls in the last quarter of a wide window overhang the right edge too: measured at 1920px,
 * a right edge of 2024.
 *
 * THE FIRST FIX WAS A LIST OF PLACES -- `header#masthead`, `#pane-buttons`, the pane's sticky
 * header, the local controls -- and that is the same mistake one level up: every new control in a
 * new place needs another rule, and the one you forget is the one a reader hovers. A component
 * that can be put anywhere has to work out its own edges.
 *
 * PURE, and separately tested, for the reason `placeToolbar` is: jsdom does no layout, so the
 * only way to gate this exhaustively is to hand it rectangles. The component measures and applies;
 * the arithmetic lives here where every case can be named.
 */
export type TooltipSide = "above" | "below";
/** `center` on its control, or aligned to the control's near edge when centring would overhang. */
export type TooltipAlign = "center" | "start" | "end";

export interface TooltipPlacement {
  readonly side: TooltipSide;
  readonly align: TooltipAlign;
}

/** How close to the window edge a tooltip may come before it is considered to be against it. */
const TOOLTIP_MARGIN = 4;

export const placeTooltip = (
  anchor: { readonly top: number; readonly bottom: number; readonly left: number; readonly width: number },
  tip: { readonly width: number; readonly height: number },
  viewport: { readonly width: number; readonly height: number },
  gap = 6,
): TooltipPlacement => {
  // ABOVE unless there is not room, which is the reading order a pointer expects: the label
  // appears between you and the control you are pointing at, not under your cursor.
  const fitsAbove = anchor.top - gap - tip.height >= TOOLTIP_MARGIN;
  const fitsBelow = anchor.bottom + gap + tip.height <= viewport.height - TOOLTIP_MARGIN;
  // When NEITHER fits -- a control in a viewport shorter than its own tooltip -- prefer the side
  // with more room rather than defaulting, so the label is clipped at one end instead of whole.
  const side: TooltipSide = fitsAbove ? "above"
    : fitsBelow ? "below"
    : anchor.top > viewport.height - anchor.bottom ? "above" : "below";

  const centre = anchor.left + anchor.width / 2;
  const half = tip.width / 2;
  const align: TooltipAlign = centre - half < TOOLTIP_MARGIN ? "start"
    : centre + half > viewport.width - TOOLTIP_MARGIN ? "end"
    : "center";
  return { side, align };
};

let nextTooltipId = 0;

const useTooltipId = (): string =>
  useMemo(() => `newsprint-tooltip-${++nextTooltipId}`, []);

export interface TooltipProps {
  readonly label: string;
  readonly children: (props: {
    readonly "aria-describedby": string;
  }) => ComponentChildren;
}

export const Tooltip = ({ label, children }: TooltipProps) => {
  const id = useTooltipId();
  const [visible, setVisible] = useState(false);
  const [placement, setPlacement] = useState<TooltipPlacement>({ side: "above", align: "center" });
  const root = useRef<HTMLSpanElement>(null);

  // MEASURED WHEN IT IS SHOWN, not once at mount: the same control can be near an edge or not
  // depending on the window, the pane widths, and whether the reader has scrolled. `opacity: 0`
  // rather than `display: none` is what makes this possible -- the tooltip has a box to measure
  // before anyone can see it.
  useLayoutEffect(() => {
    if (!visible || root.current === null) return;
    const win = root.current.ownerDocument.defaultView;
    if (win === null) return;
    let frame = 0;
    const measure = (): void => {
      const node = root.current;
      const tip = node?.querySelector<HTMLElement>(".ui-tooltip");
      if (node === null || node === undefined || tip === null || tip === undefined) return;
      const box = tip.getBoundingClientRect();
      // A ZERO BOX IS NOT A MEASUREMENT, and taking it as one is how this failed the first time:
      // the label is drawn by a `content: attr(data-label)` pseudo-element, and on the very first
      // show that content is not laid out yet, so the tooltip measures 0x0. Fed to `placeTooltip`
      // a zero height always fits above -- `16.25 - 6 - 0` clears the margin -- so every masthead
      // tooltip decided "above", stuck there (the effect does not re-run), and clipped off the
      // top of the window. Exactly the bug the measuring was added to fix, reintroduced by
      // trusting the first number that came back.
      if (box.height === 0 || box.width === 0) {
        frame = win.requestAnimationFrame(measure);
        return;
      }
      setPlacement(placeTooltip(
        node.getBoundingClientRect(),
        box,
        { width: win.innerWidth, height: win.innerHeight },
      ));
    };
    measure();
    return () => { if (frame !== 0) win.cancelAnimationFrame(frame); };
  }, [visible, label]);

  useEffect(() => {
    if (typeof window === "undefined" || typeof document === "undefined") return;

    const hide = (): void => setVisible(false);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === "Escape") hide();
    };

    window.addEventListener("blur", hide);
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", hide);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("blur", hide);
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", hide);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, []);

  return (
    <span
      ref={root}
      className={`ui-tooltip-root${visible ? " is-visible" : ""}`}
      data-tooltip-side={placement.side}
      data-tooltip-align={placement.align}
      onPointerEnter={() => setVisible(true)}
      onPointerLeave={() => setVisible(false)}
      onFocusIn={() => setVisible(true)}
      onFocusOut={() => setVisible(false)}
      onClick={() => setVisible(false)}
    >
      {children({ "aria-describedby": id })}
      <span id={id} role="tooltip" className="ui-tooltip" aria-label={label} data-label={label} />
    </span>
  );
};

export interface ButtonProps extends Omit<JSX.ButtonHTMLAttributes<HTMLButtonElement>, "type"> {
  readonly type?: "button" | "submit" | "reset";
  readonly tooltip?: string;
}

export const Button = ({ type = "button", tooltip, ...props }: ButtonProps) => {
  const button = (extra: Partial<JSX.ButtonHTMLAttributes<HTMLButtonElement>> = {}) => (
    <button type={type} {...props} {...extra} />
  );

  return tooltip === undefined ? button() : (
    <Tooltip label={tooltip}>
      {(tooltipProps) => button(tooltipProps)}
    </Tooltip>
  );
};
