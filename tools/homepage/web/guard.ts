// Wrap a record-mutating handler so a throw NEVER unmounts the surface (Landing 1: guard the
// failure class, not the demolished original). Replaces the `void (async …)()` pattern in
// main.ts, whose swallowed rejection + half-cleared re-render is exactly what blanked the page.
export const guard = (work: () => Promise<void>, onError: (e: unknown) => void): void => {
  // Promise.resolve().then wraps BOTH a synchronous throw in `work` and an async rejection into
  // one rejection path, so a single .catch surfaces every failure mode.
  void Promise.resolve().then(work).catch(onError);
};
