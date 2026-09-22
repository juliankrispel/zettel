import { answerTimes, type SeatAvailability } from "../seat-availability.ts";
import { readThreads } from "@zettel/marginalia";
import { createTimeLookup } from "./conversation/times.ts";
import type { AgentWorkClaim } from "../../agent-work.ts";
// The zoom shell's entry. A level shows its children and nothing else; this slice renders
// Level 0 -- the page -- and routes the rest so the levels above it are reachable and testable
// before they exist.
//
// What this file deliberately does NOT import: margin, minimap, changes, toolbar, the shelf's UI,
// cards. It DOES take the shelf's record index (`./shelf-index.ts`) -- see the note at `bootShell`
// below for what leaving that out as well cost.
// `bootShell` itself reaches shelf.ts and links.ts for route helpers, which is bundle weight
// rather than a surface -- nothing mounts. `minimap.ts` is untouched precisely because it pulls
// the whole margin in through `openMarginThreads`.

import type { Client } from "@zettel/collaboration";
import { registerCommentIsland } from "@zettel/island-comment";
import { createEditorMount } from "../../editor-mount.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import { bootShell, type ShellBoot } from "../boot.ts";
import { mountConversationPage } from "./conversation/mount.ts";
import { mountPassageHeader } from "./passage-header.ts";
import { mountPassagePage } from "./passage-page.ts";
import { withZoomPage } from "./mount.ts";
import { createLevelRouter, hashFor, levelFromHash, type Level } from "./levels.ts";
import { mountPassageTravel } from "./travel.ts";
import { mountShelfIndex } from "./shelf-index.ts";
import { focusEmptyHeadline } from "./new-record.ts";
import { mountPageLine, notSavedLine, readOnlyLine } from "./line.ts";
import { lostDeleteLine } from "./lost-delete-line.ts";
import { mountRecordTravel } from "./records.ts";
import { mountStaffView } from "../staff.ts";
import { mountPeople } from "./people.ts";

// READ BEFORE ANY THREAD IS READ. `readThreads` decodes comment-thread islands through a type
// registry that is empty until this runs, and an unregistered read does not fail -- every thread
// comes back with `replies: []`, so the state dot and the foot would quietly count nothing.
registerCommentIsland();

const style = document.createElement("link");
style.rel = "stylesheet";
style.href = "../zoom.css";
document.head.append(style);

const topbarHost = document.getElementById("zoom-topbar")!;
const footHost = document.getElementById("zoom-foot")!;
const editorHost = document.getElementById("editor")!;
const pageHost = document.getElementById("zoom-page")!;
// The page's one line (row 145): where every refusal is said in words. See zoom/line.ts.
const line = mountPageLine(document.getElementById("zoom-line")!);
const staffHost = document.getElementById("zoom-staff")!;
let people: ReturnType<typeof mountPeople> | null = null;
let currentRecord: string | null = null;
const hidePeople = () => { people?.destroy(); people = null; };
const peopleTimes = createTimeLookup();
const openPeople = (selected?: string) => {
  if (currentRecord === null || client === null) return;
  people ??= mountPeople({
    trigger: topbarHost.querySelector<HTMLButtonElement>(".zoom-people-trigger")!, record: currentRecord, seat,
    evidence: () => {
      peopleTimes.refresh(client?.files() ?? []);
      return { present, working, availability, answers: client ? answerTimes(readThreads(client.doc), peopleTimes.of) : new Map() };
    },
  });
  if (selected) people.show(selected); else people.toggle();
};
let staff: ReturnType<typeof mountStaffView> | null = null;
const hideStaff = () => {
  staff?.destroy();
  staff = null;
  staffHost.hidden = true;
};

const seat = new URL(location.href).searchParams.get("as")?.trim() ?? "";

/*
 * `#zoom-pending` IS GONE, AND SO IS THE SENTENCE IT CARRIED. Every level the router can name --
 * `#` (0), `#p/` (1), `#c/` (2), `#t/` (3) -- is built. `paint()` below still REMOVES a stale
 * `#zoom-pending` if one is standing, because a page loaded before this release and left open on
 * `#t/` can still have one in the DOM; nothing creates it any more.
 */

/**
 * THE CONVERSATION HOST. Built once, appended beside `#editor`/`#zoom-foot` rather than reusing
 * `#zoom-pending`'s throwaway-`<p>` pattern -- a conversation is a whole page (head, rule, turns),
 * not one sentence, and `mountConversationPage` owns everything inside this element from here on.
 * Hidden by default; `paint()` below is the only thing that ever shows it.
 */
const conversationHost = pageHost.appendChild(document.createElement("div"));
conversationHost.id = "zoom-conversation";
conversationHost.hidden = true;

/*
 * SPLIT INTO TWO PERMANENT CHILDREN (Task 3, composer plan), and the split is the point.
 * `conversation/view.ts`'s `renderConversation` calls `host.replaceChildren(head, rule, ...turns)`
 * on every repaint -- and a repaint happens on every commit, including a peer's. A composer
 * mounted inside that host would therefore be destroyed and rebuilt mid-keystroke, taking an
 * unsent draft and the caret with it. `#zoom-convo-body` is the element the conversation page
 * owns and replaces; `#zoom-composer` is a sibling nothing but the composer ever touches.
 *
 * THE OUTER ELEMENT'S OWN VISIBILITY MOVED HERE WITH THE SPLIT. `conversation.show()/hide()` sets
 * `opts.host.hidden`, and its host is now the INNER body -- so nothing would ever unhide
 * `#zoom-conversation` itself, and the conversation level would render into a permanently hidden
 * element. `showConversation`/`showPassage`/`hideLevels` below own that instead.
 */
/*
 * THE PINNED PASSAGE (passage-door design §4), AND WHY IT IS ITS OWN HOST.
 *
 * One component, used at Level 1 and Level 2 both. It must be a permanent SIBLING of the turns:
 * `conversation/view.ts`'s `renderConversation` replaces `#zoom-convo-body`'s children on every
 * commit, and a header living in there would lose its sticky position every time a peer replied.
 * Same argument, same shape, as `#zoom-composer` directly below.
 *
 * FIRST CHILD, so it sits above the turns in document order and `position: sticky` has the whole
 * of `#zoom-conversation` to stick through.
 */
/*
 * THE GUTTER'S WAY BACK (board 2B8-0), FIRST CHILD AND OUTSIDE THE MEASURE.
 *
 * `#zoom-conversation` is the wrapper every level below the document renders inside, which is
 * exactly the set of levels that HAVE a parent -- so a control that lives in here is present when
 * `router.up()` can do something and absent at Level 0, where it returns false, without anything
 * having to decide that twice. `zoom.css` lifts it out of the reading column and into the empty
 * gutter beside it; nothing else claims that space since spec §3 retired the margin lane.
 */
const backHost = conversationHost.appendChild(document.createElement("div"));
backHost.id = "zoom-back";

const passageHost = conversationHost.appendChild(document.createElement("div"));
passageHost.id = "zoom-passage";
const passageHeader = mountPassageHeader(passageHost);

const convoBodyHost = conversationHost.appendChild(document.createElement("div"));
convoBodyHost.id = "zoom-convo-body";

/*
 * LEVEL 1's OWN BODY. A sibling of `#zoom-convo-body`, not a replacement for it: both live under
 * `#zoom-conversation` (whose id is historical -- it is the passage page's wrapper now, and three
 * browser scenes assert it by name), and both share the pinned `#zoom-passage` header above them.
 * Exactly one is ever visible.
 */
const passageListHost = conversationHost.appendChild(document.createElement("div"));
passageListHost.id = "zoom-passage-list";
passageListHost.hidden = true;

/*
 * THE FOOT PINS (board 2B8-0), AND IT IS ONE ELEMENT HOLDING TWO.
 *
 * Same argument as the passage header directly above the turns: on a long thread the two things
 * that must never leave the screen are what is being discussed and the way to answer it. The
 * header holds the first; this holds the second -- the composer, and beneath it the row that says
 * what is owed and offers Resolve.
 *
 * LAST CHILD, so `position: sticky; bottom: 0` has the whole of `#zoom-conversation` above it to
 * stick through, exactly mirroring `#zoom-passage` being the first.
 *
 * TWO HOSTS INSIDE IT, NOT ONE. `conversation/composer.ts` and `conversation/foot.ts` each replace
 * their own host's children; sharing one element would make each capable of destroying the other's
 * -- and an unsent draft is what would be destroyed.
 */
const levelFootHost = conversationHost.appendChild(document.createElement("div"));
levelFootHost.id = "zoom-level-foot";
levelFootHost.hidden = true;
const composerHost = levelFootHost.appendChild(document.createElement("div"));
composerHost.id = "zoom-composer";
composerHost.hidden = true;
const footRowHost = levelFootHost.appendChild(document.createElement("div"));
footRowHost.id = "zoom-foot-row";
footRowHost.hidden = true;

/**
 * SET ONLY ONCE `onRecordMounted` FIRES. `client.doc`/`client.files()` are how the conversation
 * page reads the record and its txn files (see mount.ts's widened `ZoomPage.opened`) -- there is
 * no other route to either from this file.
 *
 * The two closures below are NOT only reached from `paint()`'s conversation branch (C2, final
 * review corrected this): `conversation.refresh()` -- wired to `onCommit` below, which has no
 * client guard of its own -- calls `doc`/`files` too, on every commit for the life of the page.
 * What actually makes the `client!` assertions hold is `conversation.hide()` clearing the page's
 * internal `handle` (C1) SYNCHRONOUSLY with `client = null` in `onRecordClosed` below -- no commit
 * callback can run between those two statements on a single JS thread -- combined with `paint()`
 * only ever calling `conversation.show()` from inside the `client === null` guard just below. So
 * `handle` is non-null only while `client` is non-null, for every caller of `doc`/`files`, not
 * just `paint()`'s.
 */
let client: Client | null = null;
let working: readonly AgentWorkClaim[] = [];
let present: readonly PresenceSeat[] = [];
let availability: readonly SeatAvailability[] | null = null;
// Replies and editor links must resolve against the same reading of the served shelf.
const shelfIndex = seat ? mountShelfIndex({ origin: location.origin }) : null;
const conversation = mountConversationPage({
  records: shelfIndex,
  openRecord: (name) => shell?.follow(name),
  host: convoBodyHost,
  header: passageHeader,
  doc: () => client!.doc,
  files: () => client!.files(),
  self: seat,
  working: () => working,
  availability: () => availability,
  present: () => present,
  staffSeat: openPeople,
  decide: (handle, verb) => page.decide(handle, verb),
  // "N replies ›" under a turn is a door down (board 22W-0). The page it opens is this same page
  // at a different node -- `#t/<handle>` -- so it goes through the router like every other zoom-in
  // call rather than reaching into the conversation page a second way.
  open: (turn) => router.go({ kind: "turn", handle: turn }),
  /*
   * `Reply` ON A TURN CHANGED THE COMPOSER'S TARGET, and nothing else on this page knows yet.
   *
   * The same two statements `paint()` makes after a level change -- read the page's target, hand
   * it to the chrome -- because it is the same fact arriving by a different route. Then the caret,
   * which is what makes it one gesture rather than two.
   */
  answered: () => {
    page.setComposerTarget(conversation.composerTarget());
    page.focusComposer();
  },
});

/*
 * LEVEL 1's PAGE. The `client!` assertions here hold for exactly the reason the conversation
 * page's do, one comment above: `passagePage.hide()` clears its own `passage` synchronously with
 * `client = null` in `onRecordClosed`, and `show()` is only ever reached from inside `paint()`'s
 * `client === null` guard -- so `passage` is non-null only while `client` is, for `refresh()`
 * (wired to `onCommit`) as much as for `paint()`.
 */
const passagePage = mountPassagePage({
  host: passageListHost,
  editorHost,
  header: passageHeader,
  doc: () => client!.doc,
  self: seat,
  open: (thread) => router.go({ kind: "conversation", handle: thread }),
});

/*
 * BUILT BEFORE `router` (FIX 4b), NOT AFTER, though the crumb's `openDocument` reaches routing
 * only through `router.go` -- `withZoomPage` never calls `opts.go` synchronously during its own
 * construction (it only wires the callback for a later click), so building `page` first is safe.
 * What is NOT safe is the reverse order this file used to have: `paint()` below calls
 * `page.setTrail(...)`, and `createLevelRouter` (further down) invokes `paint()`
 * SYNCHRONOUSLY from inside its own constructor, before its own `const router = …` assignment
 * completes -- so `page` must already exist by then, or that first render throws into the TDZ.
 * `page.mount`/`page.setPresence` etc. are still only reached from `bootShell`, unchanged below.
 */
let shell: ShellBoot | null = null;
const page = withZoomPage(createEditorMount, {
  openPeople: () => openPeople(),
  openRecord: (name) => shell?.follow(name),
  topbarHost,
  footHost,
  seat,
  composerHost,
  backHost,
  footRowHost,
  go: (level) => router.go(level),
  openUpdate: reply => { router.go(reply.level); conversation.focusReply(reply.handle, false); },
  onClearReference: () => {
    conversation.clearAnswering();
    page.setComposerTarget(conversation.composerTarget());
  },
  // ONE ACT, ONE CALL. The gutter's way back and Escape are the same thing (board 2B8-0), so the
  // control is handed the router's own method rather than a second derivation of the parent level.
  up: () => { up(); },
  /*
   * WHERE A CRUMB SEGMENT GOES, decided HERE rather than in the bar, from the level the address bar
   * already names. At Level 3 the trail is `[passage, turn]`, so index 0 is the conversation this
   * branch lives in -- and the handle for it is the one the composer is already answering, which is
   * the page's own reading of the record rather than a second derivation from the hash.
   *
   * Only PARENT segments are activatable (topbar.ts never calls this for the last one), so index 0
   * at Level 3 is the only case that exists today. Anything else is ignored rather than guessed at.
   */
  openTrail: (index) => {
    const level = router.current();
    if (level.kind === "staff" && index === 0) {
      router.go({ kind: "staff" });
      return;
    }
    const target = conversation.composerTarget();
    if (level.kind === "turn" && index === 0 && target !== null) {
      router.go({ kind: "conversation", handle: target.thread });
    }
  },
  // LIVE REFRESH (review finding, task 4 follow-up): a conversation open in front of a reader
  // must not go stale while a peer replies. `withZoomPage` already repaints its own chrome on
  // every commit (`mount.ts`'s `made.subscribe(repaint)`); this is the same signal handed to the
  // conversation page. `conversation.refresh()` IS a no-op while no conversation is shown, but
  // only because `conversation.hide()` clears its internal `handle` (C1, final review) -- before
  // that fix `hide()` only hid the host, so every commit after a reader closed a conversation once
  // kept re-reading the doc and re-rendering into a hidden element for the life of the page.
  onCommit: () => {
    people?.refresh();
    conversation.refresh();
    passagePage.refresh();
    travel.refresh();
    // The crumb's segments can go stale under a live edit too (a peer's insert shifting the
    // sentence boundary, say) -- `refresh()` just repainted, so re-reading `trail()` keeps the
    // crumb agreeing with it, the same as the initial `show()` above. Each page is a no-op while
    // its own level is not the one showing (the C1 guard), so both are safe to call.
    //
    // AND THE COMPOSER'S TARGET WITH IT: at Level 3 the answering name is read off the head turn,
    // which a peer can retract while this seat is reading the branch.
    const level = router.current();
    if (level.kind === "conversation" || level.kind === "turn") {
      page.setTrail(conversation.trail());
      page.setComposerTarget(conversation.composerTarget());
    }
    if (level.kind === "passage") page.setTrail(passagePage.trail());
  },
  /*
   * A REPLY THIS SEAT JUST SENT DOES *NOT* RENDER THROUGH THE `onCommit` CHAIN ABOVE, and the
   * comment that used to stand here said it did. Found by Task 5's browser gate (composer plan):
   * the reply reached the record -- `zettel read --comments` printed it -- while the conversation
   * on screen kept showing the two turns it already had, for as long as the page stayed open.
   *
   * The reason is an ordering the two docs do not share. `onCommit` above is driven by the
   * editor's `subscribe` ping, which view-dom fires at the END of syncDom (mount.ts's own ORDERING
   * NOTE), BEFORE it drains its `onCommit` listeners -- and it is one of those listeners
   * (boot.ts's `scheduler.onCommit` -> `Client.commitLocal`) that folds the transaction into the
   * CLIENT's store. This page reads `client.doc`/`client.files()`, so at ping time the reply is in
   * the editor's doc and in the record, and in neither of the two things a conversation renders
   * from. A remote reply has no such gap: live-sync applies it to the client first, so by the time
   * the editor pings, the client is already ahead.
   *
   * So the send has to say so itself, after `dispatchRoot` has returned and the whole synchronous
   * commit chain -- `commitLocal` included -- has run. `refresh()` before `scrollToLast()`,
   * because there is nothing new to scroll to until the repaint has put it in the DOM.
   *
   * THE EDITOR IS INERT AT LEVEL 2, so the composer and suggestion decisions are sources of LOCAL commits
   * while a conversation is open. Decisions likewise refresh after dispatch returns, in mount.ts.
   */
  /*
   * Reveal the sent reply at its own level, then return the composer to that level's default.
   * A target change is not a commit, so push it explicitly after navigation and repaint.
   */
  onReplySent: (target) => {
    // A turn reply belongs to its branch. Show that branch before scrolling to the reply.
    const level = router.current();
    if (target.replyTo !== null && (level.kind !== "turn" || conversation.composerTarget()?.replyTo !== target.replyTo)) {
      router.go({ kind: "turn", handle: target.replyTo });
    }
    conversation.clearAnswering();
    conversation.refresh();
    page.setComposerTarget(conversation.composerTarget());
    conversation.scrollToLast();
  },
});

/*
 * THE THREE SIDES OF LEVELS 1 AND 2, EACH IN ONE PLACE. Several call sites below open or close a
 * level, and each has to move four things in step: the outer `#zoom-conversation` element's
 * visibility (which no longer belongs to `conversation` itself, see the host split above), the
 * conversation page, the passage page, and which thread the composer answers. Writing that out
 * at every call site is how one of them silently drifts.
 *
 * BOTH PAGES ARE ALWAYS TOLD. Level 1 and Level 2 share `#zoom-passage`, so whichever level is
 * being left must clear itself before the other paints -- otherwise the header a `hide()` clears
 * is the one the incoming `show()` just wrote.
 */
const hideLevels = (): void => {
  conversationHost.hidden = true;
  levelFootHost.hidden = true;
  conversation.hide();
  passagePage.hide();
  page.setComposerTarget(null);
};

/**
 * LEVELS 2 AND 3 ARE THE SAME PAGE AT A DIFFERENT NODE (board 22W-0), so they are the same three
 * statements here too: show the wrapper, stand the other level down, and hand the composer whatever
 * that node says it answers. `enter` is called AFTER the page has painted, which is what lets the
 * composer target be read off the page rather than guessed at from the hash.
 */
const showNode = (enter: () => void): void => {
  conversationHost.hidden = false;
  levelFootHost.hidden = false;
  passagePage.hide();
  enter();
  page.setComposerTarget(conversation.composerTarget());
};

// NO COMPOSER AT LEVEL 1 (§5): a composer belongs to a conversation, and here you have not chosen
// one yet. `setComposerTarget(null)` is what says so -- and it is not incidental, it is the whole
// difference between this level and the one below it.
const showPassage = (handle: string): void => {
  conversationHost.hidden = false;
  levelFootHost.hidden = true;
  conversation.hide();
  passagePage.show(handle);
  page.setComposerTarget(null);
};

const paint = (level: Level): void => {
  // Paint the level first; travel then exposes the real editor through its aperture at L1/L2.
  const atDocument = level.kind === "document" || level.kind === "people";
  editorHost.hidden = !atDocument;
  footHost.hidden = !atDocument;

  if (level.kind === "people") {
    hideStaff(); hideLevels(); page.setTrail([]);
    // Old #people links still open People over the document; new visits never change levels.
    if (people === null) openPeople();
    return;
  }
  hidePeople();

  if (level.kind === "staff") {
    hideLevels();
    staffHost.hidden = false;
    if (staff === null) {
      staff = mountStaffView({
        list: document.getElementById("staff-list")!,
        refusal: document.getElementById("staff-refusal")!,
        viewer: seat,
        selectedSeat: () => {
          const current = levelFromHash(location.hash);
          return current.kind === "staff" ? current.seat ?? "" : "";
        },
        hrefForSeat: seat => hashFor({ kind: "staff", seat }),
        setTrail: trail => page.setTrail(trail, "staff"),
        availability: () => availability,
      });
    } else staff.render();
    return;
  }
  hideStaff();

  const existing = document.getElementById("zoom-pending");

  existing?.remove();

  // EVERY LEVEL IS BUILT NOW. Was: `#p/` and `#c/` were real and `#t/` fell through to a
  // placeholder sentence. Level 3 is this same conversation page rendered at a turn, so it is one
  // more branch here and one more line in `showNode` -- not a component.
  if (level.kind === "passage") {
    // Same wait as the two branches below, for the same reason: a direct `#p/…` link can be opened
    // before `onRecordMounted` has fired even once.
    if (client === null) { hideLevels(); page.setTrail([]); return; }
    showPassage(level.handle);
    page.setTrail(passagePage.trail());
    return;
  }
  if (level.kind === "conversation" || level.kind === "turn") {
    // A direct `#c/…` or `#t/…` link can be opened before `onRecordMounted` has fired even once --
    // there is nothing to show yet, so this waits rather than reading through a null client.
    // `onRecordMounted` below re-paints the current level once it lands, which un-sticks this case.
    if (client === null) { hideLevels(); page.setTrail([]); return; }
    const handle = level.handle;
    showNode(level.kind === "turn"
      ? () => conversation.showTurn(handle)
      : () => conversation.show(handle));
    // The crumb's own segments. `conversation.trail()` is whatever the paint just produced, so it
    // can never disagree with the head on screen.
    page.setTrail(conversation.trail());
    return;
  }
  hideLevels();
  page.setTrail([]);
};

// Travel owns the editor's aperture across this synchronous paint. Its next-frame measurement
// runs after the router restores scroll, so the reverse needs no deferred paint.
const msOf = (name: string, fallback: number): number => {
  const raw = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  const value = raw.endsWith("ms") ? Number.parseFloat(raw)
    : raw.endsWith("s") ? Number.parseFloat(raw) * 1000
    : Number.NaN;
  return Number.isFinite(value) ? value : fallback;
};

const createTravel = () => mountPassageTravel({
  win: window,
  editorHost,
  // `#zoom-frame`, NOT `#zoom-conversation`: the crumb lives in `#zoom-topbar`, which is a SIBLING
  // of the page rather than a descendant of the conversation. Hooking the arrival one level up is
  // what lets the crumb take its place in the same sequence instead of needing a second mechanism.
  arrivalHost: document.getElementById("zoom-frame")!,
  headerOf: () => passageHost.hidden ? null : passageHost.querySelector<HTMLElement>(".zoom-convo-head"),
  duration: () => msOf("--travel", 240),
  suspended: () => pageHost.hasAttribute("aria-busy"),
  // `--ease-travel`, NOT `--ease`. The passage MOVES; everything else in this vocabulary fades.
  // `--ease` spends 77% of its distance in the first quarter, which is right for a fade and makes
  // a short flight imperceptible -- see the token's own note for the measurements.
  easing: () => getComputedStyle(document.documentElement).getPropertyValue("--ease-travel").trim()
    || "cubic-bezier(.4, 0, .2, 1)",
});

let travel = createTravel();
const createRouter = () => createLevelRouter({
  win: window,
  render: (level) => travel.render(level, paint),
  suspended: () => pageHost.hasAttribute("aria-busy"),
  scrollTop: () => window.scrollY,
  scrollTo: (top) => window.scrollTo(0, top),
});

let router = createRouter();
const up = (): boolean => {
  if (pageHost.hasAttribute("aria-busy")) return false;
  const target = conversation.composerTarget();
  if (router.current().kind === "turn" && target !== null) {
    return router.up({ kind: "conversation", handle: target.thread });
  }
  return router.up();
};
const recordTravel = mountRecordTravel(pageHost, () => {
  router.restore();
  travel.refresh();
  // Departure makes the page inert. Focus belongs after arrival releases it, or the browser
  // discards the request and the first keystroke never reaches the newborn headline.
  if (router.current().kind === "document") focusEmptyHeadline(editorHost);
});
let firstMount = true;

/*
 * ESCAPE'S OTHER HALF. The float consumes the first Escape by calling preventDefault() on the
 * document (select.ts explains why it cannot use bindDismissible); this bails on exactly that
 * signal, so one keypress never closes a transient AND changes level.
 *
 * At Level 0 with nothing open, `router.up()` returns false and this does nothing at all -- it
 * must not call history.back(), which would walk the reader out of the record entirely.
 */
const onEscape = (event: KeyboardEvent): void => {
  if (event.key !== "Escape" || event.defaultPrevented || pageHost.hasAttribute("aria-busy")) return;
  if (up()) event.preventDefault();
};
document.addEventListener("keydown", onEscape);

/*
 * THE RECORD IS AT THE PARENT PATH, AND bootShell MUST BE TOLD SO.
 *
 * This page is served from `/<record>/zoom/` so that its own relative `src`/`href` resolve to the
 * shared stylesheets and its own bundle -- but `bootShell` derives the record NAME from the
 * pathname it is given, and would read `<record>/zoom` and then fetch `/<record>/zoom/doc`, which
 * is a 404 and a page that never boots. Handing it the parent URL is what `ShellBootOptions.url`
 * is for: the document is fetched from `/<record>/`, while the page itself stays where its assets
 * are. The seat query rides along untouched.
 */
const recordUrl = new URL(location.href);
recordUrl.pathname = recordUrl.pathname.replace(/zoom\/?$/, "");

/*
 * A SEATLESS VISIT MUST SAY SO, AND THIS PAGE SILENTLY SWALLOWED THE ONE SENTENCE THAT DOES.
 *
 * `bootShell` resolves `null` without mounting when the URL carries no `?as=<seat>`
 * (boot.ts:171-174, "Reading as a seat is how Colophon works…") and when the record name cannot be
 * read from the route. It says which by writing into `#boot-status` or `#refusal` -- and BOTH of
 * those live inside this page's `#zoom-boot-hosts`, which `zoom.css:15` sets `display: none`. The
 * classic shell prints the same sentence in its own layout and is fine; this page inherited those
 * elements as inert boot stubs and hid them, so a reader arriving without a seat got a blank
 * reading column and no way at all to learn why. Found in the field, 2026-09-08, on a real host.
 *
 * The message is READ BACK from whichever host boot.ts wrote, never re-stated here: one copy of
 * that sentence, owned by the module that decides it, so a later change to the wording -- or to
 * the reasons for refusing -- cannot leave this page confidently saying something else.
 */
const bootDidNotMount = (): void => {
  const said = [document.getElementById("refusal"), document.getElementById("boot-status")]
    .map((host) => host?.textContent?.trim() ?? "")
    .find((text) => text !== "" && text !== "Loading…");
  const blocked = pageHost.appendChild(document.createElement("p"));
  blocked.id = "zoom-blocked";
  blocked.textContent = said ?? "This record could not be opened.";
};

void bootShell(page.mount, {
  onLoadStage: (stage) => window.dispatchEvent(new CustomEvent("colophon:load-progress", { detail: { stage } })),
  url: recordUrl,
  /*
   * THE RECORD INDEX, AND ONLY THE INDEX (0.107.0). Record links resolve against it. This page used
   * to pass no shelf at all -- correctly declining the shelf's UI, and incidentally the index with
   * it -- so every `[[record]]` here rendered as unresolved and could not be followed, on every
   * version of this page. Without `?as=` there is no reading to resolve against, as on the classic
   * page, so none is mounted.
   */
  shelf: shelfIndex,
  pathForRecord: (name) => `/${name.split("/").filter(Boolean).map(encodeURIComponent).join("/")}/zoom/`,
  recordTravel,
  /*
   * ...AND THE SAME STRIP, FOR EVERY LATER READING OF THE PATH. `url` above answers "where is the
   * record fetched from" once, at boot; `bootShell`'s record navigator asks the LIVE
   * `location.pathname` the same question on every popstate -- which is every Escape climb and
   * every browser Back on this page. Without this it read `/r/zoom/` as a record named `r/zoom`,
   * decided the reader had swapped records, and re-mounted the editor under that name: measured
   * on a real record on 2026-09-10, where the crumb went from `r` to `r/zoom` on the first climb.
   * One transform, named once, used by both.
   */
  routePath: (pathname) => pathname.replace(/zoom\/?$/, ""),
  // Spec §3: the margin and its previews retire at this level. The zoom page's own `.zthread`
  // mark is already the door -- a click zooms to the conversation -- so the classic-shell
  // hovercard would be duplicate chrome, and it was observed painting on top of the
  // conversation's own first turn at Level 2. See links.ts's `anchorPreview` doc for the full
  // reasoning; the classic page keeps the default (`true`) untouched.
  anchorPreview: false,
  // AND NEITHER IS THE ACTIVE-ANCHOR WASH (defect found by looking, 2026-09-09). Board PK-0 rules
  // that the `--highlight` wash on an anchor means "the thread's card is open, hovered, or focused
  // in the margin" -- there are no cards on this page, so it asserts something untrue. It could
  // never fire here before marks became editable, because a click on marked text zoomed away in
  // the same tick and hid the washed anchor before the frame painted. See `mountConversation`'s
  // `activeAnchor` doc for the full reasoning; the classic page keeps the default (`true`).
  activeAnchor: false,
  onPresence: rows => { present = rows; page.setPresence(rows); conversation.refresh(); people?.refresh(); },
  onAvailability: rows => { availability = rows; conversation.refresh(); staff?.render(); people?.refresh(); },
  onGranted: page.setGranted,
  // REFUSALS ARE SAID IN THE PAGE (2026-09-14). Read-only up front when this seat holds no grant;
  // a refused write in the door's own words with the unsaved count. Both through the one line.
  onReadOnly: (state) => {
    if (state === null) line.clear("read-only");
    else line.say("read-only", readOnlyLine(seat, state.members));
  },
  onWriteFailure: (reason, pending) => line.say("not-saved", notSavedLine(reason, pending)),
  onWriteHealthy: () => line.clear("not-saved"),
  // ROW 145: a delete that did not take is said in words; the line goes when a holder writes again.
  onLostDeletes: (lost, doc) => {
    if (lost === null) line.clear("lost-delete");
    else line.say("lost-delete", lostDeleteLine(lost, doc));
  },
  onWorking: (claims) => { working = claims; conversation.refresh(); people?.refresh(); },
  onRecordClosed: () => {
    hidePeople(); currentRecord = null;
    availability = null; present = []; working = [];
    // A closed record takes its conditions with it; the next open says its own.
    line.clear("read-only");
    line.clear("not-saved");
    line.clear("lost-delete");
    hideStaff();
    router.destroy();
    travel.destroy();
    client = null;
    hideLevels();
    page.closed();
  },
  onRecordRenamed: (name) => { currentRecord = name; page.opened(name, client!); },
  onRecordMounted: ({ name, client: opened }) => {
    currentRecord = name;
    client = opened;
    page.opened(name, opened);
    if (firstMount) {
      firstMount = false;
      travel.render(router.current(), paint);
      if (router.current().kind === "document") focusEmptyHeadline(editorHost);
    } else {
      // The old level belongs to the departed record; initialize from the arriving URL.
      travel = createTravel();
      router = createRouter();
    }
    // Restore only after the arriving editor and its level have been laid out.
    router.restore();
  },
  openThread: (handle) => router.go({ kind: "conversation", handle }),
}).then((mounted) => {
  shell = mounted;
  if (mounted === null) {
    bootDidNotMount();
    window.dispatchEvent(new CustomEvent("colophon:load-error", {
      detail: { message: document.getElementById("zoom-blocked")?.textContent },
    }));
  } else {
    window.dispatchEvent(new Event("colophon:ready"));
  }
}).catch((error: unknown) => {
  const message = error instanceof Error ? error.message : "This record could not be opened.";
  const blocked = pageHost.appendChild(document.createElement("p"));
  blocked.id = "zoom-blocked";
  blocked.textContent = message;
  window.dispatchEvent(new CustomEvent("colophon:load-error", { detail: { message } }));
});

window.addEventListener("pagehide", () => {
  hidePeople();
  hideStaff();
  document.removeEventListener("keydown", onEscape);
  recordTravel.destroy();
  router.destroy();
  travel.destroy();
  conversation.destroy();
  passagePage.destroy();
  passageHeader.destroy();
  page.destroy();
});
