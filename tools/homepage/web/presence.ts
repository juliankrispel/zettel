import { agentColor } from "./attribution.ts";

export type Seat = { agent: string; since: number };

// The last path segment's first alphanumeric: `cc/confident-pasteur` → C, `julian` → J. Two
// sessions can share an initial, which is why the square also carries colour and a hover name
// — neither signal is load-bearing alone.
//
// Exported because the composer's `@` menu marks connected seats with the SAME square
// (mention-menu.ts): a seat should carry one mark everywhere it appears, so a menu row reads as
// "that square at the top of the page" rather than as a second presence vocabulary.
export const initialOf = (agent: string): string => {
  const seg = agent.split("/").pop() ?? agent;
  const ch = [...seg].find((c) => /[a-z0-9]/i.test(c)) ?? "?";
  return ch.toUpperCase();
};

// Renders the connected seats into `host`. Self carries `.self` (a hairline double-border in
// CSS, never a fill) and a title answering WHOSE PEN this tab holds — a different question
// from who is here, and the one the borrowed-tab incident turned on: `main.ts` takes the
// acting identity from a URL parameter, so a tab parked on another agent's URL writes as that
// agent. Text goes in through `textContent`/`title` only — there is no innerHTML path here.
export const renderRoster = (host: HTMLElement, seats: readonly Seat[], self: string): void => {
  host.textContent = "";
  const ordered = [...seats].sort((a, b) =>
    a.agent === self ? -1 : b.agent === self ? 1 : a.since - b.since || a.agent.localeCompare(b.agent));
  for (const s of ordered) {
    const el = host.ownerDocument.createElement("span");
    el.className = s.agent === self ? "seat self" : "seat";
    const colour = agentColor(s.agent);
    el.style.color = colour;
    el.style.borderColor = colour;
    el.textContent = initialOf(s.agent);
    el.title = s.agent === self ? `writing as ${s.agent.toUpperCase()} — you` : s.agent;
    host.appendChild(el);
  }
};
