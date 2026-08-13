import { render } from "preact";

export interface StatusNotice {
  readonly label: string;
  readonly detail: string;
}

export const renderStatusNotice = (host: HTMLElement, notice: StatusNotice | null): void => {
  render(notice === null ? null : <><strong>{notice.label}</strong>{` — ${notice.detail}`}</>, host);
  host.hidden = notice === null;
};

export const renderStatusText = (host: HTMLElement, text: string): void => {
  render(<>{text}</>, host);
};
