// MAKING A RECORD FROM THE READING PAGE (task-board row 128).
//
// WHY THERE IS NO DIALOG. A record's title is not stored anywhere: `titleOf` reads the document's
// first level-one heading, so the title arrives by being written. Asking for a name up front — as
// the classic shell's form does — is a box that duplicates the first thing a person was going to
// type anyway. This door births the record, opens it, and gets out of the way.
//
// THE NAME IS NOT THE TITLE. `custody.birth` needs one segment immediately, and that segment is
// the address; the title replaces it in every list the moment a heading exists. So a new record is
// born `untitled`, `untitled-2`, … — a slug, changeable later (row 131), never shown once the
// record says what it is.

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
  taken: Iterable<string>,
  doFetch: typeof fetch = fetch,
): Promise<BirthDone | BirthRefused> => {
  const name = untitledName(taken);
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
