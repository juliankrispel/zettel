import { bindDismissible } from "./transient.js";

interface RenamePreview { name: string; path: string; recordId: string; linkingRecords: number }
export const showRenameDialog = (win: Window, rename: (name: string, confirmed: RenamePreview) => Promise<unknown>): void => {
  const page = win.document;
  if (page.querySelector(".zoom-rename")) return;
  const address = win.location.href, opener = page.activeElement as HTMLElement | null;
  const abort = new AbortController();
  const dialog = page.createElement("dialog"); dialog.className = "zoom-rename";
  const heading = page.createElement("h2"); heading.id = "zoom-rename-title"; heading.textContent = "Rename record";
  dialog.setAttribute("aria-labelledby", heading.id);
  const form = page.createElement("form");
  const label = page.createElement("label"); label.textContent = "Name";
  const input = page.createElement("input"); input.type = "text"; input.required = true; input.autofocus = true; input.disabled = true;
  label.append(input);
  const note = page.createElement("p"); note.textContent = "Changes the folder name. The title on the page stays as it is.";
  const links = page.createElement("p"); links.hidden = true;
  const status = page.createElement("p"); status.setAttribute("role", "status"); status.textContent = "Checking this record…";
  const actions = page.createElement("div"); actions.className = "zoom-rename-actions";
  const cancel = page.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel";
  const save = page.createElement("button"); save.type = "submit"; save.textContent = "Rename"; save.disabled = true;
  actions.append(cancel, save); form.append(label, note, links, status, actions); dialog.append(heading, form); page.body.append(dialog);
  let preview: RenamePreview | null = null, moving = false, original = "";
  const update = () => { save.disabled = moving || !preview || !input.value.trim() || input.value.trim() === original; };
  input.addEventListener("input", () => { if (!moving && preview) status.textContent = ""; update(); });
  const close = () => {
    if (moving) return;
    abort.abort(); dismissal.destroy(); dialog.close(); dialog.remove();
    if (opener?.isConnected) opener.focus({ preventScroll: true });
  };
  const dismissal = bindDismissible(dialog, close, () => {});
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (save.disabled || !preview) return;
    if (win.location.href !== address) { status.textContent = "The open record changed. Close Rename and try again."; save.disabled = true; return; }
    moving = true; input.disabled = true; cancel.disabled = true; update(); status.textContent = "Renaming…";
    void rename(input.value.trim(), preview).then(receipt => {
      win.dispatchEvent(new (win as Window & typeof globalThis).CustomEvent("colophon:renamed", { detail: receipt }));
      moving = false; close();
    }).catch(error => {
      moving = false; input.disabled = false; cancel.disabled = false; update();
      if (!page.getElementById("colophon-frozen")) page.body.inert = false;
      status.textContent = String(error); input.focus();
    });
  });
  dialog.showModal();
  void fetch(new URL("rename-preview", address), { signal: abort.signal }).then(async response => {
    const data = await response.json();
    if (!response.ok) throw new Error(data?.error ?? "Could not read this record.");
    if (!data || typeof data.name !== "string" || typeof data.path !== "string" || typeof data.recordId !== "string"
      || !Number.isSafeInteger(data.linkingRecords) || data.linkingRecords < 0) throw new Error("Could not read this record.");
    if (abort.signal.aborted) return;
    preview = data; original = data.path.split("/").at(-1)!.replace(/\.zettel$/, "");
    input.value = original; input.disabled = false; status.textContent = ""; update(); input.focus(); input.select();
    if (data.linkingRecords > 0) {
      links.textContent = `${data.linkingRecords} ${data.linkingRecords === 1 ? "record links" : "records link"} here. Those links will stop working.`;
      links.hidden = false;
    }
  }).catch(error => { if (!abort.signal.aborted) status.textContent = error instanceof Error ? error.message : String(error); });
};
