/** @jsxImportSource preact */
// tools/newsprint/web/documents-pane.tsx
//
// THE LEFT PANE'S DOCUMENT LIST: every document this server holds, one row each, the one you are
// reading marked.
//
// QUICK FIND IS A READING OF THAT SAME LIST, not a second navigator. An empty query keeps the
// shelf's root groups; typing ranks the very same `ShelfDocument` values and changes no href.
// This matters beyond avoiding duplication: a search result and a browsed row must carry the same
// seat, provenance, current-document refusal, and bundle-independent anchor semantics.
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
import type { JSX } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import {
  byActivity,
  matchingDocuments,
  shelfAge,
  type ArrangedGroup,
  type ShelfDocument,
  type UnreadableShelf,
} from "./documents.ts";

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
  /** Injected so a test can assert a rendered age without racing the clock. */
  readonly now?: number;
  /**
   * The arrangement, already resolved by the server. Empty means nobody has arranged anything.
   * Drawn by `ArrangedView`, and also what decides this pane's default `view`.
   */
  readonly groups: readonly ArrangedGroup[];
  /** Roots whose `shelf.zettel` exists and would not load. Drawn by `ArrangedView`. */
  readonly unreadable: readonly UnreadableShelf[];
}

/** Which reading of the shelf is showing. A view owns its ordering, at every depth. */
export type ShelfView = "arrangement" | "activity" | "folder";

const VIEW_LABELS: Readonly<Record<ShelfView, string>> = {
  arrangement: "Arrangement",
  activity: "Activity",
  folder: "Folder",
};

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

const Row = ({ doc, current, search, id, active, filtered, age, onPoint }: {
  readonly doc: ShelfDocument;
  /** Already formatted by the caller, which is where `now` lives. "" when the server said nothing. */
  readonly age: string;
  readonly current: boolean;
  readonly id: string;
  readonly active: boolean;
  readonly filtered: boolean;
  readonly onPoint: () => void;
  /**
   * The query this page was opened with, carried onto every row.
   *
   * THE SEAT TRAVELS OR THE LINK IS A DEAD END. This surface reads `?as=<seat>` from its own URL
   * and REFUSES a seatless one by replacing the whole body with a message -- so a row linking to
   * `/other/` hands the reader a page that looks like navigation and then declines to be an
   * editor. The shelf page always handed out seated links for exactly this reason; a menu
   * that lists the same documents has to do the same thing.
   */
  readonly search: string;
}) => {
  // `title` carries the provenance the name deliberately drops. A short name is short because the
  // shelf could tell the documents apart with it, which is not the same as a reader being able to.
  if (current) {
    return (
      <span
        id={id}
        className="documents-row is-current"
        role="option"
        aria-current="page"
        aria-selected="false"
        title={doc.path}
        data-document-name={doc.name}
      >
        <span className="documents-row-name">{doc.name}</span>
        {/* The row you are standing on says so, in the column where every other row says how
            long ago it moved. "reading" is not a duration and does not pretend to be one. */}
        <span className="documents-row-age" data-reading="true">reading</span>
        {filtered && <span className="documents-row-root">{doc.root || "Root metadata unavailable"}</span>}
      </span>
    );
  }
  return (
    <a
      id={id}
      className={`documents-row${active ? " is-active" : ""}`}
      href={hrefFor(doc.name, search)}
      title={doc.path}
      role="option"
      aria-selected={active}
      data-document-name={doc.name}
      onMouseEnter={onPoint}
    >
      <span className="documents-row-name">{doc.name}</span>
      {age !== "" && <span className="documents-row-age">{age}</span>}
      {filtered && <span className="documents-row-root">{doc.root || "Root metadata unavailable"}</span>}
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

/** `ArrangedGroup.level` 1/2/3 -> the heading that announces it. `h3` stays the top level because
 *  the pane's other headings (`.documents-title`, Folder's `.documents-root`) are already set at
 *  that depth -- a document's own outline should not gain a level just because the shelf did. */
const ARRANGED_HEADING_TAGS: Readonly<Record<1 | 2 | 3, "h3" | "h4" | "h5">> = { 1: "h3", 2: "h4", 3: "h5" };

const idSafe = (value: string): string => value.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

/**
 * A group heading's id, unique across the whole arrangement.
 *
 * Root and title make it findable in a debugger; `index` is what actually GUARANTEES uniqueness
 * -- two groups can legitimately share a title under the same root (a document can repeat a
 * heading), and only the index is certain never to collide.
 */
const arrangedHeadingId = (group: ArrangedGroup, index: number): string =>
  `documents-arranged-heading-${idSafe(group.root)}-${idSafe(group.title)}-${index}`;

/**
 * The arrangement: groups in the record's order, members in the order they are linked.
 *
 * NO SECOND ORDERING, at any depth. A reader must be able to tell that a row is where it is
 * because somebody put it there -- which stops being true the moment anything here sorts.
 */
const ArrangedView = ({ groups, unreadable, docs, rowFor }: {
  readonly groups: readonly ArrangedGroup[];
  readonly unreadable: readonly UnreadableShelf[];
  readonly docs: readonly ShelfDocument[];
  readonly rowFor: (doc: ShelfDocument) => JSX.Element;
}) => {
  const named = new Set(
    groups.flatMap((g) => g.members.flatMap((m) => (m.record === undefined ? [] : [m.record]))),
  );
  const unfiled = docs.filter((doc) => !named.has(doc.name));
  return <>
    {groups.map((group, index) => {
      // THE NESTING IS REAL, NOT JUST INDENTED. A document is already a tree -- that is the whole
      // argument for this feature over a flat `group` attribute -- so a level-2 group must be
      // ANNOUNCED as contained by its level-1 parent, not merely drawn a little further right.
      // `data-level` still drives the CSS indent; `Heading`/`aria-labelledby` are what carry the
      // containment to a reader who cannot see the padding.
      const Heading = ARRANGED_HEADING_TAGS[group.level];
      const headingId = arrangedHeadingId(group, index);
      return (
        <section
          className="documents-arranged"
          data-level={group.level}
          role="group"
          aria-labelledby={headingId}
          key={`${group.root}:${group.title}:${index}`}
        >
          <Heading id={headingId} className="documents-arranged-title">{group.title}</Heading>
          {group.note !== "" && <p className="documents-arranged-note">{group.note}</p>}
          {group.members.map((member) => {
            const doc = member.record === undefined
              ? undefined
              : docs.find((d) => d.name === member.record);
            return (
              <div className="documents-member" data-outcome={member.outcome} data-record={member.record} key={member.name}>
                {doc !== undefined
                  ? rowFor(doc)
                  : <span className="documents-member-unresolved">
                      {member.name}
                      {member.outcome === "ambiguous"
                        ? ` — two records answer to this: ${(member.candidates ?? []).join(", ")}`
                        : " — no such record"}
                    </span>}
              </div>
            );
          })}
        </section>
      );
    })}
    {/* THE COUNT IS THE POINT. It is the honest measure of what filing costs, and a shelf that
        hid it would make every later judgement about this feature dishonest. */}
    <section className="documents-unfiled">
      <h3 className="documents-arranged-title">
        Unfiled <span className="documents-unfiled-count">{unfiled.length}</span>
      </h3>
      {byActivity(unfiled).map(rowFor)}
    </section>
    {/* AN ARRANGEMENT THAT WILL NOT LOAD IS NOT AN ABSENT ONE. Drawn only when non-empty, and
        never as a group -- there is nothing to show, only a root and the reason. */}
    {unreadable.length > 0 && <section className="documents-unreadable">
      {unreadable.map((entry) => (
        <div className="documents-unreadable-row" key={entry.root}>
          The arrangement in {entry.root} would not load — {entry.detail}
        </div>
      ))}
    </section>}
  </>;
};

const Pane = ({ state }: { readonly state: DocumentsPaneState }) => {
  const root = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [pointedName, setPointedName] = useState<string | null>(null);
  // THE DEFAULT IS DERIVED, THE CHOICE IS HELD. `useState`'s initializer runs once, at mount, and
  // this pane is never unmounted -- so a view computed there would freeze against a `groups` (and
  // `unreadable`) list that is empty at first paint and arrives, resolved, only from a second
  // fetch. Deriving it means the arrangement (or news that it is broken) can turn up late and
  // still be the default, while a reader who has actually picked a view keeps it. An effect that
  // flipped `view` when the arrangement arrived would do the opposite: it would overrule someone
  // who chose Activity on purpose.
  //
  // `unreadable.length > 0` belongs in the same test as `groups.length > 0`: a root whose
  // `shelf.zettel` exists and would not load is the state that must reach the reader WITHOUT a
  // click, same as an actual arrangement -- a reader stuck on Activity by default would never see
  // the row that says their arrangement is broken.
  const [chosen, setChosen] = useState<ShelfView | null>(null);
  const view: ShelfView = chosen
    ?? (state.groups.length > 0 || state.unreadable.length > 0 ? "arrangement" : "activity");
  const matches = matchingDocuments(state.docs, query);
  const navigable = matches.filter((doc) => doc.name !== state.current);
  const activeName = navigable.some((doc) => doc.name === pointedName)
    ? pointedName
    : navigable[0]?.name ?? null;
  const filtered = query.trim() !== "";

  useEffect(() => {
    if (activeName === null) return;
    const active = [...(root.current?.querySelectorAll<HTMLElement>(".documents-row") ?? [])]
      .find((row) => row.dataset["documentName"] === activeName);
    active?.scrollIntoView?.({ block: "nearest" });
  }, [activeName]);

  const rowFor = (doc: ShelfDocument) => {
    const index = state.docs.indexOf(doc);
    return <Row
      key={doc.name}
      doc={doc}
      current={doc.name === state.current}
      search={state.search ?? ""}
      id={`documents-option-${index}`}
      active={doc.name === activeName}
      filtered={filtered}
      age={shelfAge(doc.active, state.now)}
      onPoint={() => setPointedName(doc.name)}
    />;
  };

  const moveActive = (delta: number): void => {
    if (navigable.length === 0) return;
    const current = navigable.findIndex((doc) => doc.name === activeName);
    const next = current < 0
      ? (delta < 0 ? navigable.length - 1 : 0)
      : (current + delta + navigable.length) % navigable.length;
    setPointedName(navigable[next]!.name);
  };

  const onPaneKeyDown = (event: KeyboardEvent): void => {
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      state.onBack?.();
      return;
    }
    const target = event.target;
    if (!(target instanceof HTMLInputElement) || !target.classList.contains("documents-query")) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      moveActive(event.key === "ArrowDown" ? 1 : -1);
      return;
    }
    if (event.key !== "Enter" || activeName === null) return;
    const link = event.currentTarget instanceof HTMLElement
      ? [...event.currentTarget.querySelectorAll<HTMLAnchorElement>("a.documents-row")]
        .find((row) => row.dataset["documentName"] === activeName)
      : undefined;
    if (link === undefined) return;
    event.preventDefault();
    link.click();
  };

  // "Nothing here" is only sayable when we LOOKED and there was nothing. An unfinished poll has
  // not looked, and a failed one could not -- both are excluded, because the pane claiming an
  // empty shelf on either is the same lie in two costumes.
  const empty = state.docs.length === 0 && state.error === undefined && !state.loading;
  return (
    <div ref={root} className="documents-pane" onKeyDown={onPaneKeyDown}>
      <div className="documents-top">
        <header className="documents-header">
          <button type="button" className="documents-back" aria-label="Back to contents" onClick={state.onBack}>
            <span aria-hidden="true">←</span>
          </button>
          <h2 className="documents-title">Documents</h2>
        </header>
        {/* A SEARCH ROW, NOT A LABELLED FIELD. "QUICK FIND" over a bordered box was two pieces of
            chrome saying what a magnifier and a placeholder say between them -- and the box drew a
            second surface inside a pane that has one. The glyph carries the meaning, the
            placeholder carries the invitation, and the shortcut sits at the end where a reader
            looks for it. `aria-label` on the input keeps the accessible name the visible label
            used to supply, so nothing is lost by the eye's route being shorter. */}
        <div className="documents-query-wrap">
          <svg className="documents-query-glyph" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="11" cy="11" r="7" />
            <path d="m20 20-3.5-3.5" />
          </svg>
          <input
            id="documents-query"
            className="documents-query"
            type="search"
            role="combobox"
            aria-label="Quick find a document"
            aria-controls="documents-results"
            aria-expanded="true"
            aria-autocomplete="list"
            aria-activedescendant={activeName === null
              ? undefined
              : `documents-option-${state.docs.findIndex((doc) => doc.name === activeName)}`}
            autoComplete="off"
            spellcheck={false}
            placeholder="Find a document"
            value={query}
            onInput={(event) => {
              setQuery(event.currentTarget.value);
              setPointedName(null);
            }}
          />
          {/* The chord that opens this pane, said where the pane is. `aria-hidden` because the
              button that opens it already carries `aria-keyshortcuts`; announcing it twice is how
              a screen reader ends up reading a keyboard map. */}
          <kbd className="documents-query-chord" aria-hidden="true">⌘P</kbd>
        </div>
      </div>
      <nav className="documents-list" aria-label="documents on this server">
        {state.loading && <p className="documents-loading">reading the document list…</p>}
        {state.error !== undefined && <p className="documents-error">{state.error}</p>}
        {empty && <p className="documents-empty">this server is serving no documents.</p>}
        {!state.loading && state.error === undefined && state.docs.length > 0 && matches.length === 0 && (
          <p className="documents-no-matches">No documents match “{query.trim()}”.</p>
        )}
        {/* NOT SHOWN WHILE FILTERING. A query is its own ordering -- best match first -- and a
            switcher choosing among orderings a ranked result set does not use would be false. */}
        {!filtered && matches.length > 0 && (
          <div className="documents-views" role="radiogroup" aria-label="How to order the shelf">
            {(["arrangement", "activity", "folder"] as const).map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                className="documents-view-option"
                data-view={option}
                aria-checked={view === option}
                onClick={() => setChosen(option)}
              >{VIEW_LABELS[option]}</button>
            ))}
          </div>
        )}
        <div id="documents-results" role="listbox" aria-label="matching documents">
          {filtered
            ? matches.map(rowFor)
            : view === "folder"
              ? groupsFor(matches).map((group) => (
                <section className="documents-group" role="group" key={group.root || "other"}>
                  <h3 className="documents-root" title={group.root || "Root metadata unavailable"}>
                    {group.root || "Other documents"}
                  </h3>
                  {group.docs.map(rowFor)}
                </section>
              ))
              : view === "arrangement"
                ? <ArrangedView groups={state.groups} unreadable={state.unreadable} docs={matches} rowFor={rowFor} />
                : byActivity(matches).map(rowFor)}
        </div>
        {/* The scale of the shelf, at its foot. Counted off the WHOLE list rather than the
            matches, because it is answering "how much is here", not "how much did you find". */}
        {state.docs.length > 0 && (
          <p className="documents-footnote">
            {state.docs.length} {state.docs.length === 1 ? "document" : "documents"} on this server,
            {" in "}
            {new Set(state.docs.map((doc) => doc.root)).size}
            {new Set(state.docs.map((doc) => doc.root)).size === 1 ? " folder" : " folders"}
          </p>
        )}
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

/** Focus the one Quick Find field, selecting its query so a repeated shortcut can replace it. */
export const focusDocumentsQuery = (host: HTMLElement): boolean => {
  const input = host.querySelector<HTMLInputElement>(".documents-query");
  if (input === null) return false;
  input.focus({ preventScroll: true });
  input.select();
  return true;
};

/** Unmount the list. A closed menu holding a stale roster is a tree that disagrees with the screen. */
export const clearDocumentsPane = (leftEl: HTMLElement): void => {
  const host = leftEl.querySelector<HTMLElement>(`#${DOCUMENTS_HOST_ID}`);
  if (host !== null) render(null, host);
};
