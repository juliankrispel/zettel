/** @jsxImportSource preact */
// tools/newsprint/web/record-links-offer.tsx
//
// THE OFFER OFFERS; IT NEVER CREATES BY ITSELF. Birth is a deliberate act -- merely reading or
// clicking a dangling `[[name]]` must not turn a typo into a permanent directory. The legacy page
// has no browser write door and reveals the exact `zettel init` command. The default shell supplies
// its existing birth callback, so there the explicit Create record button is the write. The view
// owns neither transport nor navigation; it awaits the callback and reports its refusal.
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

const OfferBanner = ({ offer, revealed, creating, error, canCreate, onReveal, onCreate, onDismiss }: {
  readonly offer: RecordLinkOffer;
  readonly revealed: boolean;
  readonly creating: boolean;
  readonly error: string | null;
  readonly canCreate: boolean;
  readonly onReveal: () => void;
  readonly onCreate: () => void;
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
      {!canCreate && !revealed && "Nothing is created by this page."}
      {canCreate && "Nothing is created until you choose Create record."}
    </p>
    {revealed && (
      <p className="record-link-offer-command">
        Run this in a terminal: <code>{initCommandFor(offer.name)}</code>
      </p>
    )}
    {error === null ? null : <p className="record-link-offer-error" role="alert">{error}</p>}
    <div className="record-link-offer-actions">
      {canCreate ? (
        <button type="button" disabled={creating} onClick={onCreate}>
          {creating ? "Creating record…" : "Create record"}
        </button>
      ) : !revealed && (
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
export const createRecordLinkOfferPresenter = (host: HTMLElement, options: {
  readonly create?: (offer: RecordLinkOffer) => Promise<void>;
} = {}): {
  show(offer: RecordLinkOffer): void;
  dismiss(): void;
} => {
  let current: RecordLinkOffer | null = null;
  let revealed = false;
  let creating = false;
  let error: string | null = null;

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
        creating,
        error,
        canCreate: options.create !== undefined,
        onReveal: () => {
          revealed = true;
          paint();
        },
        onCreate: () => {
          if (current === null || creating || options.create === undefined) return;
          const offered = current;
          creating = true;
          error = null;
          paint();
          void options.create(offered).then(() => {
            if (current !== offered) return;
            current = null;
            creating = false;
            paint();
          }).catch((reason: unknown) => {
            if (current !== offered) return;
            creating = false;
            error = reason instanceof Error ? reason.message : String(reason);
            paint();
          });
        },
        onDismiss: () => {
          current = null;
          revealed = false;
          creating = false;
          error = null;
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
      creating = false;
      error = null;
      paint();
    },
    dismiss() {
      current = null;
      revealed = false;
      creating = false;
      error = null;
      paint();
    },
  };
};
