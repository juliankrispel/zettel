// MAKING A RECORD FROM THE READING PAGE (task-board rows 135 and 134).
//
// THE NAME IS THE ADDRESS, NOT THE TITLE. The owner chooses the directory before birth because
// that is the moment they know what to call it. The inline field names one shelf segment; the
// headline is written in the record afterwards and may diverge without moving a directory.
// An empty answer still asks `untitledName` for a free address, so deciding can wait.

/** The first `untitled…` name this shelf does not already answer to. */
export const untitledName = (taken: Iterable<string>): string => {
  const names = new Set(taken);
  if (!names.has("untitled")) return "untitled";
  for (let n = 2; ; n++) {
    const candidate = `untitled-${n}`;
    if (!names.has(candidate)) return candidate;
  }
};

export interface BirthRefused { readonly kind: "refused"; readonly reason: string }
export interface BirthDone { readonly kind: "born"; readonly name: string }

/**
 * Birth a held record through the door the lifecycle already has.
 *
 * NO SECOND DOOR. `POST /.well-known/zettel/records` is what the classic shell's form posts to and
 * what `zettel_create_record` mirrors; a reading page that invented its own would be a third
 * answer to what being born means. A refusal comes back as a sentence, never as a thrown error a
 * caller has to render: the pane has one place to say what happened and it is not a stack trace.
 */
export const birthRecord = async (
  origin: string,
  seat: string,
  name: string,
  doFetch: typeof fetch = fetch,
): Promise<BirthDone | BirthRefused> => {
  let response: Response;
  try {
    response = await doFetch(new URL("/.well-known/zettel/records", origin).toString(), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name, seat }),
    });
  } catch (thrown) {
    return { kind: "refused", reason: thrown instanceof Error ? thrown.message : String(thrown) };
  }
  let receipt: { name?: unknown; error?: unknown };
  try { receipt = await response.json() as typeof receipt; }
  catch { return { kind: "refused", reason: `the host answered ${response.status} with no receipt` }; }
  if (!response.ok) {
    return { kind: "refused", reason: typeof receipt.error === "string" ? receipt.error : `birth refused (${response.status})` };
  }
  if (typeof receipt.name !== "string" || receipt.name === "") {
    return { kind: "refused", reason: "the birth returned no record name" };
  }
  return { kind: "born", name: receipt.name };
};

/** The empty headline is where writing starts; an existing body keeps its own selection. */
export const focusEmptyHeadline = (host: HTMLElement): void => {
  const heading = host.firstElementChild;
  if (host.childElementCount !== 1 || heading?.tagName !== "H1" || heading.textContent !== "") return;
  host.focus({ preventScroll: true });
  const range = host.ownerDocument.createRange();
  range.selectNodeContents(heading);
  range.collapse(true);
  const selection = host.ownerDocument.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
};
