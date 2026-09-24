// The conversation view: the turns said about a passage. Spec §5, board 1PH-0 (numbers) and
// 1VN-0 (the disc/name precedent, run spacing). The PASSAGE itself left this file for
// `../passage-header.ts` (passage-door design §4) -- see `renderConversation` below.
//
// Three dresses, one hue -- `discKindFor` (../topbar.ts) is the one rule for that, shared here
// rather than re-derived: it's a pure (seat, self) -> kind function with no coupling to pixel
// size, and both surfaces already emit the identical `zoom-disc-${kind}` class. This file's
// discs render at 20px, the sidebar's at 22px, but that's a CSS fact, not a logic fact.
//
// The name prints on EVERY turn now (owner finding, 2026-09-08): gating the render on
// `Turn.showName` left a bare disc and a floating date on every continuation turn -- an empty row
// a real 29-reply thread showed six times over. `showName`/`turns.ts` still compute first-
// appearance correctly and stay -- it is still true information -- this file just no longer acts
// on it to hide the name.

import { replyPlacement, type AgentWorkClaim } from "../../../agent-work.ts";
import { renderSuggestionGroup, type AttachedSuggestion } from "./decision.ts";
import { bindAttachmentStatus } from "@zettel/island-figure";
import { type Reply, blocksToHtml } from "@zettel/marginalia";
import { discKindFor } from "../topbar.ts";
import { replyCountLabel } from "./branch.ts";
import { clockTime, shortTime } from "./times.ts";
import type { Turn } from "./turns.ts";
import type { Shelf } from "../../../../../zettel-cli/src/shelf-names.ts";
import { renderRecordMentions } from "./record-mentions.ts";

/**
 * LEVEL 3's HEAD (board 22W-0): "the turn itself, in full -- same disc, name, body -- with its
 * date spelled out because the branch may span days". Same builder as every other turn, so the
 * dress cannot drift between the levels; only the time and the top margin differ, and both are
 * carried here rather than by a second component.
 */
export interface BranchHead {
  readonly turn: Turn;
  /** The date, spelled out ("Tuesday 2 September" / "Today"), in place of the turn's clock. */
  readonly date: string;
  /** "3 replies · Tuesday 2 September". Empty draws no rule -- a head nobody has answered. */
  readonly rule: string;
}

export interface ConversationModel {
  readonly shelf?: Shelf | null;
  readonly openRecord?: (name: string) => void;
  readonly turns: readonly Turn[];
  readonly suggestions?: ReadonlyMap<string, readonly AttachedSuggestion[]>;
  readonly decide?: (handle: string, verb: "accept" | "reject") => void;
  readonly absences?: ReadonlyMap<string, readonly { seat: string; label: string }[]>;
  readonly staffSeat?: (seat: string) => void;
  readonly working?: readonly AgentWorkClaim[];
  readonly self: string;
  /** Flat branch size on the main list; zero inside a branch. */
  readonly replies: (handle: string) => number;
  readonly reference?: (handle: string) => Reply | null;
  /** Zoom into a turn. Called with the handle the door names. */
  readonly open: (handle: string) => void;
  /** Open a top-level thread, or quote a member into its existing composer. */
  readonly answer: ((handle: string) => void) | null;
  /** Level 3's head, or null at Level 2 where the passage header is the head instead. */
  readonly head: BranchHead | null;
}

// The whole seat identifies the author: shortening cc/board to cc hides which agent spoke.
export const displayFormOf = (seat: string): string => seat;

const zoomInitialOf = (seat: string): string => (seat[0] ?? "?").toUpperCase();

const buildDisc = (doc: Document, author: string, self: string): HTMLElement => {
  const kind = discKindFor(author, self);
  const disc = doc.createElement("span");
  disc.className = `zoom-disc zoom-disc-${kind}`;
  disc.textContent = zoomInitialOf(author);
  // The seat is the disc's second level -- the initial alone names nobody.
  disc.title = author;
  // Same treatment as topbar.ts:118 -- a `title` on a `<span>` gives a screen reader nothing.
  disc.setAttribute("aria-label", kind === "you" ? `You, ${author}` : author);
  return disc;
};

/**
 * "N replies ›" -- the reply summary, and a DOOR (spec §3, board 22W-0). A real `<button>`, for
 * the same reason `passage-page.ts`'s row is one: it is the only keyboard route into the level
 * below, and a `<span>` with a click handler is not reachable by a keyboard at all.
 *
 * `fence.test.ts` used to pin that this file constructs no button or anchor, because Level 3 did
 * not exist and "a door that goes nowhere is worse than no door". Level 3 exists now, so that
 * fence is inverted rather than deleted: it pins that the door carries the handle it opens.
 */
const buildRepliesDoor = (
  doc: Document, handle: string, count: number, open: (handle: string) => void, working: readonly AgentWorkClaim[],
): HTMLElement => {
  const node = doc.createElement("button");
  node.type = "button";
  node.className = "zoom-turn-replies";
  node.dataset["turn"] = handle;
  const activity = working.map((claim) => `${displayFormOf(claim.seat)} is working on a reply…`).join(" · ");
  node.textContent = [replyCountLabel(count), activity].filter(Boolean).join(" · ") + " ›";
  node.onclick = () => open(handle);
  return node;
};

/**
 * "Reply" -- the act that makes a branch, beside the door that opens one.
 *
 * TWO VERBS ON ONE ROW, AND THEY MUST NOT READ AS ONE. "N replies ›" goes DOWN into a branch that
 * exists; this MAKES one. Board 2B8-0 puts them side by side and keeps them apart the way this
 * page keeps everything apart -- by hue, not by a container: the door is `--ink-muted` (it counts
 * something), the act is `--identity` (it is a thing you do to a person's turn). The chevron is
 * the door's own second tell.
 */
const buildReplyAction = (
  doc: Document, handle: string, answer: (handle: string) => void,
): HTMLElement => {
  const node = doc.createElement("button");
  node.type = "button";
  node.className = "zoom-turn-reply";
  node.dataset["turn"] = handle;
  node.textContent = "Reply";
  node.onclick = () => answer(handle);
  return node;
};

const buildTurn = (
  doc: Document, turn: Turn, model: ConversationModel, timeText?: string,
): HTMLElement => {
  const { reply } = turn;
  const self = model.self;
  const article = doc.createElement("article");
  article.className = "zoom-turn";
  article.dataset["run"] = turn.startsRun ? "start" : "same";
  // WHICH TURN THIS IS, ON THE TURN ITSELF (spec §11). Not decoration and not a duplicate of the
  // reply-count door's own `data-turn`: that one names the turn the door OPENS ONTO, which is this
  // turn only by coincidence of the door being on it, and it is absent on every turn nobody has
  // answered. `renderConversation` below reads this one back off the DOM it is about to replace,
  // which is the only surviving record of what the reader already had on screen.
  article.dataset["handle"] = reply.handle;
  article.setAttribute("aria-label", `Reply by ${displayFormOf(reply.author)}`);
  // A continuation prints no clock (§5 run rule, below), and this used to be the article's native
  // `title` -- the one way a reader could still find out when it was said. The tooltip is gone
  // (2026-09-24), so the time moves here and zoom.css reveals it on hover in the same grid cell
  // the printed clock uses. Set on every turn: the CSS only draws it when no clock was printed.
  article.dataset["time"] = shortTime(turn.time);

  article.append(buildDisc(doc, reply.author, self));

  // Printed on EVERY turn (owner finding, 2026-09-08), not gated on `turn.showName` any more --
  // see the file header. `showName` still exists and is still correct; this file just stopped
  // asking it.
  const name = doc.createElement("span");
  name.className = "zoom-turn-name";
  name.textContent = displayFormOf(reply.author);
  // The full seat is the title (spec §5) -- same second-level treatment as the disc just above.
  name.title = reply.author;
  article.append(name);

  const body = doc.createElement("div");
  body.className = "zoom-turn-body";
  if (reply.deleted) {
    body.textContent = "retracted";
  } else {
    // `blocksToHtml` returns HTML it has already escaped (text escaped, hrefs SAFE_URL-checked).
    // Assigning it to innerHTML is its intended use -- re-escaping or string-building around it
    // would double-escape marks and mention chips.
    body.innerHTML = blocksToHtml(reply.blocks, { selfSeat: self });
    bindAttachmentStatus(body);
    // Spec §5: "One hue; the difference is shape, never a palette" -- the same law stated for
    // discs, and mentions are chips too. `chipHtml` (packages/marginalia/reply-render.ts) writes
    // a per-agent `style="color: ${agentColor(seat)}"` on every mention -- correct for the margin
    // pane, which wants colour-as-identity, but a violation of this page's one-hue law. Rather
    // than fork `chipHtml` (a shared package function other surfaces still want multi-hue from),
    // this page strips the inline colour it wrote so `.zoom-turn-body .mention`'s own CSS rule
    // (--identity, zoom.css) decides it instead.
    for (const chip of body.querySelectorAll<HTMLElement>(".mention")) {
      chip.style.removeProperty("color");
      chip.title = chip.dataset["seat"] ?? "";
      // Mentions, like author labels, identify the whole seat.
      chip.textContent = `@${chip.title}`;
    }
    if (model.shelf) renderRecordMentions(body, model.shelf);
  }
  const reference = model.reference?.(reply.handle);
  if (reference) {
    const link = doc.createElement("button");
    link.type = "button";
    link.className = "zoom-turn-reference";
    link.textContent = `${displayFormOf(reference.author)} · ${reference.deleted ? "retracted" : reference.text.replace(/\s+/gu, " ").slice(0, 120)}`;
    link.onclick = () => model.open(reference.handle);
    body.prepend(link);
  }
  article.append(body);

  // Spec §5: "A second turn in a run prints no time -- it is the turn's second level." The name
  // rule above prints on every turn regardless (2026-09-08 amendment); the run boundary still
  // governs the clock, which is why this is gated on `startsRun` and the name element above is
  // not.
  //
  // `|| dayLabel !== undefined` is a RULING (2026-09-08), not a reading: §5 states the run rule
  // and the day rule as separate bullets and never says which wins when one turn is both -- a
  // speaker's run carrying over midnight. Suppression is a redundancy saving, justified because a
  // continuation sits directly beneath its predecessor. A day rule destroys that redundancy: it
  // announces that time has passed, and a turn printed under "Monday 7 September" with no clock is
  // the one place on this page a reader most needs one. So the day boundary wins. Reverting this
  // is one clause if Julian rules otherwise.
  //
  // `timeText` is the HEAD's override (board 22W-0: its date spelled out, because a branch may
  // span days), and it also forces the element to exist -- a head prints when it was said whether
  // or not it happens to start a run.
  //
  // RULED AGAIN 2026-09-24. The hover-affordance work deleted this gate, to recover the time that
  // a continuation used to expose only through the article's native tooltip. Julian saw the result
  // -- a run of three replies stamped 16:42, 16:42, 16:42 -- and ruled the run rule stands. The
  // run start two lines up already carries the clock; repeating it is the redundancy §5 removes.
  if (timeText !== undefined || turn.startsRun || turn.dayLabel !== undefined) {
    const time = doc.createElement("span");
    time.className = "zoom-turn-time";
    time.textContent = timeText ?? clockTime(turn.time);
    time.title = shortTime(turn.time);
    article.append(time);
  }

  // One door per turn: its branch summary, or Reply disclosed on hover/focus.
  const suggestions = model.suggestions?.get(reply.handle) ?? [];
  if (suggestions.length > 0) article.append(renderSuggestionGroup(doc, suggestions, model.decide));
  const working = (model.working ?? []).filter((claim) => replyPlacement(claim) === reply.handle);
  const replies = model.replies(reply.handle);
  const answer = model.answer;
  const actions: HTMLElement[] = [];
  if (answer !== null && !reply.deleted && replies === 0 && working.length === 0) actions.push(buildReplyAction(doc, reply.handle, answer));
  // THE DOOR DOWN, AND ONLY WHEN THERE IS SOMETHING BEHIND IT. A turn nobody has answered gets no
  // row at all -- spec §3's three contracted forms are each "a door down", so a row that opened
  // onto nothing would be a fourth thing that merely looks like one.
  if (replies > 0 || working.length > 0) actions.push(buildRepliesDoor(doc, reply.handle, replies, model.open, working));
  if (actions.length > 0) {
    const row = doc.createElement("div");
    row.className = "zoom-turn-actions";
    row.append(...actions);
    article.append(row);
  }

  for (const absent of model.absences?.get(reply.handle) ?? []) {
    const door = doc.createElement("button");
    door.type = "button";
    door.className = "zoom-turn-absence";
    door.append(buildDisc(doc, absent.seat, self), doc.createTextNode(`${absent.seat} · ${absent.label} ›`));
    door.addEventListener("click", () => model.staffSeat?.(absent.seat));
    article.append(door);
  }
  return article;
};

const buildWorking = (doc: Document, claim: AgentWorkClaim, self: string): HTMLElement => {
  const row = doc.createElement("div");
  row.className = "zoom-working";
  row.dataset["seat"] = claim.seat;
  row.setAttribute("role", "status");
  row.append(buildDisc(doc, claim.seat, self));
  const label = doc.createElement("span");
  label.textContent = `${displayFormOf(claim.seat)} is working on a reply…`;
  label.title = claim.seat;
  row.append(label);
  return row;
};

/**
 * The head, built by the SAME `buildTurn` as every other turn (board 22W-0: "same dress one level
 * down"), then given the two things that make it a head: its date spelled out in place of the
 * clock, and `data-head` for the margin -- nothing sits above it but the crumb.
 */
const buildHead = (doc: Document, model: ConversationModel, head: BranchHead): HTMLElement => {
  // NO DOOR ON THE HEAD, AND THIS WAS FOUND BY LOOKING (2026-09-09, at 1440 against a real
  // record). Built through the plain `buildTurn` the head arrived carrying its own "2 replies ›"
  // row -- a door onto the page the reader is already standing on. `router.go` no-ops on an
  // identical hash, so it was a dead control saying the same thing as the rule 20px beneath it,
  // which already reads "2 replies · Today". A level shows its children; the head's children ARE
  // the page, so from here they are not behind a door at all.
  // NO DOOR AND NO REPLY ON THE HEAD. The door would open onto the page the reader is standing
  // on; the Reply would target the composer at the turn the composer is already targeting.
  const article = buildTurn(doc, head.turn, { ...model, replies: () => 0, answer: null, working: [] }, head.date);
  article.dataset["head"] = "";
  return article;
};

/**
 * "3 replies · Tuesday 2 September" (board 22W-0: "One rule, then replies. The rule carries the
 * count and the first day"). Further day changes get an ordinary `.zoom-day-rule`, which is
 * already what `turnsOf` produces: it seeds the first resolved turn's day WITHOUT drawing a rule,
 * so this one says it instead and nothing is said twice.
 */
const buildBranchRule = (doc: Document, label: string): HTMLElement => {
  const rule = doc.createElement("div");
  rule.className = "zoom-branch-rule";
  rule.textContent = label;
  return rule;
};

// Spec §5: "day rules (a hairline with 'Tuesday 2 September' / 'Today') between days." One
// per turn that carries a `dayLabel` (turns.ts computes which -- the first turn of each
// calendar day, including the very first turn overall), rendered immediately before it.
const buildDayRule = (doc: Document, label: string): HTMLElement => {
  const rule = doc.createElement("div");
  rule.className = "zoom-day-rule";
  rule.textContent = label;
  return rule;
};

// Animate only new peer turns on a continuing page; first paints and level changes stay still.
/** What a rendered page is, for the one purpose of asking whether the next one is the same page. */
interface Showing {
  /** Every turn's handle, the head's included. */
  readonly handles: ReadonlySet<string>;
  /** The head's handle at Level 3; `null` at Level 2, where the passage header is the head. */
  readonly head: string | null;
}

const showingOf = (turns: readonly HTMLElement[]): Showing => ({
  handles: new Set(turns.map((turn) => turn.dataset["handle"]).filter((h) => h !== undefined)),
  head: turns.find((turn) => turn.dataset["head"] !== undefined)?.dataset["handle"] ?? null,
});

/** The page currently on screen, keyed by durable reply handle. */
const onScreenIn = (host: HTMLElement): Showing =>
  showingOf([...host.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")]);

/**
 * Stamp `data-arrived` on the turns that are genuinely arriving into a page the reader already
 * has open. Called before insertion, so the CSS animation begins with the element's first frame.
 */
const markArrivals = (onScreen: Showing, built: readonly HTMLElement[]): void => {
  const next = showingOf(built);
  // Exclusions 2 and 3 are one clause, because they are one idea: this render continues what is on
  // screen only if it is the same page and still contains all of it.
  //
  // THE HEAD IS PART OF "THE SAME PAGE", AND THE SUBSET TEST ALONE DOES NOT COVER IT. Zooming from
  // a conversation with exactly ONE top-level turn into that turn's branch passes the subset test
  // -- the one turn on screen is still on screen, as the head -- so every reply beneath it would
  // arrive as if it had just been said. Comparing the head as well is what makes exclusion 3 hold
  // at every width of conversation instead of only at the wide ones a test happens to use.
  const continues = onScreen.head === next.head
    && onScreen.handles.size > 0
    && [...onScreen.handles].every((handle) => next.handles.has(handle));
  if (!continues) return;
  for (const turn of built) {
    const handle = turn.dataset["handle"];
    if (handle === undefined || onScreen.handles.has(handle)) continue;
    // Exclusion 1, read off the SAME hook the page's own CSS uses for "this one is yours"
    // (`.zoom-turn:has(.zoom-disc-you)`, zoom.css) rather than re-deriving it from a seat string.
    // `discKindFor` is the one rule for that comparison and `buildDisc` has already applied it;
    // asking `author === self` a second time here is how the two answers get to disagree.
    if (turn.querySelector(".zoom-disc-you") !== null) continue;
    turn.dataset["arrived"] = "";
    // The ARRIVAL ENDS ITSELF: the turn drops the stamp when its own animation ends, not when the
    // next render happens to rebuild it. A second refresh right after a reply lands (the record
    // event, then presence) used to strip the stamp mid-animation and the turn popped in.
    const settle = (event: AnimationEvent): void => {
      if (event.target !== turn || (event.type === "animationend" && event.animationName !== "zoom-turn-ink")) return;
      delete turn.dataset["arrived"];
      turn.removeEventListener("animationend", settle);
      turn.removeEventListener("animationcancel", settle);
    };
    turn.addEventListener("animationend", settle);
    turn.addEventListener("animationcancel", settle);
  }
};

// Leaving an unchanged child connected preserves native selection, focus and animation state.
const reconcileChildren = (host: HTMLElement, children: readonly Element[]): void => {
  const keep = new Set(children);
  for (const child of [...host.children]) if (!keep.has(child)) child.remove();
  for (const [index, child] of children.entries()) {
    const current = host.children[index] ?? null;
    if (current !== child) host.insertBefore(child, current);
  }
};

/*
 * ONE PAGE, RENDERED AT A NODE (board 22W-0). At Level 2 the head is the passage, which left this
 * file with `passage-header.ts` (passage-door design §4) -- a permanent sibling of this host,
 * so live refreshes leave the pinned header alone. At Level 3 the head is A TURN.
 * Reuse its article and unchanged ink across levels; a new
 * article with the same words cannot give the eye anything continuous to follow.
 *
 * There is no branch component. The difference between the two levels is `model.head` and which
 * replies `conversation/mount.ts` put in `model.turns` -- nothing else on this page changes.
 */
export const renderConversation = (host: HTMLElement, model: ConversationModel): void => {
  // Bodies survive equal repaints; delegation keeps their navigation on the current model.
  host.onclick = (event) => {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const mention = target.closest<HTMLElement>(".record-link[data-record]");
    if (mention) model.openRecord?.(mention.dataset["record"]!);
  };
  const doc = host.ownerDocument;
  // Read before building so only genuinely new turns enter.
  const onScreen = onScreenIn(host);
  const turns = model.turns.flatMap((turn) => {
    const built = buildTurn(doc, turn, model);
    return turn.dayLabel === undefined ? [built] : [buildDayRule(doc, turn.dayLabel), built];
  });
  const head = model.head === null
    ? []
    : [buildHead(doc, model, model.head), ...(model.head.rule === "" ? [] : [buildBranchRule(doc, model.head.rule)])];
  markArrivals(onScreen, [...head, ...turns]);
  const existing = new Map([...host.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")]
    .map((turn) => [turn.dataset["handle"], turn]));
  const working = (model.working ?? []).filter((claim) => replyPlacement(claim) === (model.head?.turn.reply.handle ?? null))
    .map((claim) => {
      const built = buildWorking(doc, claim, model.self);
      const old = [...host.querySelectorAll<HTMLElement>(".zoom-working")].find((row) => row.dataset["seat"] === claim.seat);
      return old?.isEqualNode(built) ? old : built;
    });
  reconcileChildren(host, [...head, ...turns, ...working].map((built) => {
    const original = existing.get(built.dataset["handle"]);
    if (original === undefined) return built;
    existing.delete(built.dataset["handle"]);
    // Keep connected ink and controls. Refresh handlers without replacing focused buttons.
    const children = [...built.children].map((child) => {
      const old = [...original.children].find((node) => node.className === child.className);
      if (child.className === "zoom-suggestions" && old instanceof HTMLElement) {
        const rows = [...child.children].map((row) => {
          const handle = (row as HTMLElement).dataset["proposal"];
          const previous = [...old.children].find((node) => handle === undefined
            ? node.tagName === row.tagName : (node as HTMLElement).dataset["proposal"] === handle);
          return previous?.isEqualNode(row) ? previous : row;
        });
        old.setAttribute("aria-label", child.getAttribute("aria-label")!);
        reconcileChildren(old, rows);
        return old;
      }
      if (child.className === "zoom-turn-actions" && old instanceof HTMLElement) {
        const buttons = [...child.children].map((button) => {
          const previous = old.querySelector<HTMLElement>(`.${button.className}`);
          if (previous === null) return button;
          previous.onclick = (button as HTMLElement).onclick;
          if (previous.textContent !== button.textContent) previous.textContent = button.textContent;
          return previous;
        });
        reconcileChildren(old, buttons);
        return old;
      }
      return old?.isEqualNode(child) ? old : child;
    });
    reconcileChildren(original, children);
    for (const key of ["run", "head", "arrived"]) {
      const value = built.dataset[key];
      // `arrived` is only ever ADDED by a render; its removal belongs to the turn's own animation.
      if (value === undefined) { if (key !== "arrived") delete original.dataset[key]; }
      else original.dataset[key] = value;
    }
    return original;
  }));
};
