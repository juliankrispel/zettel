// WKWebView runs this before parsing: <html> may not exist yet.
(() => {
  if (location.protocol !== "http:" || location.hostname !== "127.0.0.1") return;
  const mark = () => { document.documentElement.dataset.host = "desktop"; };
  if (document.documentElement) mark();
  else {
    const observer = new MutationObserver(() => {
      if (!document.documentElement) return;
      mark();
      observer.disconnect();
    });
    observer.observe(document, { childList: true });
  }
})();
