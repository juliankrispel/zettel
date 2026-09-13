/** Non-text loading feedback, with the operation named for assistive technology. */
export const renderLoading = (host: HTMLElement, label: string): void => {
  const indicator = host.ownerDocument.createElement("span");
  indicator.className = "zoom-loading";
  indicator.setAttribute("role", "status");
  indicator.setAttribute("aria-label", label);
  host.replaceChildren(indicator);
};
