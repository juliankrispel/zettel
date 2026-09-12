// A STAFF'S NOTEBOOK: their memory, kept as a record rather than as a config file (board 2HH-0,
// task-board row 113).
//
// WHY THIS EXISTS AT ALL. The supervisor's briefing has been telling every summoned staff "Before
// exiting, write a notebook handoff for the next session" since row 112, and nothing called a
// notebook existed anywhere in this codebase. An instruction naming a mechanism that is not there
// is the defect this repo keeps finding in its own prose; this module is the mechanism.
//
// WHY A RECORD. Session resume (`resumeWithinMs`, 30 minutes) is the warm cache: same process,
// same context. The notebook is the cold layer, and making it a record rather than a file buys
// three things a file cannot: it is append-only and attributed, so who wrote an instruction and
// when is not a matter of trust; it is conversable, so a line in it can be commented on and
// answered in place; and it is addressable, so it appears in the library and under ⌘P. Memory
// that hides is memory nobody audits.
//
// WHO MAY INSTRUCT — the decision this module encodes. A staff READS its notebook at cold start
// and acts on what it says, so a notebook is an instruction channel and its grant set is its
// security boundary. If any seat that can write a record could write standing instructions into
// another staff's notebook, hiring one staff would quietly hand it the power to reprogram
// another. So the notebook is:
//
//   - SIGNED at birth (born `clear`: signed and readable, never sealed) -- so no CLI verb can
//     write to it, and every write is a grant-checked transaction through the MCP door;
//   - FOUNDED BY THE PERSON, never by the staff. The owner is the founder, which is what makes
//     "standing instructions are yours to edit" true in the record rather than only in the design.
//     A host with no human seat gets NO notebook and no sentence promising one -- a refusal, not
//     a notebook founded under an agent's name;
//   - GRANTED TO ITS OWN STAFF AND NOBODY ELSE, so appending is exactly one seat's right.

/**
 * The shelf name of a seat's notebook.
 *
 * A held record's name is ONE segment (ADR 024, `custody.birth` refuses a name carrying a slash),
 * and a staff seat is two -- `archivist/claude`. The separator becomes a hyphen rather than the
 * seat being shortened to `archivist`, because two runners can share a first segment
 * (`archivist/claude` and `archivist/codex`) and a notebook that silently belonged to whichever
 * one ran first would be the worst possible failure of an instruction channel.
 */
export const notebookName = (seat: string): string => `${seat.replace(/\//gu, "-")}'s notebook`;

export interface NotebookCustody {
  readonly birth: (name: string, seat: string, opts?: { readonly clear?: boolean }) => unknown;
}

export interface EnsureNotebookOptions {
  /** The staff whose notebook this is. */
  readonly seat: string;
  /** The person who founds it — this host's own seat. `null` means there is nobody to found it. */
  readonly owner: string | null;
  readonly custody: NotebookCustody | null;
  readonly resolveDir: (name: string) => { readonly dir: string } | null;
  readonly grant: (args: { readonly record: string; readonly seat: string; readonly grantee: string })
    => { readonly ok: boolean; readonly refusal?: string };
}

export type NotebookHome =
  | { readonly kind: "ready"; readonly name: string; readonly created: boolean }
  /** Named, because a notebook that could not be made must not be named to the staff as if it were. */
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The seat's notebook, made if this host can make one.
 *
 * IDEMPOTENT BY THE SHELF, not by a flag: an existing record under the name IS the notebook, so a
 * restart, a second cold start and a hundredth all cost one `resolveDir`. Nothing is stored about
 * whether creation happened.
 *
 * A GRANT THAT FAILS DOES NOT UNMAKE THE RECORD, and does not pretend the notebook is usable
 * either: the record stays (records are cheap; a deleted one that was misbehaving is not), and
 * this returns the refusal, so the briefing says nothing about a notebook the staff cannot write.
 */
export const ensureNotebook = (opts: EnsureNotebookOptions): NotebookHome => {
  const { seat, owner, custody, resolveDir, grant } = opts;
  if (custody === null) return { kind: "refused", reason: "this host holds no custody; it was started without a held root" };
  if (owner === null || owner === "") {
    return {
      kind: "refused",
      reason: "this host has no seat of its own, and a notebook is founded by the person whose "
        + "instructions it carries -- founding it under the staff's own seat would make the staff "
        + "the authority on what it has been told to do",
    };
  }
  if (owner === seat) {
    return { kind: "refused", reason: `${seat} is this host's own seat, so it has no staff notebook` };
  }
  const name = notebookName(seat);
  if (resolveDir(name) !== null) return { kind: "ready", name, created: false };
  try {
    custody.birth(name, owner, { clear: true });
  } catch (error) {
    return { kind: "refused", reason: error instanceof Error ? error.message : String(error) };
  }
  const granted = grant({ record: name, seat: owner, grantee: seat });
  if (!granted.ok) {
    return { kind: "refused", reason: granted.refusal ?? `${seat} could not be granted a key in ${JSON.stringify(name)}` };
  }
  return { kind: "ready", name, created: true };
};
