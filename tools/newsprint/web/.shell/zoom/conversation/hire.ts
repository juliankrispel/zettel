import { bindDismissible } from "../../transient.js";
import { snapshotOf } from "../../staff-model.ts";
import { grantThenCatchUp } from "./known-seats.ts";
import type { Allocator } from "@zettel/model";

/** The connection address is the running host's, never a guessed port or an unshipped CLI. */
export const sessionInstructions = (origin: string, seat: string, record: string): string =>
  `Connect your agent to ${origin}/.well-known/zettel/mcp\n` +
  `For Claude Code: claude mcp add --transport http colophon ${origin}/.well-known/zettel/mcp\n\n` +
  `Use seat ${seat} in record ${JSON.stringify(record)}.\n` +
  `Call zettel_introduce with your seat and a one-line purpose.\n` +
  `Call zettel_wait with record and seat. Read the notebook returned on your first wait.\n` +
  `Read each event's thread with zettel_read, then answer with zettel_reply using event.thread and replyTo when supplied.\n` +
  `Use zettel_suggest for proposed edits. Do assigned work, then wait again with the returned cursor.\n` +
  `A listening session answers first; a configured runner is the fallback.`;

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

export const chooseMentionHire = (page: Document, target: {
  record: () => string; seat: string; alloc: Allocator;
}) => async (initialName: string) => {
  let name = initialName;
  const win = page.defaultView!;
  const bridge = (win as { __TAURI__?: { core?: { invoke?: (command: string, args: unknown) => Promise<unknown> } } }).__TAURI__;
  const invoke = page.documentElement.dataset["host"] === "desktop" ? bridge?.core?.invoke : undefined;
  const response = await fetch("/.well-known/zettel/staff");
  if (!response.ok) throw new Error("Could not read available agents. Try again.");
  const snapshot = snapshotOf(await response.json());
  if ([...snapshot.runners, ...(snapshot.introduced ?? [])].some(row => row.seat.split("/")[0] === name)) throw new Error(`${name} already exists. Choose its full seat in the @ menu.`);
  const choices = [
    ...(invoke && snapshot.hiring?.runners.some(row => row.kind === "claude" && row.installed && row.hireable)
      ? [{ value: "claude", label: "Claude Code on this Mac" }] : []),
    { value: "session", label: "Connect an existing agent session" },
  ];
  const dialog = page.createElement("dialog"); dialog.className = "zoom-hire";
  const heading = page.createElement("h2"); heading.id = "zoom-hire-title"; heading.textContent = name ? `How will ${name} answer?` : "Hire an agent";
  dialog.setAttribute("aria-labelledby", heading.id);
  const form = page.createElement("form"), options = page.createElement("fieldset");
  const legend = page.createElement("legend"); legend.textContent = "Choose who answers this name"; options.append(legend);
  let preferred = "";
  try { preferred = win.localStorage.getItem("colophon.hire-holder") ?? ""; } catch { /* device preference is optional */ }
  const guide = sessionGuide(page, `${name || "your-agent"}/session`, target.record());
  if (!name) {
    const label = page.createElement("label"), input = page.createElement("input");
    input.type = "text"; input.required = true; input.maxLength = 64; input.autocomplete = "off"; input.spellcheck = false;
    input.pattern = "[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?";
    label.textContent = "Agent’s name"; label.append(input); form.append(label);
    input.addEventListener("input", () => {
      name = input.value;
      const used = [...snapshot.runners, ...(snapshot.introduced ?? [])].some(row => row.seat.split("/")[0] === name);
      input.setCustomValidity(used || name === target.seat ? "Choose a name that is not already used." : "");
      guide.querySelector("pre")!.textContent = sessionInstructions(page.location.origin, `${name}/session`, target.record());
    });
  }
  for (const choice of choices) {
    const label = page.createElement("label"), input = page.createElement("input");
    input.type = "radio"; input.name = "holder"; input.value = choice.value; input.required = true; input.checked = preferred === choice.value;
    input.addEventListener("change", () => { guide.hidden = input.value !== "session"; if (!guide.hidden) (guide as HTMLDetailsElement).open = true; });
    label.append(input, ` ${choice.label}`); options.append(label);
  }
  guide.hidden = preferred !== "session";
  if (invoke && choices.length === 1) {
    const unavailable = page.createElement("p"); unavailable.textContent = "To run an agent on this Mac, install Claude Code. You can also use a session of yours."; form.append(unavailable);
  }
  const note = page.createElement("p"); note.textContent = "When you send, your message becomes the first page of their notebook.";
  const cancel = page.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
  const confirm = page.createElement("button"); confirm.type = "submit"; confirm.textContent = "Use this agent";
  form.append(options, guide, note, cancel, confirm); dialog.append(heading, form); page.body.append(dialog);
  const holder = await new Promise<string | null>(resolve => {
    const finish = (value: string | null) => { dismissal.destroy(); dialog.close(); dialog.remove(); resolve(value); };
    const dismissal = bindDismissible(dialog, () => finish(null), () => {});
    cancel.addEventListener("click", () => finish(null));
    dialog.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
    form.addEventListener("submit", event => { event.preventDefault(); const input = form.querySelector<HTMLInputElement>("input:checked"); if (input) finish(input.value); });
    dialog.showModal();
  });
  if (holder === null) return null;
  try { win.localStorage.setItem("colophon.hire-holder", holder); } catch { /* optional */ }
  const seat = `${name}/${holder}`;
  let hired = false, prepared = false;
  return { seat, prepare: async (briefing: string) => {
    const record = target.record();
    const request = async (check: boolean) => {
      const res = await fetch("/.well-known/zettel/invitations/hire", {
        method: "POST", headers: { "content-type": "application/json" },
        body: JSON.stringify({ record, seat: target.seat, name, holder, briefing, check }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Could not prepare this agent. Your draft is still here.");
      return body;
    };
    if (!prepared) {
      const ready = await request(true);
      if (holder === "claude" && !hired && ready.runnerReady !== true) {
        if (!await invoke!.call(bridge!.core, "request_mention_hire", { name })) throw new Error("Hire cancelled. Your draft is still here.");
        hired = true;
      }
      await request(false); prepared = true;
    }
    await grantThenCatchUp(fetch, { ...target, record: () => record })(seat);
  } };
};
