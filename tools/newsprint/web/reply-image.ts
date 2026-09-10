/** Resource errors do not bubble; both reply readers install this on the capture phase. */
export const replyImageError = (event: Event): void => {
  const image = event.target;
  if (!(image instanceof HTMLImageElement)) return;
  const notice = image.parentElement?.querySelector<HTMLElement>(".reply-image-error");
  if (notice === null || notice === undefined) return;
  image.hidden = true;
  image.remove();
  notice.hidden = false;
  notice.setAttribute("role", "alert");
};
