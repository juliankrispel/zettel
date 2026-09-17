import { bindDismissible } from "./transient.js";

interface TrashPreview {
  readonly name: string;
  readonly path: string;
  readonly recordId: string;
  readonly linkingRecords: number;
}

/** The page asks about one snapshot; the native door resolves and checks it again before moving. */
export const showTrashDialog = (win: Window, confirm: (preview: TrashPreview) => Promise<unknown>): void => {
  const page = win.document;
  if (page.querySelector(".zoom-trash")) return;
  const address = win.location.href;
  const opener = page.activeElement as HTMLElement | null;
  const abort = new AbortController();
  const dialog = page.createElement("dialog"); dialog.className = "zoom-trash";
  const heading = page.createElement("h2"); heading.id = "zoom-trash-title"; heading.textContent = "Move record to Trash?";
  dialog.setAttribute("aria-labelledby", heading.id);
  const note = page.createElement("p"); note.id = "zoom-trash-note";
  note.textContent = "You can restore it from your Mac’s Trash. Other copies stay where they are.";
  dialog.setAttribute("aria-describedby", note.id);
  const links = page.createElement("p"); links.hidden = true;
  const staff = page.createElement("p"); staff.textContent = "Running staff sessions will stop.";
  const location = page.createElement("details"), summary = page.createElement("summary"), path = page.createElement("code");
  summary.textContent = "Location"; location.append(summary, path); location.hidden = true;
  const status = page.createElement("p"); status.setAttribute("role", "status"); status.textContent = "Checking this record…";
  const form = page.createElement("form");
  const cancel = page.createElement("button"); cancel.type = "button"; cancel.textContent = "Cancel"; cancel.autofocus = true;
  const move = page.createElement("button"); move.type = "submit"; move.textContent = "Move to Trash"; move.disabled = true;
  form.append(cancel, move); dialog.append(heading, note, links, staff, location, status, form); page.body.append(dialog);
  let preview: TrashPreview | null = null, moving = false;
  const close = () => {
    if (moving) return;
    abort.abort(); dismissal.destroy(); dialog.close(); dialog.remove();
    if (opener?.isConnected) opener.focus();
  };
  const dismissal = bindDismissible(dialog, close, () => {});
  cancel.addEventListener("click", close);
  dialog.addEventListener("cancel", event => { event.preventDefault(); close(); });
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (moving || !preview) return;
    if (win.location.href !== address) {
      status.textContent = "The open record changed. Close this dialog and try again."; move.disabled = true; return;
    }
    moving = true; move.disabled = true; cancel.disabled = true; status.textContent = "Moving to Trash…";
    void Promise.resolve().then(() => confirm(preview!)).then(() => {
      moving = false; close();
    }, error => {
      moving = false; cancel.disabled = false;
      status.textContent = `Could not move this record: ${String(error)}`;
    });
  });
  dialog.showModal();
  void fetch(new URL("trash-preview", address), { signal: abort.signal }).then(async response => {
    const data = await response.json();
    if (data === null || typeof data !== "object") throw new Error("Could not read this record.");
    if (!response.ok) throw new Error(typeof data.error === "string" ? data.error : "Could not read this record.");
    if (typeof data.name !== "string" || typeof data.path !== "string" || typeof data.recordId !== "string"
      || !Number.isSafeInteger(data.linkingRecords) || data.linkingRecords < 0) throw new Error("Could not read this record.");
    if (abort.signal.aborted) return;
    preview = data;
    heading.textContent = `Move “${data.name}” to Trash?`;
    path.textContent = data.path; location.hidden = false;
    if (data.linkingRecords > 0) {
      links.textContent = `${data.linkingRecords} ${data.linkingRecords === 1 ? "record links" : "records link"} here. Those links may stop working.`;
      links.hidden = false;
    }
    status.textContent = ""; move.disabled = false;
  }).catch(error => {
    if (!abort.signal.aborted) status.textContent = error instanceof Error ? error.message : "Could not read this record. Close this dialog and try again.";
  });
};
