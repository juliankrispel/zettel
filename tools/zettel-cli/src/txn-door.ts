import { classifyRecord, parseAnyTxn, signTxnFile, verifySignature } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { keyFor } from "./keystore.ts";
import { checkGrantRules, noKeySentence } from "./identity-door.ts";
import type { ServeOptions } from "../../butler/src/serve.ts";

// KASTEN'S OTHER DOOR: `POST /txn` (spec §4/§5). `identity-door.ts`'s `writeAtDoor` covers the
// MCP write tools, which mint a FRESH carrier and only have to decide whether to sign it.
// `acceptTxn` here is the wire's door: bytes have already been built somewhere else -- Newsprint,
// a CLI acting through the record surface, a future peer -- and this decides whether they land
// as posted, get upgraded, or get refused. Wired into `ServeOptions.acceptTxn` by `serve-verb.ts`
// with the SAME `keysRoot` the MCP tools use, so a seat's key is one key regardless of which door
// it walked through.

/**
 * `acceptTxn(keysRoot)` is `ServeOptions["acceptTxn"]` -- called by `handlePostTxn`
 * (tools/butler/src/server.ts) between name validation and the write, never before, never after.
 *
 * Record/body combinations, exhaustively:
 * - Unsigned record → VERBATIM, always, regardless of what was posted (the byte-identity gate:
 *   today's records, and everyone posting to them, see no change at all).
 * - `malformed-signed` record (a tampered/deleted birth, spec §2 case 2) → refused: there is no
 *   live trust chain to write into, so nothing this door does could be honest.
 * - Signed record, a posted name that does not match the posted envelope's own `<agent>.
 *   <range>.json` (Ruling 12, task-7 review) → refused, naming both values. `POST /txn` is the
 *   one surface where the filename and the body are independently caller-controlled; without
 *   this, a validly-signed body from an AUTHORIZED seat could still land on disk under a
 *   DIFFERENT seat's filename, polluting that seat's counter ledger.
 * - Signed record, posted `tv:0` (name matches) → UPGRADED: mints nothing new (the caller
 *   already minted the carrier), just signs the posted bytes with the poster's own keystore key
 *   -- but only when that key is already authorized in this record's trust chain; otherwise
 *   refused with the same sentence `writeAtDoor` uses, naming `zettel_grant` as the remedy.
 * - Signed record, posted `tv:1` (name matches) → VERIFIED: `verifySignature` (chain-of-custody,
 *   canonical-form and signature all at once) plus an authorized-key check catches a wrong-key
 *   or tampered envelope (spec §7 tracer arms (b)/(c)); valid bytes pass through UNTOUCHED -- a
 *   `tv:1` post is already the canonical signed form (ADR 027's fixed point), so re-signing it
 *   would be a second canonicalization this door has no business performing. If the posted body
 *   is GRANT-shaped (`env.grant` present), it is additionally held to §3a's rules (rank/
 *   founder-exemption, keys-length, one-seat-one-key, self-grant, via `checkGrantRules`, the
 *   SAME checks and sentences `grantAtDoor`'s HTTP grant route uses) -- final-review M1: without
 *   this, a rank-violating or self-granting body signed by an AUTHORIZED seat landed 201 and sat
 *   as permanently-quarantined landfill, a misleading receipt for spec §3a's "refused at the
 *   door on write."
 * - EITHER signed branch, once it has decided what it is about to WRITE → the frontier
 *   (spec §5) is checked over those exact bytes: `classifyRecord` folded together with the
 *   existing set decides whether the arrival is actually chain-valid, not merely
 *   "currently-authorized-key-shaped." I2 (final review): the `tv:0` branch used to sign and
 *   `return` before this ever ran, so a REVOKED seat's above-frontier write (still
 *   `authorized` -- revocation never removes a seat from that map, only bounds its FUTURE
 *   writes) landed a 201 and sat as permanently-quarantined landfill, re-offered to the relay on
 *   every sync round. Both branches now fall through to the identical check below.
 * - Anything else (malformed JSON, an unsupported `tv`) → refused, naming why.
 */
// UNIFORM DOOR VOICE (task-7 controller ruling, deferred from task 4's review): the relay's spam
// gate (relay-handlers.ts's `txnPost`) has always prefixed every refusal `refused: `; this door
// used to hand back the bare fold reason. Ruled: this door adopts the relay's prefix convention
// FOR ALL of its refusals, not only the frontier one -- one uniform voice, so an above-frontier
// arrival built from the same fixture and presented to both doors reads byte-identical. The fold's
// own reason strings (identity.ts) are untouched; only this door's OWN wrapping changes.
const refuse = (message: string): { readonly ok: false; readonly refusal: string } => ({ ok: false, refusal: `refused: ${message}` });

export const acceptTxn = (keysRoot: string): NonNullable<ServeOptions["acceptTxn"]> =>
  (docDir, name, body) => {
    const { txns } = readDir(docDir);
    const cls = classifyRecord(txns);

    // UNSIGNED IS VERBATIM, ALWAYS. Not gated on what was posted -- an unsigned record's write
    // path is untouched by this slice, full stop.
    if (cls.kind === "unsigned") return { ok: true, bytes: body };

    if (cls.kind === "malformed-signed") {
      return refuse(`this record carries no live signed trust chain to write into (${cls.reason})`);
    }

    // cls.kind === "signed" from here down.
    let env: ReturnType<typeof parseAnyTxn>;
    try {
      env = parseAnyTxn(body);
    } catch (e) {
      return refuse(`identity: cannot parse the posted transaction (${(e as Error).message})`);
    }

    // Ruling 12 (task-7 review, Important): the POSTED name and the POSTED body are
    // independently caller-controlled -- unlike every filename this codebase mints itself
    // (always derived from the same Client whose seat IS the envelope agent), `?name=` can say
    // anything the filename grammar allows. Without this check a julian-signed body posted
    // under `nik.<range>.json` would authorize correctly (the envelope's `agent` is julian) but
    // land on disk under a name that lies about who wrote it and pollute `nik`'s counter ledger
    // (`nextCounterFor` derives purely from filenames). Checked BEFORE the tv:0/tv:1 branch
    // below -- `agent`/`range` exist on both envelope shapes -- and before any signing decision:
    // a mismatched name refuses regardless of who is authorized.
    const expectedName = `${env.agent}.${env.range}.json`;
    if (name !== expectedName) {
      return refuse(`identity: filename ${name} does not match its envelope's ${expectedName} — a renamed or forged file.`);
    }

    // `bytesToWrite` is what the door is ABOUT to write -- for tv:0, that's the freshly-SIGNED
    // bytes (I2, final review: the frontier must be checked over what actually lands on disk,
    // never the posted-but-unsigned bytes), for tv:1 the verified bytes pass through unchanged.
    let bytesToWrite: string;
    if (env.tv === 0) {
      const seat = env.agent;
      const seatKey = keyFor(seat, keysRoot);
      const authorizedKeys = cls.authorized.get(seat) ?? [];
      if (!authorizedKeys.includes(seatKey.publicKey)) {
        return refuse(noKeySentence(seat));
      }
      const signed = signTxnFile({ name, json: body }, { key: seatKey.publicKey }, seatKey.privateKeyPem);
      bytesToWrite = signed.json;
    } else {
      // env.tv === 1 OR 2: already signed off the wire — a sealed (tv:2) body reaches this branch
      // too, and `verifySignature` handles both dialects. Verify the signature and the
      // canonical-form fixed point together (verifySignature does both), then check the signing
      // key is actually authorized in THIS record -- a valid signature under an unauthorized (or
      // foreign) key is exactly the impersonation arm, not a pass.
      //
      // OWED, Task 10: the REGIME check (spec §2.5). This door does not yet refuse a clear body
      // posted into a sealed record, or the mirror, with the sentences in `sentences.ts`
      // (`regimeClearInSealed` / `regimeSealedInClear`). The fold quarantines such a file by
      // name, so nothing wrong lands in the doc — but the door should refuse it before it is
      // written at all.
      const verified = verifySignature(body);
      if (!verified.ok) {
        return refuse(`identity: posted transaction does not chain-validate (${verified.reason})`);
      }
      const authorizedKeys = cls.authorized.get(verified.env.agent) ?? [];
      if (!authorizedKeys.includes(verified.env.key)) {
        return refuse(noKeySentence(verified.env.agent));
      }

      // A verified, authorized-key body can still be GRANT-shaped -- and a grant is more than an
      // ordinary write: §3a's rank/self-grant/one-seat-one-key/keys-length rules bind it too. The
      // read-side fold (`classifyRecord`) already enforces these on every arrival, so skipping this
      // would only ever produce landfill that quarantines on the very next read -- but §3a itself
      // says the door refuses, and a 201 for that landfill is a misleading receipt (final-review
      // M1). Held to the SAME sentences the HTTP grant route (`grantAtDoor`) refuses with.
      if (verified.env.grant !== undefined) {
        const check = checkGrantRules(cls, verified.env.agent, verified.env.grant.seat, verified.env.grant.keys);
        if (!check.ok) return refuse(check.refusal);
      }
      bytesToWrite = body;
    }

    // THE FRONTIER (spec §5): "doors still refuse ... at both doors." Key authorization alone
    // (above) answers "is this seat currently granted at all" — it says nothing about a
    // REVOKED seat's writes above the revoker's frontier, which is a property of classifying
    // this file TOGETHER WITH the existing set, not of the seat's current authorization (a
    // revoked seat's at-or-under-frontier writes stay valid forever; only above-frontier writes
    // fall — spec §5's own rule, `classifyRecord`'s job). The relay's spam gate
    // (relay-handlers.ts's `txnPost`) already runs this exact check for the identical reason;
    // this mirrors it so an above-frontier arrival is refused HERE — before it ever touches the
    // held record — rather than landing as silent, permanently-quarantined landfill that only a
    // later read would notice. I2 (final review): runs for BOTH branches now -- the tv:0 branch
    // used to `return` right after signing, above, entirely skipping this.
    const augmented = classifyRecord([...txns, { name, json: bytesToWrite }]);
    // Unreachable: `cls.kind === "signed"` already (the fallthrough above), and one more
    // well-formed file can only ever join or extend that SAME founding chain -- kind is a
    // property of the founding txn alone, never of an additional non-founding file. Named
    // rather than asserted away, so a future divergence between this and `classifyRecord`
    // fails loudly here instead of mis-refusing with a confusing message.
    if (augmented.kind !== "signed") {
      return refuse("identity: this record carries no live signed trust chain to write into.");
    }
    if (!augmented.valid.has(name)) {
      const reason = augmented.quarantined.find((q) => q.name === name)?.reason ?? "identity: not chain-valid.";
      return refuse(reason);
    }

    return { ok: true, bytes: bytesToWrite };
  };
