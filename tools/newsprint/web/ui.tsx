/** @jsxImportSource preact */
import { type ComponentChildren, type JSX } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";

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
      className={`ui-tooltip-root${visible ? " is-visible" : ""}`}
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
