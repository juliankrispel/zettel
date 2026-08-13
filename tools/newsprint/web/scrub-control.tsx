import { render } from "preact";

export interface ScrubControl {
  setActive(active: boolean): void;
  onToggle(action: () => void): void;
  destroy(): void;
}

export const createScrubControl = (host: HTMLElement): ScrubControl => {
  let active = false;
  let toggle = (): void => {};
  const paint = (): void => {
    const label = active
      ? "Return to now — leave the time machine"
      : "Time machine — read the record as it was";
    render(<button
      type="button"
      id="scrub-open"
      data-scrub-open
      aria-pressed={active}
      aria-label={label}
      title={label}
      onClick={() => toggle()}
    ><span aria-hidden="true">↺</span></button>, host);
  };
  paint();
  return {
    setActive(next) {
      active = next;
      paint();
    },
    onToggle(action) {
      toggle = action;
      paint();
    },
    destroy() {
      render(null, host);
    },
  };
};
