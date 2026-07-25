import type { Annotation } from "@zettel/marginalia";

// Pulled out of main.ts (mirrors mark-decorations.ts/gloss-command.ts/region-doc.ts) so the
// rail's slip-building is a pure, DOM-only function main.ts can wire up to its own client/post/
// renderPage state via callbacks -- and a test file can exercise it headless without dragging in
// main.ts's top-level side effects (fetch to the butler, `$("runhead")` lookups, etc).

export interface SlipHandlers {
  readonly onSelect: (handle: string) => void;
  readonly onReply: (handle: string, text: string) => void;
  readonly onResolve: (handle: string) => void;
}

// Build one rail slip, styled by annotation type (`.slip.comment` / `.slip.gloss`) -- the
// affordance matrix (@zettel/marginalia) is the single source of truth for what each type can
// do, so this gates on `a.type` rather than sniffing which fields are present.
//
// COMMENT: keeps today's exact content -- snip, replies, a reply `input`, a `resolve` button.
// GLOSS: a read-only summary -- snip + the gloss's `bodyText` -- with NO reply input and NO
// react/resolve controls (affordances("gloss").reply/react/resolve are all false). The full
// gloss panel + retract/edit affordances are Task 2.3/2.4, not this task.
export const buildSlip = (a: Annotation, active: boolean, handlers: SlipHandlers): HTMLElement => {
  const slip = document.createElement("div");
  slip.className = `slip ${a.type}${active ? " active" : ""}`;
  slip.onclick = () => handlers.onSelect(a.handle);
  if (a.anchorText) {
    const s = document.createElement("div");
    s.className = "snip";
    s.textContent = a.anchorText;
    slip.appendChild(s);
  }

  if (a.type === "gloss") {
    const body = document.createElement("div");
    body.className = "body";
    body.textContent = a.bodyText;
    slip.appendChild(body);
    return slip;
  }

  for (const r of a.replies) {
    const d = document.createElement("div");
    d.className = "reply";
    const w = document.createElement("span");
    w.className = "who";
    w.textContent = r.author + " ";
    d.appendChild(w);
    d.appendChild(document.createTextNode(r.text));
    slip.appendChild(d);
  }
  const input = document.createElement("input");
  input.placeholder = "reply…";
  input.onkeydown = (e) => { if (e.key === "Enter" && input.value.trim()) handlers.onReply(a.handle, input.value.trim()); };
  slip.appendChild(input);
  const row = document.createElement("div");
  row.className = "row";
  const resolve = document.createElement("button");
  resolve.textContent = "resolve";
  resolve.onclick = (e) => { e.stopPropagation(); handlers.onResolve(a.handle); };
  row.appendChild(resolve);
  slip.appendChild(row);
  return slip;
};
