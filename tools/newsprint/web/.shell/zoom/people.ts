import { sessionGuide } from "./conversation/hire.ts";
import type { PresenceSeat } from "../../record-tools.tsx";
import { paintSeatInitial } from "../../seat-avatars.ts";
import { bindDismissible } from "../transient.js";
import { seatStatus, type SeatAvailability } from "../seat-availability.ts";
import { fetchKnownSeats, grantAtRoute } from "./conversation/known-seats.ts";
import type { KnownSeat } from "./conversation/compose.ts";

type Person = { seat: string; state: "invited" | "joined" | "revoked" | "observed" };
type Reading = { regime: "sealed" | "clear" | "unsigned"; founder?: string; canInvite: boolean; canGrant?: boolean; people: Person[] };

export interface PeopleEvidence {
  readonly present: readonly PresenceSeat[];
  readonly working: readonly { readonly seat: string }[];
  readonly availability: readonly SeatAvailability[] | null;
  readonly answers: ReadonlyMap<string, number | undefined>;
}

export const mountPeople = (opts: {
  trigger: HTMLButtonElement; record: string; seat: string; evidence: () => PeopleEvidence;
}) => {
  const { trigger, record, seat } = opts;
  const page = trigger.ownerDocument, win = page.defaultView!;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => {
    const el = page.createElement(tag); el.textContent = text; return el;
  };
  const button = (text: string, action: () => void) => {
    const el = make("button", text); el.type = "button"; el.addEventListener("click", action); return el;
  };
  const panel = make("section"); panel.className = "zoom-people"; panel.id = "zoom-people";
  panel.hidden = true; panel.inert = true; panel.setAttribute("role", "dialog"); panel.setAttribute("aria-label", "People");
  trigger.setAttribute("aria-controls", panel.id);
  const heading = make("header"), title = make("h2", "People");
  const dismiss = button("×", () => close(true)); dismiss.setAttribute("aria-label", "Close people");
  heading.append(title, dismiss);
  const description = make("p"), list = make("div"), form = make("form"), agentForm = make("form");
  list.className = "zoom-people-list"; description.className = "zoom-people-description";
  const field = make("input"); field.placeholder = "Name someone…"; field.setAttribute("aria-label", "Name someone");
  field.autocomplete = "off"; field.spellcheck = false; field.required = true;
  field.maxLength = 64; field.pattern = "[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?";
  field.title = "Use lowercase letters, numbers and interior hyphens.";
  const add = make("button", "Add"); add.type = "submit";
  const agentSelect = make("select"); agentSelect.setAttribute("aria-label", "Choose an agent"); agentSelect.required = true;
  const grant = make("button", "Grant agent access"); grant.type = "submit";
  agentForm.append(agentSelect, grant); agentForm.hidden = true;
  const status = make("p"); status.setAttribute("role", "status"); status.className = "zoom-people-status";
  const confirmation = make("section"); confirmation.className = "zoom-people-confirm"; confirmation.hidden = true;
  form.append(field, add); form.hidden = true;
  panel.append(heading, description, list, confirmation, form, agentForm, status); page.body.append(panel);
  let disposed = false, busy = false, reading = false, confirming: { seat: string; action: "grant" | "revoke" } | null = null;
  let snapshot: Reading | null = null, rendered = "";
  let knownSeats: readonly KnownSeat[] = [];
  let knownSeatsRead = false;
  let selectedSeat: string | undefined;
  const staged = new Set<string>();
  const close = (focus = false) => {
    confirming = null; confirmation.hidden = true;
    panel.hidden = true; panel.inert = true; trigger.setAttribute("aria-expanded", "false");
    if (focus) trigger.focus({ preventScroll: true });
  };
  const request = async (action: string, extra = {}) => {
    const res = await fetch(`/.well-known/zettel/invitations/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record, seat, ...extra }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "The invitation could not be prepared.");
    return body;
  };
  const copy = async (invitee: string, control: HTMLButtonElement) => {
    if (busy) return;
    busy = true; control.disabled = true; status.textContent = "Preparing invitation…";
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Clipboard access is unavailable. Open this record in Colophon to copy an invitation.");
      // Begin in the click: WebKit keeps the gesture while the promised Blob is prepared.
      const data = request("invite", { invitee }).then(({ url }) => new Blob([url], { type: "text/plain" }));
      void data.catch(() => {});
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
      if (!disposed) { status.textContent = `Invitation copied for ${invitee}. Send it to them privately.`; await read(); }
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not copy the invitation. Try again.";
    } finally { busy = false; control.disabled = false; }
  };
  const cancelConfirmation = () => {
    const target = confirming; confirming = null; confirmation.hidden = true;
    if (target?.action === "grant") agentSelect.focus();
    else [...list.querySelectorAll<HTMLButtonElement>("button[data-revoke]")].find(el => el.dataset["revoke"] === target?.seat)?.focus();
  };
  const confirmRevoke = (person: Person) => {
    if (busy) return;
    confirming = { seat: person.seat, action: "revoke" }; confirmation.hidden = false;
    const warning = make("p", `Revoke ${person.seat}? ${snapshot?.regime === "sealed"
      ? "They keep past history but cannot read future sealed changes or write here."
      : "They can still read this document but cannot write here."} This name cannot be invited again on this document.`);
    const cancel = button("Cancel", cancelConfirmation);
    const revoke = button("Revoke access", async () => {
      if (busy) return;
      busy = true; revoke.disabled = true; cancel.disabled = true;
      try {
        const response = await fetch("/.well-known/zettel/records/revoke", {
          method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record, seat, target: person.seat }),
        });
        if (!response.ok) { const body = await response.json(); throw new Error(body.error ?? "Could not revoke access."); }
        if (!disposed) {
          confirming = null; confirmation.hidden = true; status.textContent = `${person.seat}'s access was revoked.`;
          await read(); if (!panel.hidden) dismiss.focus();
        }
      } catch (error) { if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not revoke access."; }
      finally { busy = false; revoke.disabled = false; cancel.disabled = false; }
    });
    confirmation.replaceChildren(warning, cancel, revoke); cancel.focus();
  };
  const confirmGrant = (known: KnownSeat) => {
    if (busy) return;
    confirming = { seat: known.seat, action: "grant" }; confirmation.hidden = false;
    const source = known.source === "hired" ? "Staff configured on this host."
      : `Agent says: ${known.purpose}. Colophon has not verified its organization or working folder.`;
    const consequence = snapshot?.regime === "sealed"
      ? "They can read this record's existing history and future changes, and write here. Revoking later cannot erase what they already read."
      : "This record is already readable in clear text; granting lets them write here.";
    const warning = make("p", `Grant ${known.seat} access to ${record}? ${source} ${consequence}`);
    const cancel = button("Cancel", cancelConfirmation);
    const approve = button("Grant access", async () => {
      if (busy) return;
      busy = true; approve.disabled = true; cancel.disabled = true;
      try {
        await grantAtRoute(fetch, { record, seat, grantee: known.seat });
        if (!disposed) { confirming = null; confirmation.hidden = true; status.textContent = `${known.seat} can now write here.`; await read(); if (!panel.hidden) dismiss.focus(); }
      } catch (error) { if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not grant access."; }
      finally { busy = false; approve.disabled = false; cancel.disabled = false; }
    });
    confirmation.replaceChildren(warning, cancel, approve); cancel.focus();
  };
  const row = (person: Person) => {
    const el = make("div"); el.className = "zoom-person"; el.dataset["seat"] = person.seat;
    el.classList.toggle("is-revoked", person.state === "revoked");
    const agent = person.seat.includes("/");
    const disc = make("span");
    paintSeatInitial(disc, person.seat);
    disc.className = `zoom-disc zoom-disc-${person.seat === seat ? "you" : agent ? "staff" : "person"}`; disc.setAttribute("aria-hidden", "true");
    const identity = make("details");
    const summary = make("summary", `${person.seat}${person.seat === seat ? " · you" : ""}`);
    summary.title = person.seat;
    summary.dataset["person"] = person.seat;
    const activity = make("span"); activity.className = "zoom-person-status"; summary.append(activity);
    identity.append(summary, make("p", agent ? "Agent. They answer when you name them in a document." : person.seat));
    if (agent && person.state !== "revoked") identity.append(sessionGuide(page, person.seat, record));
    el.append(disc, identity);
    if (person.state === "invited" && snapshot?.canInvite) {
      const copyButton = button("Copy invitation", () => void copy(person.seat, copyButton));
      copyButton.dataset["copy"] = person.seat; el.append(copyButton);
    } else if (person.state === "joined" && snapshot?.canInvite && person.seat !== seat) {
      const revoke = button("Revoke", () => confirmRevoke(person)); revoke.dataset["revoke"] = person.seat;
      revoke.setAttribute("aria-label", `Revoke ${person.seat}`); el.append(revoke);
    }
    return el;
  };
  const render = () => {
    if (disposed || panel.hidden) return;
    const evidence = opts.evidence();
    const persons = new Map((snapshot?.people ?? []).map(person => [person.seat, person]));
    for (const name of staged) if (!persons.has(name)) persons.set(name, { seat: name, state: "invited" });
    for (const name of [seat, ...(selectedSeat ? [selectedSeat] : []), ...evidence.present.map(p => p.agent), ...evidence.working.map(p => p.seat), ...evidence.answers.keys()]) {
      if (!persons.has(name)) persons.set(name, { seat: name, state: "observed" });
    }
    const group = (person: Person) => person.state === "revoked" ? 2 : person.seat.includes("/") ? 1 : 0;
    const ordered = [...persons.values()].sort((a, b) => group(a) - group(b) || a.seat.localeCompare(b.seat));
    const next = JSON.stringify([ordered, snapshot?.canInvite]);
    if (rendered !== next) {
      const focused = page.activeElement as HTMLElement | null;
      const action = focused?.dataset["person"] ? "person" : focused?.dataset["copy"] ? "copy" : "revoke", target = focused?.dataset[action];
      const expanded = new Set([...list.querySelectorAll(":scope > .zoom-person > details[open]")].map(el => (el.parentElement as HTMLElement).dataset["seat"]));
      list.replaceChildren(...ordered.map(row)); rendered = next;
      for (const el of list.querySelectorAll<HTMLDetailsElement>(":scope > .zoom-person > details")) el.open = expanded.has(el.parentElement!.dataset["seat"]);
      if (target) ([...list.querySelectorAll<HTMLElement>("button, summary")].find(el => el.dataset[action] === target) ?? dismiss).focus({ preventScroll: true });
    }
    for (const el of list.querySelectorAll<HTMLElement>(".zoom-person")) {
      const person = persons.get(el.dataset["seat"]!)!;
      el.querySelector(".zoom-person-status")!.textContent = person.state === "revoked" ? "Revoked"
        : person.state === "invited" ? "Invited" : seatStatus(person.seat, evidence);
    }
    form.hidden = !snapshot?.canInvite;
    const available = knownSeats.filter(known => !snapshot?.people.some(person => person.seat === known.seat)
      && (snapshot?.founder === undefined || snapshot.founder === seat || known.seat < seat));
    const previous = agentSelect.value;
    agentSelect.replaceChildren(new Option("Choose an agent…", "", true, true), ...available.map(known =>
      new Option(`${known.seat} — ${known.source === "hired" ? "staff configured on this host" : `agent says: ${known.purpose}`}`, known.seat)));
    agentSelect.value = available.some(known => known.seat === previous) ? previous : "";
    agentForm.hidden = !(snapshot?.canGrant ?? snapshot?.canInvite) || available.length === 0;
  };
  const read = async () => {
    if (reading || disposed) return;
    reading = true;
    try {
      const next: Reading = await request("people");
      if (disposed) return;
      for (const person of next.people) staged.delete(person.seat);
      snapshot = next;
      description.textContent = next.regime === "sealed" ? "Sealed. Only members can read this document."
        : next.regime === "clear" ? "Shared in clear text. Members can write here." : "This document has no signed membership.";
      render();
      if ((next.canGrant ?? next.canInvite) && !knownSeatsRead) {
        knownSeatsRead = true;
        void fetchKnownSeats(fetch).then(seats => { if (!disposed) { knownSeats = seats; render(); } })
          .catch(error => { if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not list agents."; });
      }
    } catch (error) { if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not read the people on this document."; }
    finally { reading = false; }
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    const name = field.value.trim();
    if (busy || !name || !snapshot?.canInvite || !field.checkValidity()) return;
    if (staged.has(name) || snapshot.people.some(person => person.seat === name)) { status.textContent = `${name} is already listed.`; return; }
    staged.add(name); field.value = ""; render();
    [...list.querySelectorAll<HTMLButtonElement>("button[data-copy]")].find(el => el.dataset["copy"] === name)?.focus();
  });
  agentForm.addEventListener("submit", event => {
    event.preventDefault();
    const grantee = agentSelect.value;
    const known = knownSeats.find(known => known.seat === grantee);
    if (busy || !(snapshot?.canGrant ?? snapshot?.canInvite) || !known) return;
    confirmGrant(known);
  });
  panel.addEventListener("keydown", event => {
    if (event.key === "Escape" && confirming) { event.preventDefault(); event.stopPropagation(); cancelConfirmation(); }
  });
  const dismissal = bindDismissible(panel, () => close(), () => trigger.focus({ preventScroll: true }));
  const outside = (event: Event) => {
    const target = event.target as Node | null;
    if (!panel.hidden && target && !panel.contains(target) && !trigger.contains(target)) close();
  };
  const position = () => {
    const rect = trigger.getBoundingClientRect();
    panel.style.top = `${rect.bottom + 8}px`; panel.style.right = `${Math.max(12, win.innerWidth - rect.right)}px`;
    panel.style.maxHeight = `calc(100dvh - ${rect.bottom + 20}px)`;
  };
  const show = (selected?: string) => {
    selectedSeat = selected;
    knownSeatsRead = false;
    panel.hidden = false; panel.inert = false; trigger.setAttribute("aria-expanded", "true");
    position(); render(); dismiss.focus({ preventScroll: true }); void read();
    if (selected) {
      const details = [...list.querySelectorAll<HTMLDetailsElement>(":scope > .zoom-person > details")].find(el => el.parentElement!.dataset["seat"] === selected);
      if (details) { details.open = true; details.querySelector("summary")!.focus(); }
    }
  };
  page.addEventListener("pointerdown", outside); page.addEventListener("focusin", outside); win.addEventListener("resize", position);
  const timer = win.setInterval(() => { if (!panel.hidden && !busy && !confirming && !page.hidden) { render(); void read(); } }, 5000);
  return {
    show, toggle: () => panel.hidden ? show() : close(true), refresh: render,
    destroy: () => {
      disposed = true; close(); win.clearInterval(timer); dismissal.destroy();
      page.removeEventListener("pointerdown", outside); page.removeEventListener("focusin", outside); win.removeEventListener("resize", position);
      panel.remove(); trigger.removeAttribute("aria-controls");
    },
  };
};
