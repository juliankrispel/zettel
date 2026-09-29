import { bindDismissible } from "../../transient.js";
import { snapshotOf } from "../../staff-model.ts";
import { grantThenCatchUp } from "./known-seats.ts";
import type { Allocator } from "@zettel/model";

/**
 * The instructions a person hands the agent they are bringing. PASTEABLE AS WRITTEN: every line is
 * something the agent can do against this host, so a line describing a mechanism that no longer
 * exists is worse than no line at all.
 *
 * The connection address is the running host's, never a guessed port or an unshipped CLI.
 */
export const sessionInstructions = (origin: string, seat: string, record: string): string =>
  `Connect your agent to ${origin}/.well-known/zettel/mcp\n` +
  `For Claude Code: claude mcp add --transport http colophon ${origin}/.well-known/zettel/mcp\n\n` +
  `Use seat ${seat} in record ${JSON.stringify(record)}.\n` +
  `Call zettel_introduce with your seat and a one-line purpose.\n` +
  `Call zettel_wait with record and seat, and stay there: a mention of your seat is delivered to that wait.\n` +
  `Read each event's thread with zettel_read, then answer with zettel_reply using event.thread and replyTo when supplied.\n` +
  `Use zettel_suggest for proposed edits. Do assigned work, then wait again with the returned cursor.\n` +
  `Nothing answers in your place: a mention of a seat nobody is holding is reported by name and waits.`;

export const sessionGuide = (page: Document, seat: string, record: string): HTMLElement => {
  const detail = page.createElement("details"), summary = page.createElement("summary");
  summary.textContent = "Bring your own agent";
  const text = page.createElement("pre"); text.textContent = sessionInstructions(page.location.origin, seat, record);
  const copy = page.createElement("button"); copy.type = "button"; copy.textContent = "Copy instructions";
  copy.addEventListener("click", () => {
    const clipboard = page.defaultView!.navigator.clipboard;
    if (!clipboard) { copy.textContent = "Select and copy the instructions above"; return; }
    void clipboard.writeText(text.textContent!).then(
      () => { copy.textContent = "Copied"; }, () => { copy.textContent = "Select and copy the instructions above"; });
  });
  detail.append(summary, text, copy); return detail;
};

/**
 * NAME AN AGENT, THEN BRING IT. One way, since board row 180 (2026-09-28): the person names the
 * seat and hands the instructions above to a session of their own, which introduces itself and
 * holds the seat.
 *
 * THERE IS NO SECOND CHOICE TO OFFER ANY MORE, so there is no longer a chooser. This dialog used to
 * ask "How will <name> answer?" over a radio group whose other option -- Claude Code on this Mac --
 * asked the native shell to write a runner entry, and a mention then spawned a process under it.
 * The runner, the Tauri command behind that option and the remembered preference between the two
 * are all retired; what is left is the name and the instructions.
 */
export const chooseMentionHire = (page: Document, target: {
  record: () => string; seat: string; alloc: Allocator;
}) => async (initialName: string) => {
  let name = initialName;
  const response = await fetch("/.well-known/zettel/staff");
  if (!response.ok) throw new Error("Could not read available agents. Try again.");
  const snapshot = snapshotOf(await response.json());
  const known = snapshot.introduced ?? [];
  if (known.some(row => row.seat.split("/")[0] === name)) throw new Error(`${name} already exists. Choose its full seat in the @ menu.`);
  const dialog = page.createElement("dialog"); dialog.className = "zoom-hire";
  const heading = page.createElement("h2"); heading.id = "zoom-hire-title"; heading.textContent = name ? `Bring ${name} to this record` : "Bring an agent";
  dialog.setAttribute("aria-labelledby", heading.id);
  const form = page.createElement("form");
  const guide = sessionGuide(page, `${name || "your-agent"}/session`, target.record());
  (guide as HTMLDetailsElement).open = true;
  if (!name) {
    const label = page.createElement("label"), input = page.createElement("input");
    input.type = "text"; input.required = true; input.maxLength = 64; input.autocomplete = "off"; input.spellcheck = false;
    input.pattern = "[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?";
    label.textContent = "Agent’s name"; label.append(input); form.append(label);
    input.addEventListener("input", () => {
      name = input.value;
      const used = known.some(row => row.seat.split("/")[0] === name);
      input.setCustomValidity(used || name === target.seat ? "Choose a name that is not already used." : "");
      guide.querySelector("pre")!.textContent = sessionInstructions(page.location.origin, `${name}/session`, target.record());
    });
  }
  // WHAT THE BRIEFING BECOMES, exactly. `prepareMentionHire` trims the message to 200 characters
  // and stores it as the seat's introduction purpose -- what this seat says it is for, printed
  // beside it in the @ menu and on the People level -- and the message itself is the mention the
  // agent is answering. It founded a notebook record too until the memory abstraction retired.
  const note = page.createElement("p");
  note.textContent = "When you send, your message is the mention they answer, and its first line becomes what this seat says it is for.";
  const cancel = page.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
  const confirm = page.createElement("button"); confirm.type = "submit"; confirm.textContent = "Use this agent";
  form.append(guide, note, cancel, confirm); dialog.append(heading, form); page.body.append(dialog);
  const accepted = await new Promise<boolean>(resolve => {
    const finish = (value: boolean) => { dismissal.destroy(); dialog.close(); dialog.remove(); resolve(value); };
    const dismissal = bindDismissible(dialog, () => finish(false), () => {});
    cancel.addEventListener("click", () => finish(false));
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(false); });
    form.addEventListener("submit", event => { event.preventDefault(); finish(true); });
    dialog.showModal();
  });
  if (!accepted) return null;
  const seat = `${name}/session`;
  let prepared = false;
  return { seat, prepare: async (briefing: string) => {
    const record = target.record();
    const request = async (check: boolean) => {
      const res = await fetch("/.well-known/zettel/invitations/hire", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ record, seat: target.seat, name, holder: "session", briefing, check }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not prepare this agent. Your draft is still here.");
      return body;
    };
    if (!prepared) {
      // THE CHECK PASS MINTS NOTHING. It refuses a taken name or an ungranted person before the
      // second post introduces the seat, so a refusal costs the reader their dialog and not their
      // draft.
      await request(true);
      await request(false); prepared = true;
    }
    await grantThenCatchUp(fetch, { ...target, record: () => record })(seat);
  } };
};
