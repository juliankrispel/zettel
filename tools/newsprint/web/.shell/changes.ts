import type { Client } from "@zettel/collaboration";
import { activityNoun, type ActivityKind } from "../activity.ts";
import {
  createAttributionIndexCache,
  formatClaimedTime,
  mastheadAttribution,
} from "../attribution.ts";
import { actInk, sectionCounts, type ChangeAct } from "../changes.ts";
import type { MinimapMount } from "./minimap.ts";
import { bindDismissible } from "./transient.js";

export interface ChangesMount {
  refresh(): void;
  destroy(): void;
}

export interface ChangesOptions {
  readonly document?: Document;
  readonly now?: () => number;
}

export interface PeerBurst {
  readonly seat: string;
  readonly agentShaped: boolean;
  readonly acts: readonly ChangeAct[];
}

/** Split before hiding the reader, so A → reader → A stays two bursts. */
export const peerBursts = (
  acts: readonly ChangeAct[],
  reader: string,
  readFiles: ReadonlySet<string>,
): readonly PeerBurst[] => {
  const runs: ChangeAct[][] = [];
  for (const act of acts) {
    const run = runs.at(-1);
    if (run === undefined || run[0]!.seat !== act.seat) runs.push([act]);
    else run.push(act);
  }
  return runs.flatMap((run): PeerBurst[] => {
    if (run[0]!.seat === reader) return [];
    const unseen = run.filter((act) => !readFiles.has(act.file));
    return unseen.length === 0 ? [] : [{
      seat: run[0]!.seat,
      agentShaped: run[0]!.agentShaped,
      acts: unseen,
    }];
  });
};

const make = <K extends keyof HTMLElementTagNameMap>(
  doc: Document,
  tag: K,
  className: string,
): HTMLElementTagNameMap[K] => {
  const element = doc.createElement(tag);
  element.className = className;
  return element;
};

const seat = (doc: Document, name: string, agentShaped: boolean): HTMLSpanElement => {
  const element = make(doc, "span", `changes-seat${agentShaped ? " is-agent" : ""}`);
  element.textContent = name;
  return element;
};

const list = (items: readonly string[]): string =>
  new Intl.ListFormat("en", { style: "long", type: "conjunction" }).format(items);

const burstSummary = (burst: PeerBurst): string => {
  const byKind = new Map<ActivityKind, ChangeAct[]>();
  for (const act of burst.acts) {
    const acts = byKind.get(act.kind) ?? [];
    acts.push(act);
    byKind.set(act.kind, acts);
  }
  return list([...byKind].map(([kind, acts]) => {
    const sections = sectionCounts(acts.flatMap((act) => act.blocks))
      .filter(({ label }) => label !== "Before the first heading")
      .map(({ label }) => label);
    return `${acts.length} ${activityNoun(kind, acts.length)}${sections.length === 0 ? "" : ` in ${list(sections)}`}`;
  }));
};

const cloneReading = (element: HTMLElement): HTMLElement => {
  const clone = element.cloneNode(true) as HTMLElement;
  clone.setAttribute("inert", "");
  for (const node of [clone, ...clone.querySelectorAll<HTMLElement>("*")]) {
    node.removeAttribute("id");
    node.removeAttribute("contenteditable");
    node.removeAttribute("tabindex");
  }
  for (const control of clone.querySelectorAll("button, input, textarea, select")) control.remove();
  return clone;
};

const stylesheet = (doc: Document): HTMLLinkElement => {
  const found = doc.head.querySelector<HTMLLinkElement>('link[data-shell-changes=""]');
  if (found !== null) return found;
  const link = doc.createElement("link");
  link.rel = "stylesheet";
  link.href = "./changes.css";
  link.dataset["shellChanges"] = "";
  doc.head.append(link);
  return link;
};

const timeLabel = (doc: Document, act: ChangeAct, now: number): HTMLTimeElement => {
  const claim = formatClaimedTime(act.claimedTime, now, "proportional");
  const time = make(doc, "time", "changes-time");
  time.textContent = claim.text;
  time.title = claim.exact;
  if (act.claimedTime !== undefined) time.dateTime = claim.exact;
  return time;
};

const changedElements = (
  doc: Document,
  editor: HTMLElement,
  acts: readonly ChangeAct[],
): readonly { readonly element: HTMLElement; readonly key: string; readonly acts: readonly ChangeAct[] }[] => {
  const byKey = new Map<string, { element: HTMLElement; acts: ChangeAct[] }>();
  for (const act of acts) {
    for (const block of act.blocks) {
      const element = doc.getElementById(block.handle);
      if (!(element instanceof HTMLElement) || !editor.contains(element)) continue;
      const found = byKey.get(block.key) ?? { element, acts: [] };
      found.acts.push(act);
      byKey.set(block.key, found);
    }
  }
  return [...byKey].map(([key, value]) => ({ key, ...value })).sort((a, b) => {
    if (a.element === b.element) return 0;
    return a.element.compareDocumentPosition(b.element) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1;
  });
};

export const mountChanges = (
  shell: { readonly client: Client } | null,
  minimap: MinimapMount | null,
  opts: ChangesOptions = {},
): ChangesMount | null => {
  if (shell === null || minimap === null) return null;
  const doc = opts.document ?? document;
  const win = doc.defaultView;
  const editor = doc.getElementById("editor");
  const region = doc.getElementById("document-region");
  const host = doc.getElementById("changes-host");
  const settings = doc.getElementById("settings");
  const themeHost = doc.getElementById("theme-control-host");
  if (
    win === null
    || !(editor instanceof HTMLElement)
    || !(region instanceof HTMLElement)
    || !(host instanceof HTMLElement)
    || !(settings instanceof HTMLDetailsElement)
    || !(themeHost instanceof HTMLElement)
  ) return null;

  const style = stylesheet(doc);
  const client = shell.client;
  const now = opts.now ?? Date.now;
  const attributionIndex = createAttributionIndexCache();
  const initial = minimap.changes().acts;
  const awayFiles = new Set(initial
    .filter((act) => act.seat !== client.agent && !minimap.readFiles.has(act.file))
    .map((act) => act.file));
  const ink = new Map<string, ReturnType<typeof actInk>>();
  let showAll = false;
  let cardOpen = false;
  let cardOpener: "menu" | "indicator" | null = null;
  let currentBursts: readonly PeerBurst[] = [];
  let frame = 0;

  const byline = make(doc, "header", "changes-byline");
  byline.setAttribute("aria-label", "Document authorship and revision");
  const arrival = make(doc, "section", "changes-arrival");
  arrival.setAttribute("aria-label", "Changes since your last visit");
  editor.before(byline, arrival);

  const cardId = "changes-popover";
  doc.getElementById(cardId)?.remove();
  const card = make(doc, "section", "changes-card");
  card.id = cardId;
  card.setAttribute("popover", "auto");
  card.setAttribute("aria-label", "Changes from other hands");
  doc.body.append(card);

  const menu = make(doc, "span", "changes-settings-menu");
  const menuButton = make(doc, "button", "changes-menu-open");
  menuButton.type = "button";
  menuButton.textContent = "Changes";
  menuButton.setAttribute("popovertarget", cardId);
  menuButton.addEventListener("click", () => { cardOpener = "menu"; });
  settings.insertBefore(menu, themeHost);
  menu.append(themeHost, menuButton);

  const returnToCardOpener = (): void => {
    const opener = cardOpener === "menu" ? menuButton
      : cardOpener === "indicator" ? host.querySelector<HTMLElement>(".changes-indicator") : null;
    cardOpener = null;
    opener?.focus();
  };
  const cardDismissal = bindDismissible(card, () => card.hidePopover(), returnToCardOpener);

  const inkFor = (act: ChangeAct) => {
    const found = ink.get(act.file);
    if (found !== undefined) return found;
    const built = actInk(act, client);
    ink.set(act.file, built);
    return built;
  };

  const paintInk = (body: HTMLElement, burst: PeerBurst): void => {
    if (body.childElementCount > 0) return;
    for (const act of burst.acts) {
      for (const passage of inkFor(act)) {
        const row = make(doc, "div", "changes-ink");
        const before = make(doc, "del", "changes-ink-before");
        before.textContent = passage.before;
        const after = make(doc, "ins", "changes-ink-after");
        after.textContent = passage.after;
        row.append(before, after);
        body.append(row);
      }
    }
    if (body.childElementCount === 0) body.textContent = "No body ink in this act.";
  };

  const paintCard = (bursts: readonly PeerBurst[], own: number): void => {
    const title = make(doc, "h2", "changes-card-title");
    title.textContent = "Changes · since you were last here";
    const rows = make(doc, "div", "changes-card-rows");
    if (bursts.length === 0) {
      const empty = make(doc, "p", "changes-empty");
      empty.textContent = "Nothing new from other hands since you were last here.";
      rows.append(empty);
    } else for (const burst of bursts) {
      const row = make(doc, "article", "changes-row");
      const head = make(doc, "div", "changes-row-head");
      head.append(seat(doc, burst.seat, burst.agentShaped), timeLabel(doc, burst.acts[0]!, now()));
      const summary = make(doc, "p", "changes-row-summary");
      summary.textContent = burstSummary(burst);
      const disclosure = make(doc, "details", "changes-ink-disclosure");
      const toggle = make(doc, "summary", "changes-ink-toggle");
      toggle.textContent = "show the ink";
      const body = make(doc, "div", "changes-ink-body");
      disclosure.append(toggle, body);
      disclosure.addEventListener("toggle", () => { if (disclosure.open) paintInk(body, burst); });
      row.append(head, summary, disclosure);
      rows.append(row);
    }
    const note = make(doc, "p", "changes-own-note");
    note.textContent = own === 0
      ? "Nothing else — your own acts are not news to you."
      : `Nothing else — your own ${own} act${own === 1 ? " is" : "s are"} not news to you.`;
    card.replaceChildren(title, rows, note);
    if (cardOpen) [...rows.children].forEach((row, at) => {
      const burst = bursts[at];
      if (burst !== undefined) minimap.watchPassage(row, burst.acts.map(({ file }) => file));
    });
  };

  const onCardToggle = (event: Event): void => {
    cardOpen = (event as ToggleEvent).newState === "open";
    if (cardOpen) [...card.querySelectorAll<HTMLElement>(".changes-row")].forEach((row, at) => {
      const burst = currentBursts[at];
      if (burst !== undefined) minimap.watchPassage(row, burst.acts.map(({ file }) => file));
    });
    else {
      paint();
      returnToCardOpener();
    }
  };
  card.addEventListener("toggle", onCardToggle);

  const previousHeading = (blocks: readonly HTMLElement[], index: number): HTMLElement | null => {
    for (let at = index; at >= 0; at--) if (blocks[at]!.matches("h1, h2, h3")) return blocks[at]!;
    return null;
  };

  const paintArrival = (acts: readonly ChangeAct[]): number => {
    const passages = changedElements(doc, editor, acts);
    arrival.replaceChildren();
    if (passages.length === 0 || showAll) {
      if (!arrival.hidden) arrival.hidden = true;
      if (editor.hidden) editor.hidden = false;
      if (showAll) for (const passage of passages) {
        minimap.watchPassage(passage.element, passage.acts.map(({ file }) => file));
      }
      return passages.length;
    }

    const blocks = [...editor.querySelectorAll<HTMLElement>("[data-z]")];
    const changed = new Set(passages.map(({ element }) => element));
    const shownHeadings = new Set<HTMLElement>();
    const title = blocks.find((block) => block.matches("h1"));
    if (title !== undefined && !changed.has(title)) {
      arrival.append(cloneReading(title));
      shownHeadings.add(title);
    }
    let previous = title === undefined || changed.has(title) ? -1 : blocks.indexOf(title);
    for (const passage of passages) {
      const index = blocks.indexOf(passage.element);
      if (index < 0) continue;
      const heading = previousHeading(blocks, index);
      if (heading !== null && !shownHeadings.has(heading) && heading !== passage.element) {
        arrival.append(cloneReading(heading));
        shownHeadings.add(heading);
      }
      const hidden = blocks.slice(previous + 1, index)
        .filter((block) => !block.matches("h1, h2, h3") && !changed.has(block));
      if (hidden.length > 0) {
        const paragraphs = hidden.filter((block) => block.matches("p")).length;
        const count = paragraphs === hidden.length ? paragraphs : hidden.length;
        const noun = paragraphs === hidden.length ? "paragraph" : "passage";
        const fold = make(doc, "div", "changes-unchanged");
        fold.textContent = `${count} ${noun}${count === 1 ? "" : "s"} unchanged`;
        arrival.append(fold);
      }

      const oldest = [...passage.acts]
        .filter((act) => act.logIndex !== null)
        .sort((a, b) => a.logIndex! - b.logIndex!)[0];
      const before = oldest === undefined ? "" : inkFor(oldest).find(({ key }) => key === passage.key)?.before ?? "";
      const newest = passage.acts[0]!;
      const wrapper = make(doc, "article", "changes-arrival-passage");
      const label = make(doc, "p", "changes-arrival-label");
      const kind = make(doc, "span", "changes-kind");
      kind.textContent = before === "" ? "new" : "revised";
      label.append(kind, doc.createTextNode(" · "));
      const hands = [...new Map(passage.acts.map((act) => [act.seat, act])).values()];
      hands.forEach((act, at) => {
        if (at > 0) label.append(doc.createTextNode(" & "));
        label.append(seat(doc, act.seat, act.agentShaped));
      });
      label.append(doc.createTextNode(" · "), timeLabel(doc, newest, now()));
      wrapper.append(label, cloneReading(passage.element));
      if (before !== "") {
        const prior = make(doc, "details", "changes-prior");
        const toggle = make(doc, "summary", "changes-prior-toggle");
        toggle.textContent = "what it was";
        const text = make(doc, "p", "changes-prior-text");
        text.textContent = before;
        prior.append(toggle, text);
        wrapper.append(prior);
      }
      arrival.append(wrapper);
      minimap.watchPassage(wrapper, passage.acts.map(({ file }) => file));
      previous = index;
    }
    if (arrival.hidden) arrival.hidden = false;
    if (!editor.hidden) editor.hidden = true;
    return passages.length;
  };

  const paintByline = (away: number): void => {
    const attribution = mastheadAttribution(client.doc, attributionIndex(client.files()));
    const left = make(doc, "p", "changes-authors");
    const first = attribution.seats[0];
    if (first === undefined) left.textContent = "Authorship unclaimed";
    else {
      left.append(seat(doc, first.seat, first.agentShaped));
      if (attribution.seats.length > 1) left.append(doc.createTextNode(` & ${attribution.seats.length - 1} OTHER${attribution.seats.length === 2 ? "" : "S"}`));
    }
    const right = make(doc, "p", "changes-revised");
    if (away > 0) {
      right.append(doc.createTextNode(`${away} passage${away === 1 ? "" : "s"} new since your last visit · `));
      const action = make(doc, "button", "changes-arrival-toggle");
      action.type = "button";
      action.textContent = showAll ? "show changes" : "show everything";
      action.addEventListener("click", () => { showAll = !showAll; paint(); });
      right.append(action);
    } else {
      const claim = formatClaimedTime(attribution.revisedTime, now());
      right.textContent = `Revised ${claim.text}`;
      right.title = claim.exact;
    }
    byline.replaceChildren(left, right);
  };

  const paint = (): void => {
    const view = minimap.changes();
    const bursts = peerBursts(view.acts, client.agent, minimap.readFiles);
    const own = view.acts.filter((act) => act.seat === client.agent).length;
    const unseenAway = view.acts.filter((act) => awayFiles.has(act.file) && !minimap.readFiles.has(act.file));
    const passages = paintArrival(unseenAway);
    if (passages === 0) showAll = false;
    paintByline(passages);
    currentBursts = bursts;
    paintCard(bursts, own);

    const threadFiles = new Map<string, string[]>();
    for (const burst of bursts) for (const act of burst.acts) {
      if (act.blocks.length > 0 || act.thread === undefined) continue;
      const files = threadFiles.get(act.thread) ?? [];
      files.push(act.file);
      threadFiles.set(act.thread, files);
    }
    for (const [thread, files] of threadFiles) {
      const target = [...doc.querySelectorAll<HTMLElement>("#margin [data-thread]")]
        .find((element) => element.dataset["thread"] === thread);
      if (target !== undefined) minimap.watchPassage(target, files);
    }

    host.replaceChildren();
    if (host.hidden !== (bursts.length === 0)) host.hidden = bursts.length === 0;
    if (bursts.length > 0) {
      const dot = make(doc, "button", "changes-indicator");
      dot.type = "button";
      const count = bursts.reduce((sum, burst) => sum + burst.acts.length, 0);
      dot.setAttribute("aria-label", `${count} unseen change${count === 1 ? "" : "s"} from other hands`);
      dot.setAttribute("popovertarget", cardId);
      dot.addEventListener("click", () => { cardOpener = "indicator"; });
      host.append(dot);
    }
  };

  const schedule = (): void => {
    if (frame !== 0) return;
    frame = win.requestAnimationFrame(() => { frame = 0; paint(); });
  };
  const minimapHost = doc.getElementById("minimap");
  const observer = new MutationObserver((records) => {
    if (records.some((record) => (
      minimapHost === null
      || !minimapHost.contains(record.target)
      || record.type === "childList"
      || record.target === minimapHost
    ))) schedule();
  });
  observer.observe(editor, { childList: true, subtree: true, attributes: true });
  if (minimapHost !== null) observer.observe(minimapHost, { childList: true, subtree: true, attributes: true });
  paint();

  return {
    refresh: paint,
    destroy() {
      if (frame !== 0) win.cancelAnimationFrame(frame);
      observer.disconnect();
      if (editor.hidden) editor.hidden = false;
      if (!host.hidden) host.hidden = true;
      host.replaceChildren();
      themeHost.remove();
      settings.insertBefore(themeHost, menu);
      menu.remove();
      byline.remove();
      arrival.remove();
      cardDismissal.destroy();
      card.removeEventListener("toggle", onCardToggle);
      card.remove();
      style.remove();
    },
  };
};
