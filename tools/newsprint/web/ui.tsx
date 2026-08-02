/** @jsxImportSource preact */
import { type ComponentChildren, type JSX } from "preact";
import { useMemo } from "preact/hooks";

let nextTooltipId = 0;

const useTooltipId = (): string =>
  useMemo(() => `newsprint-tooltip-${++nextTooltipId}`, []);

export interface TooltipProps {
  readonly label: string;
  readonly children: (props: {
    readonly "aria-describedby": string;
    readonly title: string;
  }) => ComponentChildren;
}

export const Tooltip = ({ label, children }: TooltipProps) => {
  const id = useTooltipId();
  return (
    <span className="ui-tooltip-root">
      {children({ "aria-describedby": id, title: label })}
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
