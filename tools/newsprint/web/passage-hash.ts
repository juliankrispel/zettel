export type PassageHashArrivalSource = "hash" | "in-page-link";

export type PassageHashCoordinator = {
  start(): void;
  followLink(handle: string): void;
  destroy(): void;
};

type PassageHashCoordinatorOptions = {
  browser: Window;
  arrive(handle: string, source: PassageHashArrivalSource): void;
  restore(handle: string): void;
};

const decodedHandle = (browser: Window): string | null => {
  const fragment = browser.location.hash.slice(1);
  if (!fragment) return null;
  try {
    return decodeURIComponent(fragment);
  } catch {
    return null;
  }
};

export const createPassageHashCoordinator = (
  options: PassageHashCoordinatorOptions,
): PassageHashCoordinator => {
  let started = false;
  let suppressedHashChange: string | null = null;
  const onHashChange = (): void => {
    const handle = decodedHandle(options.browser);
    if (handle === suppressedHashChange) {
      suppressedHashChange = null;
      return;
    }
    suppressedHashChange = null;
    if (handle !== null) options.arrive(handle, "hash");
  };
  const onPopState = (): void => {
    const handle = decodedHandle(options.browser);
    suppressedHashChange = handle;
    if (handle !== null) options.restore(handle);
  };

  return {
    start() {
      if (started) return;
      started = true;
      options.browser.addEventListener("hashchange", onHashChange);
      options.browser.addEventListener("popstate", onPopState);
      const handle = decodedHandle(options.browser);
      if (handle !== null) options.arrive(handle, "hash");
    },
    followLink(handle) {
      // pushState updates history without dispatching hashchange or invoking the browser's
      // competing fragment scroll. The controlled arrival below owns that one movement.
      suppressedHashChange = null;
      const url = new URL(options.browser.location.href);
      url.hash = handle;
      options.browser.history.pushState(null, "", url);
      options.arrive(handle, "in-page-link");
    },
    destroy() {
      options.browser.removeEventListener("hashchange", onHashChange);
      options.browser.removeEventListener("popstate", onPopState);
      suppressedHashChange = null;
      started = false;
    },
  };
};
