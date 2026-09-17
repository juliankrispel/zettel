type Person = { seat: string; state: "invited" | "joined" | "revoked" };
type Reading = { title: string; regime: "sealed" | "clear"; canInvite: boolean; people: Person[] };

export const mountPeople = (host: HTMLElement, record: string, seat: string) => {
  const page = host.ownerDocument;
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, text = "") => {
    const el = page.createElement(tag); el.textContent = text; return el;
  };
  let disposed = false, busy = false;
  const heading = make("h1", "People"), description = make("p"), list = make("div"), form = make("form");
  const field = make("input"); field.placeholder = "Name someone…"; field.setAttribute("aria-label", "Name someone");
  field.autocomplete = "off"; field.spellcheck = false; field.required = true;
  field.maxLength = 64; field.pattern = "[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?";
  field.title = "Use lowercase letters, numbers and interior hyphens.";
  const add = make("button", "Add"); add.type = "submit";
  const status = make("p"); status.setAttribute("role", "status"); status.className = "zoom-people-status";
  form.append(field, add); host.replaceChildren(heading, description, list, form, status);
  const request = async (action: string, extra = {}) => {
    const res = await fetch(`/.well-known/zettel/invitations/${action}`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ record, seat, ...extra }),
    });
    const body = await res.json();
    if (!res.ok) throw new Error(body.error ?? "The invitation could not be prepared.");
    return body;
  };
  const copy = async (invitee: string, button: HTMLButtonElement) => {
    if (busy) return;
    busy = true; button.disabled = true; status.textContent = "Preparing invitation…";
    try {
      if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined") throw new Error("Clipboard access is unavailable. Open this record in Colophon to copy an invitation.");
      // WebKit requires clipboard.write to begin inside the click, before the network awaits.
      const invitation = request("invite", { invitee });
      const data = invitation.then(({ url }) => new Blob([url], { type: "text/plain" }));
      void data.catch(() => {}); // The clipboard may refuse before it consumes this promise.
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": data })]);
      if (!disposed) { status.textContent = `Invitation copied for ${invitee}. Send it to them privately.`; await read(); }
    } catch (error) {
      if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not copy the invitation. Try again.";
    } finally { busy = false; button.disabled = false; }
  };
  const row = (person: Person, canInvite: boolean) => {
    const el = make("div"); el.className = "zoom-person";
    el.append(make("span", person.seat));
    if (person.state === "invited" && canInvite) {
      const button = make("button", "Copy invitation"); button.type = "button";
      button.addEventListener("click", () => void copy(person.seat, button)); el.append(button);
    } else el.append(make("span", person.state === "joined" ? "Joined" : person.state === "invited" ? "Invited" : "Revoked"));
    return el;
  };
  const staged = new Set<string>();
  let snapshot: Reading | null = null;
  const read = async () => {
    try {
      const next: Reading = await request("people");
      if (disposed) return;
      for (const person of next.people) staged.delete(person.seat);
      next.people.push(...[...staged].map(seat => ({ seat, state: "invited" as const })));
      const changed = JSON.stringify(snapshot) !== JSON.stringify(next);
      snapshot = next;
      description.textContent = next.regime === "sealed"
        ? "This document is sealed. Only its members can read it."
        : "This document is shared in clear text. Its members can write here.";
      if (changed) list.replaceChildren(...next.people.map(person => row(person, next.canInvite)));
      form.hidden = !next.canInvite;
    } catch (error) { if (!disposed) status.textContent = error instanceof Error ? error.message : "Could not read the people on this document."; }
  };
  form.addEventListener("submit", event => {
    event.preventDefault();
    const name = field.value.trim();
    if (!name || !snapshot?.canInvite) return;
    if (snapshot.people.some(person => person.seat === name)) { status.textContent = `${name} is already listed.`; return; }
    const person: Person = { seat: name, state: "invited" };
    staged.add(name);
    snapshot.people.push(person); list.append(row(person, true)); field.value = "";
    list.lastElementChild?.querySelector<HTMLButtonElement>("button")?.focus();
  });
  void read();
  const timer = page.defaultView!.setInterval(() => { if (!busy && !page.hidden && field.value === "") void read(); }, 5000);
  return { destroy: () => { disposed = true; page.defaultView!.clearInterval(timer); host.replaceChildren(); } };
};
