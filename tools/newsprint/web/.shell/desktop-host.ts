/** The native app supplies data-host before the page mounts; browsers have no desktop chrome. */
export const mountDesktopTitlebar = (topbar: HTMLElement, sidebar: HTMLElement): void => {
  const doc = topbar.ownerDocument;
  if (doc.documentElement.dataset["host"] !== "desktop") return;
  // Tauri's deep regions exclude buttons, links and other interactive descendants.
  topbar.setAttribute("data-tauri-drag-region", "deep");
  const band = doc.createElement("div");
  band.className = "zoom-sidebar-titlebar";
  band.setAttribute("data-tauri-drag-region", "deep");
  sidebar.prepend(band);
};
