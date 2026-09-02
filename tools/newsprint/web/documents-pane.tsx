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
  type ArrangedMember,
  type ShelfDocument,
  type UnreadableShelf,
} from "./documents.ts";
import { stateSentence, type ShelfState } from "./shelf-state.ts";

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
  /**
   * Phase two is still out, per fetch. The pane KEEPS the last-known arrangement and state across
   * an open rather than blanking them -- blanking is what made every open a three-stage load --
   * so these say the visible copy is being re-read. The old contract cleared the data instead,
   * on the reasoning that stale data must never show "with nothing on screen saying it is a
   * stale one"; this is that same clause, honoured by SAYING SO rather than by going blank.
   *
   * Rendered as a dimming, never as an inserted line: a line would reflow the pane, which is the
   * very flash this whole change exists to remove.
   */
  readonly arrangementLoading?: boolean;
  readonly stateLoading?: boolean;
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
  /**
   * A sentence from `fetchArrangement`. Present means the arrangement could not be READ.
   *
   * THE SAME LAW AS `error`, ONE FETCH ALONG. `fetchArrangement` refuses rather than substituting
   * -- it returns empty lists AND a reason -- and that whole discipline is wasted if the reason
   * stops here: empty `groups` with an unreported refusal is the pane saying "nobody has arranged
   * anything" about a butler it could not ask. A 503 from a server started without the
   * `arrangement` hook is the ordinary way to reach this, not an exotic one.
   */
  readonly arrangementError?: string;
  /**
   * §4's second line, per record -- the state sweep's answer to "why is this record where it
   * is". Absent (or empty) means phase two has not resolved yet, same reading `groups` gets
   * before the arrangement fetch lands: THIS IS NOT "nothing is owed", it is "not asked yet" --
   * that claim is `stateError`'s alone to make, on refusal.
   */
  readonly states?: readonly ShelfState[];
  /**
   * A sentence from `fetchShelfState`. Present means the state could not be READ.
   *
   * THE SAME LAW AS `arrangementError`, one fetch along -- phase two failing must never look like
   * a shelf where nothing is owed. §9's whole point: a failed sweep leaves a complete, navigable
   * list with no second lines and no band, and SAYS so, rather than rendering a shelf that is
   * indistinguishable from one where every debt is paid.
   */
  readonly stateError?: string;
  /**
   * Handed the click and the name; returns true when it took the navigation. False leaves it to
   * the browser, which is what a cmd/middle/shift click must get.
   *
   * THE PANE DISCARDS THE BOOLEAN, and that is said here rather than left to be discovered.
   * `Row`'s handler calls this for its effect only. The return is not how a taken navigation is
   * expressed to the browser -- `preventDefault()` is, and the implementation
   * (`navigator.ts`'s `clicked`) calls it itself before returning true. A handler that returns
   * true without preventing the default gets BOTH a swap and a page load, and nothing here can
   * save it; a handler that declines simply does neither and the anchor works as an anchor.
   * The boolean is for a caller that has its own default to suppress, which this pane has not.
   *
   * ABSENT IS A REAL STATE, and it is the pre-navigator behaviour: the row is still an `<a href>`
   * and the browser still follows it. Every test in this directory builds state without this.
   */
  readonly onNavigate?: (event: MouseEvent, name: string) => boolean;
}

/** Which reading of the shelf is showing. A view owns its ordering, at every depth. */
export type ShelfView = "arrangement" | "activity" | "folder";

const VIEW_LABELS: Readonly<Record<ShelfView, string>> = {
  arrangement: "Arrangement",
  activity: "Activity",
  folder: "Folder",
};

/** The switcher's options, in the order they are drawn -- and so also the order the arrows walk. */
const VIEW_OPTIONS = ["arrangement", "activity", "folder"] as const;

/** Both axes move, because a radiogroup's orientation is a drawing decision and a reader pressing
 *  Down on a horizontal group means the same thing they meant by Right. */
const VIEW_ARROWS: Readonly<Record<string, number>> = {
  ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1,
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

const Row = ({ doc, current, search, id, active, filtered, age, stateLine, listed = true, onPoint, onNavigate }: {
  readonly doc: ShelfDocument;
  /** Already formatted by the caller, which is where `now` lives. "" when the server said nothing. */
  readonly age: string;
  readonly current: boolean;
  /**
   * §4's sentence, already resolved by the caller (`stateSentence`) -- null when there is nothing
   * to say, whether because phase two has not answered for this record yet or because the answer
   * IS silence (rule 6). Either way, no element is drawn: an empty `.documents-row-state` would
   * still take a line's height, which is the furniture rule 6 exists to forbid.
   */
  readonly stateLine: string | null;
  /**
   * True for every row inside `#documents-results[role="listbox"]`, the pane's ONE listbox --
   * false for a row drawn inside `.documents-band`, which is a SIBLING section, not a descendant
   * of it. `role="option"` is only a truthful claim inside a `listbox`/`group`; a band row
   * claiming it anyway would name a widget it does not belong to. Fix round 1, finding 2.
   *
   * THIS IS NOT THE ARROW-KEY MODEL. Band rows stay off `navigable`/`moveActive` deliberately --
   * that is a separate, out-of-scope change per the coordinator's own instruction -- they are
   * still real anchors, so Tab and Enter reach them exactly as they reach every other row. This
   * flag only withholds a role they cannot honestly claim, nothing about focus or activation.
   */
  readonly listed?: boolean;
  /**
   * The row's DOM id, and the only thing `aria-activedescendant` can point at.
   *
   * ABSENT ON A REPEAT APPEARANCE. A record linked from two groups draws two rows -- that is the
   * property this whole feature turns on -- and two elements carrying one id is invalid HTML with
   * no defined resolution in assistive tech. `ArrangedView` gives the id to the FIRST appearance
   * and withholds it from the rest, which costs a later row nothing it uses: it is still an
   * anchor, still carries `data-document-name`, and is still followed by click and by Enter.
   */
  readonly id?: string;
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
  /**
   * The page's chance to swap the record in place instead of reloading. See
   * `DocumentsPaneState.onNavigate`.
   *
   * THE ELEMENT IS UNTOUCHED. The rule this pane already argues -- that a `<button>` throws away
   * middle-click, cmd-click, "open in new tab", the status-bar preview and the browser's own
   * history -- is about which ELEMENT a row is. This is a listener on the same anchor, and it
   * declines every click it is not entitled to (navigator.ts's `isPlainClick`).
   *
   * CALLED FOR ITS EFFECT; THE RETURN IS DROPPED. See `DocumentsPaneState.onNavigate` -- the
   * handler suppresses the browser's default itself, so there is nothing left here to do with
   * the answer.
   */
  readonly onNavigate?: (event: MouseEvent, name: string) => boolean;
}) => {
  // `title` carries the provenance the name deliberately drops. A short name is short because the
  // shelf could tell the documents apart with it, which is not the same as a reader being able to.
  if (current) {
    return (
      <span
        id={id}
        className="documents-row is-current"
        role={listed ? "option" : undefined}
        aria-current="page"
        aria-selected={listed ? "false" : undefined}
        title={doc.path}
        data-document-name={doc.name}
      >
        <span className="documents-row-name">{doc.name}</span>
        {/* The row you are standing on says so, in the column where every other row says how
            long ago it moved. "reading" is not a duration and does not pretend to be one. */}
        <span className="documents-row-age" data-reading="true">reading</span>
        {filtered && <span className="documents-row-root">{doc.root || "Root metadata unavailable"}</span>}
        {stateLine !== null && <span className="documents-row-state">{stateLine}</span>}
      </span>
    );
  }
  return (
    <a
      id={id}
      className={`documents-row${active ? " is-active" : ""}`}
      href={hrefFor(doc.name, search)}
      title={doc.path}
      role={listed ? "option" : undefined}
      aria-selected={listed ? active : undefined}
      data-document-name={doc.name}
      onMouseEnter={onPoint}
      onClick={(event: MouseEvent) => { onNavigate?.(event, doc.name); }}
    >
      <span className="documents-row-name">{doc.name}</span>
      {age !== "" && <span className="documents-row-age">{age}</span>}
      {filtered && <span className="documents-row-root">{doc.root || "Root metadata unavailable"}</span>}
      {stateLine !== null && <span className="documents-row-state">{stateLine}</span>}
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

/** `ArrangedGroup.level` 1/2/3 -> the heading that announces it. `h3` is the top level because a
 *  group heading belongs one level under the pane's own title, which is the `h2`
 *  (`.documents-title`) -- and `h3` is exactly where this pane already sets its section headings:
 *  Folder's per-root headings (`.documents-root`) and Unfiled's are both `h3`. A group is a
 *  section of the pane, so it is announced at a section's depth, not deeper. */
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
 * A member the current `docs` list has no row for. THREE OUTCOMES, THREE SENTENCES.
 *
 * The `resolved` arm is the one that matters, and it is why this is not a two-way fork. The
 * server has already said this name IS a record on this shelf; the only thing missing is a
 * `ShelfDocument` to draw, and that goes missing for reasons that say nothing about the record.
 * Both fetches start in the same tick, so on a first open the arrangement can settle while `docs`
 * is still `[]` -- and if `GET /` failed outright, `docs` stays `[]` for that whole open. Printing
 * "no such record" in either case contradicts the server about a record it just resolved, under
 * an error sentence that has already told the reader the list is the thing that is missing.
 *
 * So this arm says the record's name and stops. Say nothing rather than something false.
 */
const UnrowedMember = ({ member }: { readonly member: ArrangedMember }) => {
  if (member.outcome === "resolved") {
    return <span className="documents-member-plain">{member.record ?? member.name}</span>;
  }
  return (
    <span className="documents-member-unresolved">
      {member.name}
      {member.outcome === "ambiguous"
        ? ` — two records answer to this: ${(member.candidates ?? []).join(", ")}`
        : " — no such record"}
    </span>
  );
};

/**
 * The arrangement: groups in the record's order, members in the order they are linked.
 *
 * NO SECOND ORDERING INSIDE THE ARRANGEMENT, at any depth. A reader must be able to tell that an
 * arranged row is where it is because somebody put it there -- which stops being true the moment
 * the groups, or the members within one, sort. Both are therefore rendered in the order they
 * arrived, and nothing between here and the DOM re-orders either.
 *
 * UNFILED IS NOT PART OF THE ARRANGEMENT, and so it is the one list here that DOES sort:
 * `byActivity`, the same ordering the Activity view uses. Nobody put those rows anywhere, so
 * there is no placement for a sort to contradict -- and the only useful question left about a
 * record nobody filed is what has moved.
 */
const ArrangedView = ({ groups, unreadable, docs, rowFor }: {
  readonly groups: readonly ArrangedGroup[];
  readonly unreadable: readonly UnreadableShelf[];
  readonly docs: readonly ShelfDocument[];
  readonly rowFor: (doc: ShelfDocument, identified?: boolean) => JSX.Element;
}) => {
  const named = new Set(
    groups.flatMap((g) => g.members.flatMap((m) => (m.record === undefined ? [] : [m.record]))),
  );
  const unfiled = docs.filter((doc) => !named.has(doc.name));
  // ONE ID PER RECORD, AND IT BELONGS TO THE FIRST APPEARANCE (ruling R11). Duplicate rendering is
  // deliberate and gated; duplicate DOM ids are neither. `aria-activedescendant` names an id, and
  // it is populated with NO QUERY TYPED -- `matchingDocuments(docs, "")` returns the whole shelf
  // and `onPaneKeyDown`'s arrow branch is gated on the query input having focus, not on filtering
  // and not on the view -- so in Arrangement, ArrowDown over a twice-linked record would otherwise
  // point one attribute at two elements. Derived here rather than counted during render: a set
  // mutated inside a `.map` callback depends on child render order, which is Preact's business
  // and not something a component should be right about.
  const firstSeen = new Set<string>();
  const isFirstAppearance = groups.map((group) => group.members.map((member) => {
    if (member.record === undefined || firstSeen.has(member.record)) return false;
    firstSeen.add(member.record);
    return true;
  }));
  return <>
    {groups.map((group, index) => {
      // THE NESTING IS ANNOUNCED, NOT JUST INDENTED. A document is already a tree -- that is the
      // whole argument for this feature over a flat `group` attribute -- so a level-2 group has
      // to reach a reader who cannot see the padding as something under its level-1 parent.
      // Three separate mechanisms, doing three different jobs; they are not interchangeable:
      //   * `data-level` drives the CSS indent, and nothing else.
      //   * the `h3`/`h4`/`h5` progression is what conveys CONTAINMENT. These sections are DOM
      //     SIBLINGS -- the groups arrive as a flat array with a `level` field -- so heading
      //     depth is the only structural signal here, and it is a real one: a screen reader's
      //     document outline nests by heading level.
      //   * `role="group"` with `aria-labelledby` NAMES each section; it does not nest it. The
      //     role still earns its place: on a `<section>` it replaces the implicit `region` role,
      //     which would otherwise make every group in the arrangement a page landmark.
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
          {group.members.map((member, memberIndex) => {
            const doc = member.record === undefined
              ? undefined
              : docs.find((d) => d.name === member.record);
            return (
              <div className="documents-member" data-outcome={member.outcome} data-record={member.record} key={member.name}>
                {doc !== undefined
                  ? rowFor(doc, isFirstAppearance[index]![memberIndex]!)
                  : <UnrowedMember member={member} />}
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
      {byActivity(unfiled).map((doc) => rowFor(doc))}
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

  // §4's second line and §3's band, both built once per render off the same map -- one derivation,
  // so a row's sentence and its membership in the band can never disagree about which record they
  // are describing. `viewer` rides the same `?as=<seat>` query every row's `href` already carries;
  // `stateSentence` only reads it for rule "here", but it takes the same seat everywhere else on
  // this pane, not a second identity for this one purpose.
  const viewer = new URLSearchParams(state.search ?? "").get("as") ?? "";
  const reasonByRecord = new Map((state.states ?? []).map((entry) => [entry.record, entry.reason] as const));
  const waitingNames = new Set((state.states ?? []).filter((entry) => entry.waiting).map((entry) => entry.record));
  // §3 -- THE BAND IS DRAWN ONLY WHEN NON-EMPTY (checked at the call site below). Built off the
  // whole shelf, not `matches`: what you owe does not depend on whether you happen to be filtering.
  const waiting = state.docs.filter((doc) => waitingNames.has(doc.name));

  useEffect(() => {
    if (activeName === null) return;
    // SCOPED TO `#documents-results`, DELIBERATELY. `.documents-row` also matches the band's
    // rows, which sit as a SIBLING section above the listbox (§3) -- an unscoped query finds
    // whichever copy is first in DOM order, and when the active record is also banded that is
    // the band's copy, not the list's. `scrollIntoView` would then move the band into view and
    // leave the actual arrow-key position off-screen. Fix round 2, finding F1.
    const active = [...(root.current?.querySelectorAll<HTMLElement>("#documents-results .documents-row") ?? [])]
      .find((row) => row.dataset["documentName"] === activeName);
    active?.scrollIntoView?.({ block: "nearest" });
  }, [activeName]);

  // `identified` defaults to TRUE because every ordering except the arrangement draws a record
  // at most once; only a repeat appearance inside a group asks for it to be false. The id is
  // still derived from the record's position in `state.docs`, which is what keeps it the same
  // string `aria-activedescendant` builds from that same list.
  //
  // NEVER PASS THIS STRAIGHT TO `.map`. `map` calls its callback with (element, INDEX, array),
  // so `list.map(rowFor)` reads the array index as `identified` -- which silently strips the
  // id from element 0 of every list in every view, id 0 being the only falsy index. Every call
  // site below wraps it in an arrow for that reason. Found by the R11 gate, not by review.
  //
  // `identified` and `listed` are two DIFFERENT facts about a row and are passed separately even
  // though today's only caller of either sets them together: `identified` is about DOM id
  // uniqueness (one id per record, held by its first appearance -- ArrangedView's own reason),
  // `listed` is about whether the row is actually inside `#documents-results[role="listbox"]`
  // (false only for `.documents-band`, a sibling section). A future row that is unidentified but
  // still listed, or vice versa, should not have to fight this signature to say so.
  const rowFor = (doc: ShelfDocument, identified = true, listed = true) => {
    const index = state.docs.indexOf(doc);
    const reason = reasonByRecord.get(doc.name);
    // `active` AND `current` ARE GATED ON `listed`, same as `id` and the ARIA attributes already
    // are (Row's own `listed ? ... : undefined` branches) -- fix round 2, finding F1. A band row
    // is a SIBLING copy (§3's comment above), not the reader's actual position: letting it claim
    // `is-active`/`aria-current="page"` painted two highlighted rows for one arrow-key position,
    // and gave an owed, open record two elements answering `aria-current="page"`.
    return <Row
      key={doc.name}
      doc={doc}
      current={listed && doc.name === state.current}
      search={state.search ?? ""}
      {...(identified ? { id: `documents-option-${index}` } : {})}
      active={listed && doc.name === activeName}
      filtered={filtered}
      age={shelfAge(doc.active, state.now)}
      stateLine={reason === undefined ? null : stateSentence(reason, viewer)}
      listed={listed}
      // POINTING IS PART OF THE LISTBOX'S MODEL, so a row outside it does not point.
      //
      // A band row is a SIBLING of `#documents-results`, and it is already outside every other
      // part of that model: no `role="option"`, no `aria-selected`, no DOM id, no `active`, and
      // `navigable`/`moveActive` are built from `matches` rather than `waiting`. `onPoint` was
      // the one thread still tying it in, and it drove the caret: `mouseenter` set
      // `pointedName`, which is what `activeName` falls back to, which the scroll effect watches.
      //
      // The bug that cost: scrolling to the TOP of the shelf drags the cursor across the band,
      // whose rows then became `activeName` -- and the scroll effect, correctly scoped to
      // `#documents-results`, answered by scrolling to that record's copy DOWN IN THE LIST. Every
      // scroll to the top yanked the reader back to the middle. Reported from the live shelf on
      // 2026-09-01, the day the band shipped.
      {...(listed ? { onPoint: () => setPointedName(doc.name) } : { onPoint: () => {} })}
      {...(state.onNavigate === undefined ? {} : { onNavigate: state.onNavigate })}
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

  /**
   * The arrows walk the switcher, and the focus walks with them.
   *
   * SELECTION FOLLOWS FOCUS, which is the radiogroup pattern rather than a choice made here: an
   * arrow that checked the next option while leaving the keyboard on the previous one would put
   * `tabIndex=0` and the caret in two different places. `setChosen` is what the click does too,
   * so an arrow is a choice in exactly the sense a click is -- it outranks the derived default.
   *
   * NO CONFLICT WITH `onPaneKeyDown`. That handler's own arrow branch returns early unless the
   * event's target is the `.documents-query` input, and this fires on a button.
   */
  const onViewKeyDown = (event: JSX.TargetedKeyboardEvent<HTMLButtonElement>): void => {
    const delta = VIEW_ARROWS[event.key];
    if (delta === undefined) return;
    const from = VIEW_OPTIONS.indexOf(event.currentTarget.dataset["view"] as ShelfView);
    if (from < 0) return;
    event.preventDefault();
    const next = VIEW_OPTIONS[(from + delta + VIEW_OPTIONS.length) % VIEW_OPTIONS.length]!;
    setChosen(next);
    // Straight off the DOM rather than through a re-render: the buttons are keyed by option and
    // never unmount, so the one to focus is already standing there. Waiting for the repaint would
    // move focus a frame after the choice, which is a frame with focus on the wrong control.
    event.currentTarget.parentElement
      ?.querySelector<HTMLElement>(`.documents-view-option[data-view="${next}"]`)
      ?.focus();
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
    <div
      ref={root}
      // THE STALE MARKERS LIVE ON THE ROOT so the styling can reach both the band and every
      // row's second line without threading a prop through both `Row` variants. They dim; they
      // never insert or remove an element, because a reflow here is the flash being fixed.
      className={`documents-pane${state.arrangementLoading === true ? " is-arrangement-rereading" : ""}${state.stateLoading === true ? " is-state-rereading" : ""}`}
      onKeyDown={onPaneKeyDown}
    >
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
        {/* THE ARRANGEMENT'S OWN REFUSAL, said in the same register as the list's and never
            folded into it: the two failures are independent (the list can arrive while the
            arrangement 503s) and they send a reader to different places. Printed whatever view
            is showing, because a failed arrangement fetch leaves the default on Activity --
            saying it only inside the Arrangement view would say it only where nobody looks. */}
        {state.arrangementError !== undefined && (
          <p className="documents-error documents-arrangement-error">{state.arrangementError}</p>
        )}
        {/* §9 -- PHASE TWO CANNOT BREAK PHASE ONE, said out loud. A failed state fetch draws no
            band and no second lines -- which on its own would be indistinguishable from a shelf
            where nothing happens to be owed. This sentence is what keeps the two apart. */}
        {state.stateError !== undefined && (
          <p className="documents-error documents-state-error">{state.stateError}</p>
        )}
        {empty && <p className="documents-empty">this server is serving no documents.</p>}
        {!state.loading && state.error === undefined && state.docs.length > 0 && matches.length === 0 && (
          <p className="documents-no-matches">No documents match “{query.trim()}”.</p>
        )}
        {/* §3 -- LIFTED ABOVE THE LIST, IN EVERY VIEW, because what you owe does not depend on
            which ordering you chose. Drawn only when non-empty and retired the moment nothing is
            owed -- a permanent "0 waiting on you" is furniture, and furniture is what people stop
            reading. Band rows carry no `documents-option-*` id: the main list below is where a
            record's ONE id lives (same rule `ArrangedView` already follows for a record linked
            twice), so a record that is both owed and showing in the list below is never given two
            elements answering to the same id.
            THIS SECTION IS A SIBLING OF `#documents-results[role="listbox"]`, NOT A DESCENDANT
            (fix round 1, finding 2) -- so its rows are drawn `listed=false`: no `role="option"`,
            no `aria-selected`, neither of which this section's children could honestly claim. They
            stay real anchors (Tab/Enter still reach them) and stay OFF the arrow-key model
            (`navigable`/`moveActive` are still built from `matches`, unchanged) -- that is a
            separate, out-of-scope behaviour change, not a role choice. */}
        {waiting.length > 0 && (
          <section
          className="documents-band"
          aria-label="Waiting on you"
          {...(state.stateLoading === true ? { "aria-busy": "true" } : {})}
        >
            <h3 className="documents-band-heading">WAITING ON YOU</h3>
            {waiting.map((docu) => rowFor(docu, false, false))}
          </section>
        )}
        {/* NOT SHOWN WHILE FILTERING. A query is its own ordering -- best match first -- and a
            switcher choosing among orderings a ranked result set does not use would be false. */}
        {!filtered && matches.length > 0 && (
          <div className="documents-views" role="radiogroup" aria-label="How to order the shelf">
            {VIEW_OPTIONS.map((option) => (
              <button
                key={option}
                type="button"
                role="radio"
                className="documents-view-option"
                data-view={option}
                aria-checked={view === option}
                // ROVING TABINDEX: a radiogroup is ONE tab stop. Three buttons all left at the
                // browser default put three stops between the reader and the list they came for,
                // and say nothing about which is chosen. Tab reaches the checked one; the arrows
                // do the rest.
                tabIndex={view === option ? 0 : -1}
                onKeyDown={onViewKeyDown}
                onClick={() => setChosen(option)}
              >{VIEW_LABELS[option]}</button>
            ))}
          </div>
        )}
        <div id="documents-results" role="listbox" aria-label="matching documents">
          {filtered
            ? matches.map((doc) => rowFor(doc))
            : view === "folder"
              ? groupsFor(matches).map((group) => (
                <section className="documents-group" role="group" key={group.root || "other"}>
                  <h3 className="documents-root" title={group.root || "Root metadata unavailable"}>
                    {group.root || "Other documents"}
                  </h3>
                  {group.docs.map((doc) => rowFor(doc))}
                </section>
              ))
              : view === "arrangement"
                ? <ArrangedView groups={state.groups} unreadable={state.unreadable} docs={matches} rowFor={rowFor} />
                : byActivity(matches).map((doc) => rowFor(doc))}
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
