// Evaluated by Rust with the page URL captured before draining. A navigation invalidates it.
(expectedUrl) => {
  if (location.href !== expectedUrl || document.body.inert) return false;
  const detail = {ready: false};
  const allowed = dispatchEvent(new CustomEvent('colophon:prepare-rename', {detail, cancelable: true}));
  const ready = detail.ready && allowed;
  document.body.inert = ready;
  if (ready) document.documentElement.dataset.colophonUpdating = 'true';
  if (!ready && detail.unsentReply) return 'unsent-reply';
  return ready;
}
