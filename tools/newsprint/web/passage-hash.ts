export type PassageHashArrivalSource = "hash" | "in-page-link";

export type PassageHashCoordinator = {
  start(): void;
  followLink(handle: string): void;
  destroy(): void;
  suppressNextHashChange(handle: string | null): void;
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

  // THIS FILE DOES NOT OWN `popstate`. A popped state can cross a RECORD boundary, and the
  // arbitration it needs -- is this fragment for the record that is mounted right now? -- is a
  // question only the navigator can answer: passage handles are `offset.agent-b64` and the same
  // string can be live in two records, so restoring on a bare popstate scrolls the wrong paragraph
  // and does it convincingly. `main.ts`'s navigator owns the stack and calls `restore` itself once
  // it knows the fragment belongs here. What is left here is what this file can answer alone:
  // `hashchange`, and `followLink` for movement inside one record.

  return {
    start() {
      if (started) return;
      started = true;
      options.browser.addEventListener("hashchange", onHashChange);
      const handle = decodedHandle(options.browser);
      if (handle !== null) options.arrive(handle, "hash");
    },
    followLink(handle) {
      // pushState updates history without dispatching hashchange or invoking the browser's
      // competing fragment scroll. The controlled arrival below owns that one movement.
      suppressedHashChange = null;
      const url = new URL(options.browser.location.href);
      url.hash = handle;
      // CARRY THE STATE FORWARD, NEVER `null` (ruling R10). The navigator decides on `popstate`
      // whether a popped fragment belongs to the record on screen, and it reads `state.record` to
      // do it. An entry pushed here with `null` state is one this page cannot attribute: a Back
      // onto it, after a record swap, would restore THIS record's fragment into whatever is
      // mounted by then -- and passage handles resolve against any record, so it would look right.
      // Movement inside one record does not change which record it is, so the state is unchanged.
      options.browser.history.pushState(options.browser.history.state, "", url);
      options.arrive(handle, "in-page-link");
    },
    destroy() {
      options.browser.removeEventListener("hashchange", onHashChange);
      suppressedHashChange = null;
      started = false;
    },
    suppressNextHashChange(handle) {
      /**
       * ARM THE SUPPRESSION WITHOUT OWNING THE DECISION. A history traversal to a same-document entry
       * with a different fragment fires BOTH `popstate` and `hashchange`. This file no longer hears
       * the first -- the navigator does, because only it knows which record is mounted -- but the
       * second still arrives here, and without this it would be read as a fresh arrival and acted on
       * twice. The navigator calls this when it takes a popstate, which is the whole protocol between
       * the two owners.
       */
      suppressedHashChange = handle;
    },
  };
};
