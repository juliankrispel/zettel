// tools/newsprint/web/backlinks-foot.ts
//
// The imperative half of "Referenced by" — paired with backlinks-view.tsx the same way
// image-upload-ui.ts pairs with image-upload-view.tsx: the view stays a pure function of
// props, and this is where a `Promise`'s outcome becomes a paint.
//
// Pulled out of main.ts (rather than left inline) for the reason boot.ts's own doc comment
// gives for `mountConversation`: main.ts runs `fetch`/`EventSource`/`location.search` at
// module top level and cannot be imported by a test, so anything that only exists there is
// ungated by construction. The one property this task's brief calls out by name -- a failed
// fetch must not render the same empty foot a genuinely uncited record does -- needs an
// importable unit to pin it against, or nothing but a live browser ever proves it.
import { h, render } from "preact";
import { BacklinksFoot, type BacklinkRow } from "./backlinks-view.tsx";

export interface BacklinksFootPresenter {
  /**
   * `rows === null` means the fetch failed -- refused, not a substitute for "zero". It never
   * calls Preact's `render`; the host is left exactly as its caller last left it, and
   * `data-backlinks="error"` marks the refusal. Any real answer (even `[]`) DOES render --
   * `BacklinksFoot` itself already renders nothing for an empty array, but a live Preact root is
   * mounted over the host either way, marked `data-backlinks="ok"`. Both cases can look
   * identical on screen (both are visually empty); the dataset marker is what keeps "nothing to
   * say" and "could not ask" two different, inspectable facts even where they paint the same
   * nothing.
   */
  render(rows: readonly BacklinkRow[] | null): void;
}

/**
 * @param search this page's own `location.search`, carried onto every row's href.
 *
 * THE SEAT TRAVELS OR THE LINK IS A DEAD END — the same sentence documents-pane.tsx's `Row`
 * carries, and for the same reason: this surface refuses a seatless URL outright, so a backlink
 * that drops `?as=` hands the reader a page that looks like navigation and then declines to be an
 * editor. Taken as a parameter rather than read from `location` here so this module stays
 * importable by a test (main.ts is not, which is why this file exists at all).
 */
export const createBacklinksFootPresenter = (host: HTMLElement, search: string): BacklinksFootPresenter => ({
  render(rows) {
    if (rows === null) {
      host.dataset["backlinks"] = "error";
      return;
    }
    host.dataset["backlinks"] = "ok";
    render(h(BacklinksFoot, { backlinks: rows, search }), host);
  },
});
