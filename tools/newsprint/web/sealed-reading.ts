import { clearEnvelopeOf, parseAnyTxn, type TxnFile } from "@zettel/collaboration";

/** An unreadable file has no block positions to anchor to. Name it beside the reading instead. */
export const paintSealedAbsences = (editor: HTMLElement, files: readonly TxnFile[]): void => {
  let notice = editor.parentElement?.querySelector<HTMLElement>(".sealed-absences") ?? null;
  const absent = files.flatMap((file) => {
    const env = clearEnvelopeOf(parseAnyTxn(file.json));
    return env.meta.origin === "sealed" ? [{ name: file.name, epoch: env.meta.message }] : [];
  });
  if (notice === null && absent.length === 0) return;
  if (notice === null) {
    notice = editor.ownerDocument.createElement("div");
    notice.className = "sealed-absences";
    notice.setAttribute("role", "status");
    editor.before(notice);
  }
  notice.replaceChildren(...absent.map(({ name, epoch }) => {
    const line = editor.ownerDocument.createElement("p");
    line.textContent = `${name}: sealed to others`;
    line.title = epoch === undefined ? "Epoch unavailable" : `Epoch: ${epoch}`;
    return line;
  }));
  notice.hidden = absent.length === 0;
};
