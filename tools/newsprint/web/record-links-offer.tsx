/** @jsxImportSource preact */
// tools/newsprint/web/record-links-offer.tsx
//
// THE OFFER OFFERS; IT NEVER CREATES. Birth is a deliberate act -- a click that silently minted
// a record would turn a typo into a permanent directory. This surface never writes anything: it
// names the record a dangling `[[name]]` link would make, and if the reader wants it, it shows
// the exact `zettel init` command to run themselves. No write path from the browser exists yet
// (the butler serves reads only -- see serve.ts), so "confirm" cannot mean "create"; it means
// "tell me how". Dismissing at any point -- before or after that reveal -- leaves nothing
// behind: no record, no state, no leftover DOM once the host is cleared.
//
// State is kept in the PRESENTER's closure, not a Preact hook, the same split
// image-upload-ui.ts/image-upload-view.tsx already use: `OfferBanner` below is a pure function
// of its props, so a test (or a future caller) can assert on a rendered state directly instead
// of waiting out a hook's own re-render schedule.
import { h, render } from "preact";

export interface RecordLinkOffer {
  readonly name: string;
  // No source exists for this yet: the browser cannot stat the filesystem, and no route reports
  // it (see record-links-adapter.ts's own `offerCreate` call, which always passes `null`).
  // `null` renders the offer WITHOUT the same-named-file sentence, rather than inventing one --
  // a wrong sentence here corrects a belief nobody was wrong about yet, which is worse than
  // saying nothing.
  readonly sameNamedFile: string | null;
}

/** What a reader would type. `.zettel` is the suffix every record on this shelf carries. */
export const initCommandFor = (name: string): string => `zettel init ${name}.zettel`;

const OfferBanner = ({ offer, revealed, onReveal, onDismiss }: {
  readonly offer: RecordLinkOffer;
  readonly revealed: boolean;
  readonly onReveal: () => void;
  readonly onDismiss: () => void;
}) => (
  <div className="record-link-offer">
    <p className="record-link-offer-text">
      No record named <strong>{offer.name}</strong> exists yet.{" "}
      {offer.sameNamedFile !== null && (
        <>
          <code>{offer.sameNamedFile}</code> exists here; creating <code>{offer.name}.zettel</code>{" "}
          is a new record, not an import.{" "}
        </>
      )}
      {!revealed && "Nothing is created by this page."}
    </p>
    {revealed && (
      <p className="record-link-offer-command">
        Run this in a terminal: <code>{initCommandFor(offer.name)}</code>
      </p>
    )}
    <div className="record-link-offer-actions">
      {!revealed && (
        <button type="button" onClick={onReveal}>
          Show the command to create it
        </button>
      )}
      <button type="button" onClick={onDismiss}>
        Dismiss
      </button>
    </div>
  </div>
);

/**
 * Mounted once, over the host `index.html` reserves outside `#editor`
 * (`#record-link-offer`). `show` replaces whatever offer is currently displayed -- there is one
 * offer surface, not a stack of them, which is why a second dangling click while the banner is
 * open simply retargets it rather than piling up.
 */
export const createRecordLinkOfferPresenter = (host: HTMLElement): {
  show(offer: RecordLinkOffer): void;
  dismiss(): void;
} => {
  let current: RecordLinkOffer | null = null;
  let revealed = false;

  const paint = (): void => {
    if (current === null) {
      render(null, host);
      host.hidden = true;
      return;
    }
    host.hidden = false;
    render(
      h(OfferBanner, {
        offer: current,
        revealed,
        onReveal: () => {
          revealed = true;
          paint();
        },
        onDismiss: () => {
          current = null;
          revealed = false;
          paint();
        },
      }),
      host,
    );
  };

  return {
    show(offer) {
      current = offer;
      revealed = false;
      paint();
    },
    dismiss() {
      current = null;
      revealed = false;
      paint();
    },
  };
};
