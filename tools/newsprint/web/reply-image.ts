/** Resource errors do not bubble; both reply readers install this on the capture phase. */
export const replyImageError = (event: Event): void => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement)) return;
  const notice = image.parentElement?.querySelector<HTMLElement>(".reply-image-error");
  if (notice === null || notice === undefined) return;
  image.hidden = true;
  image.dataset["assetFailed"] = "true";
  image.onload = () => { image.hidden = false; delete image.dataset["assetFailed"]; notice.hidden = true; };
  notice.hidden = false;
  notice.setAttribute("role", "alert");
};

/** Retry only failed record images; successful images and the editor document stay untouched. */
export const retryAssetImages = (root: ParentNode, path?: string): void => {
  if (path !== undefined && !/^assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)$/.test(path)) return;
  for (const image of root.querySelectorAll<HTMLImageElement>('img[data-asset-failed="true"]')) {
    const url = new URL(image.src);
    if (!/\/assets\/[a-f0-9]{64}\.(?:png|jpg|gif|webp)$/.test(url.pathname)
      || (path !== undefined && !url.pathname.endsWith(`/${path}`))) continue;
    url.searchParams.set("ready", String(Date.now()));
    image.src = url.href;
  }
};
