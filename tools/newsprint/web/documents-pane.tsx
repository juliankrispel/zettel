/** @jsxImportSource preact */
// tools/newsprint/web/documents-pane.tsx
//
// THE LEFT PANE'S DOCUMENT LIST: every document this server holds, one row each, the one you are
// reading marked.
//
// EVERY ROW THAT NAVIGATES IS AN ANCHOR WITH A REAL `href`, and that is the only rule here worth
// arguing about. The masthead's `#shelf-link` makes the strong form of the case -- a navigation
// affordance that stops working when the bundle fails is the one you needed most at that moment --
// and this list cannot make that claim, because the bundle is what draws it. The weaker form is
// still decisive: a `<button onClick={() => location.assign(...)}>` silently throws away
// middle-click, cmd-click, "open link in new tab", the status-bar preview of where a row goes, and
// the browser's own history. None of those is a feature anyone would write; all of them are
// features you get for free by choosing the right element, and lose invisibly by choosing wrong.
//
// The one exception is the row you are already on, which is a `<span>`: a link to the page you are
// standing on is a reload dressed as navigation.
import { render } from "preact";
import type { ShelfDocument } from "./documents.ts";

export interface DocumentsPaneState {
  /** `location.search` -- carried onto every row so the reader's seat survives the hop. */
  readonly search?: string;
  readonly docs: readonly ShelfDocument[];
  /** The name of the document this window is showing, or null when it cannot be told. */
  readonly current: string | null;
  /** A sentence from `fetchDocuments`. Present means the list could not be READ, not that it is empty. */
  readonly error?: string;
  /** A poll is in flight. Orthogonal to `docs`: a re-poll keeps the known list on screen. */
  readonly loading: boolean;
  /** Return to the current document's outline without closing the whole reading context. */
  readonly onBack?: () => void;
}

/**
 * A document's URL on this server.
 *
 * Two things this is not allowed to be, both of which the obvious `` `/${name}/` `` template is:
 *
 *   * OFF-SITE. `candidatesFor` falls back to the absolute path as a document's last candidate,
 *     so a name can begin with a slash -- and `//Users/j/margin/` is not a path, it is a
 *     protocol-relative URL naming `Users` as the HOST. Filtering empty segments is what stops a
 *     document row from quietly pointing at another origin.
 *   * WRONG. A name can carry spaces and other characters that a URL must escape. The escaping is
 *     per SEGMENT because names carry real slashes (`notes/margin`) that are path structure and
 *     must survive as such -- the butler decodes the whole pathname and then splits on `/`.
 */
export const hrefFor = (name: string, search: string): string => {
  const segments = name.split("/").filter((segment) => segment !== "");
  const path = segments.length === 0 ? "/" : `/${segments.map(encodeURIComponent).join("/")}/`;
  return `${path}${search}`;
};

const Row = ({ doc, current, search }: {
  readonly doc: ShelfDocument;
  readonly current: boolean;
  /**
   * The query this page was opened with, carried onto every row.
   *
   * THE SEAT TRAVELS OR THE LINK IS A DEAD END. This surface reads `?as=<seat>` from its own URL
   * and REFUSES a seatless one by replacing the whole body with a message -- so a row linking to
   * `/other/` hands the reader a page that looks like navigation and then declines to be an
   * editor. The shelf page has always handed out seated links for exactly this reason; a menu
   * that lists the same documents has to do the same thing.
   */
  readonly search: string;
}) => {
  // `title` carries the provenance the name deliberately drops. A short name is short because the
  // shelf could tell the documents apart with it, which is not the same as a reader being able to.
  if (current) {
    return (
      <span className="documents-row is-current" aria-current="page" title={doc.path}>
        {doc.name}
      </span>
    );
  }
  return (
    <a className="documents-row" href={hrefFor(doc.name, search)} title={doc.path}>
      {doc.name}
    </a>
  );
};

interface DocumentGroup {
  readonly root: string;
  readonly docs: readonly ShelfDocument[];
}

/** Preserve configured-root order as it first appears on the shelf, and document order within it. */
const groupsFor = (docs: readonly ShelfDocument[]): readonly DocumentGroup[] => {
  const grouped = new Map<string, ShelfDocument[]>();
  for (const doc of docs) {
    const root = doc.root;
    const group = grouped.get(root);
    if (group === undefined) grouped.set(root, [doc]);
    else group.push(doc);
  }
  return [...grouped].map(([root, inRoot]) => ({ root, docs: inRoot }));
};

const Pane = ({ state }: { readonly state: DocumentsPaneState }) => {
  // "Nothing here" is only sayable when we LOOKED and there was nothing. An unfinished poll has
  // not looked, and a failed one could not -- both are excluded, because the pane claiming an
  // empty shelf on either is the same lie in two costumes.
  const empty = state.docs.length === 0 && state.error === undefined && !state.loading;
  return (
    <div className="documents-pane">
      <header className="documents-header">
        <button type="button" className="documents-back" aria-label="Back to contents" onClick={state.onBack}>
          <span aria-hidden="true">←</span>
        </button>
        <h2 className="documents-title">Documents</h2>
      </header>
      <nav className="documents-list" aria-label="documents on this server">
        {state.loading && <p className="documents-loading">reading the document list…</p>}
        {state.error !== undefined && <p className="documents-error">{state.error}</p>}
        {empty && <p className="documents-empty">this server is serving no documents.</p>}
        {groupsFor(state.docs).map((group) => (
          <section className="documents-group" key={group.root || "other"}>
            <h3 className="documents-root" title={group.root || "Root metadata unavailable"}>
              {group.root || "Other documents"}
            </h3>
            {group.docs.map((doc) => (
              <Row key={doc.name} doc={doc} current={doc.name === state.current} search={state.search ?? ""} />
            ))}
          </section>
        ))}
      </nav>
    </div>
  );
};

/**
 * The list's OWN host inside the left pane, created once and reused.
 *
 * Same reasoning as `pane-chrome.tsx`'s `PANE_CHROME_HOST_ID`, and the same measurement behind it:
 * `render(vnode, parent)` claims a container's existing children as excess DOM the first time it
 * renders into it. The left pane is not empty -- the contents outline lives there -- so rendering
 * straight into it would delete the outline on first paint, and do it silently, because the pane
 * still looks populated afterwards.
 */
export const DOCUMENTS_HOST_ID = "pane-documents";

export const documentsPaneHost = (leftEl: HTMLElement): HTMLElement => {
  const existing = leftEl.querySelector<HTMLElement>(`#${DOCUMENTS_HOST_ID}`);
  if (existing !== null) return existing;
  const host = leftEl.ownerDocument.createElement("div");
  host.id = DOCUMENTS_HOST_ID;
  leftEl.append(host);
  return host;
};

export const renderDocumentsPane = (host: HTMLElement, state: DocumentsPaneState): void => {
  render(<Pane state={state} />, host);
};

/** Unmount the list. A closed menu holding a stale roster is a tree that disagrees with the screen. */
export const clearDocumentsPane = (leftEl: HTMLElement): void => {
  const host = leftEl.querySelector<HTMLElement>(`#${DOCUMENTS_HOST_ID}`);
  if (host !== null) render(null, host);
};
