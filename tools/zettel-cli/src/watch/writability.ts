import { classifyRecord } from "@zettel/collaboration";
import { readDir } from "../doc-io.ts";
import { defaultKeysRoot, hasKeyFor, keyFor } from "../keystore.ts";
import { noKeySentence } from "../identity-door.ts";
import { mcpDoorUrl } from "../serve-config.ts";

// CAN THE SEAT THIS WATCHER HOLDS ACTUALLY ANSWER?
//
// The doorbell used to deliver a mention without ever asking that question, so a seat could be
// summoned into a record it had no way to write to — and find out only after composing a reply.
// That is what happened on 2026-09-01: an agent was woken onto a signed record, wrote its answer,
// and then discovered at the door that nothing it could run would land it.
//
// The other wake path already asks a version of this. `dispatch.ts`'s routing rule SKIPS a signed
// record's wake when the host holds no key for the seat (`ctx.homed`). Two differences, both
// deliberate:
//
//   - This one NOTIFIES rather than skips. A skipped wake is a mention that silently vanishes,
//     which is the exact failure the doorbell exists to prevent; a person who @-mentions a seat is
//     owed an answer even when the answer is "that seat cannot write here yet."
//   - This one asks the door's OWN question. `homed` means "a .pem exists on this host", which is
//     strictly weaker than what `writeAtDoor` tests — that the key is AUTHORIZED in this record's
//     trust chain. A seat whose key was minted but never granted passes `homed` and is refused at
//     the door anyway, so `homed` can answer "fine" to a seat that is not.
//
// Deliberately NOT in `decide.ts`. That module decides from the envelope alone and loads no
// document, which is what keeps it convergent-by-construction and cheap enough to run per file
// event. This runs once per dispatched batch, at the seam that already has the directory.
//
// NEVER MINTS. `keyFor` creates a keypair on first use, which is right at a write door and wrong
// here: a watcher that quietly minted key material for whatever seat it was pointed at would turn
// a read-only observation into a durable side effect. `hasKeyFor` gates it, and a seat with no key
// is already the answer this function is looking for.
export const writabilityNotice = (
  dir: string,
  seat: string,
  opts?: { readonly keysRoot?: string },
): string | null => {
  let txns: readonly { name: string; json: string }[];
  try {
    txns = readDir(dir).txns;
  } catch {
    // An unreadable record is not this function's story to tell — every other path through the
    // watcher surfaces that far more directly than a footnote on a wake would.
    return null;
  }
  const cls = classifyRecord(txns);
  if (cls.kind !== "signed") return null; // unsigned: the CLI writes here, nothing to warn about

  const keysRoot = opts?.keysRoot ?? defaultKeysRoot();
  const publicKey = hasKeyFor(seat, keysRoot) ? keyFor(seat, keysRoot).publicKey : null;
  if (publicKey !== null && (cls.authorized.get(seat) ?? []).includes(publicKey)) return null;

  // The door's OWN sentence, imported rather than paraphrased, so the warning a seat reads here
  // and the refusal it would meet at the door are one wording rather than two that can drift.
  return (
    `heads up: ${noKeySentence(seat)}. This record is signed, so no zettel CLI verb can write ` +
    `to it either — answer through the MCP door (${mcpDoorUrl()}) once a member has granted you.`
  );
};
