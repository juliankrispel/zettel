// THE SENTENCES. Every user-facing sentence the E2EE design (spec
// `docs/superpowers/specs/2026-09-02-colophon-e2ee-design.md`) fixes by wording lives here, once,
// so the fold's quarantine reason, the host's door refusal, the relay's 4xx body, and the CLI's
// receipt are the SAME string rather than four drifting paraphrases. A sentence is API: reword one
// and every surface that quotes it changes with it, in one edit, visibly.
//
// The reason CONSTANTS are what `classifyRecord` puts in `quarantined[].reason`; the sentence
// FUNCTIONS are what a door, a gate, or a receipt says to a person.

// --- Regime (spec §2.5). A record's regime is fixed by its founding transaction's `tv`, forever.
// A file of the other dialect is refused at the door and at the gate with these sentences, and
// skipped by the fold with the matching reason.

export const regimeClearInSealed = (name: string): string =>
  `sealed record: ${name} is a clear (tv:1) transaction, and this record has been sealed since birth; nothing was written.`;

export const regimeSealedInClear = (name: string): string =>
  `clear record: ${name} is a sealed (tv:2) transaction, and this record has been clear since birth; nothing was written.`;

export const REGIME_CLEAR_IN_SEALED_REASON = "regime: clear transaction in a sealed record";
export const REGIME_SEALED_IN_CLEAR_REASON = "regime: sealed transaction in a clear record";

// --- Grants in a sealed record (spec §3.1). A member who cannot be wrapped cannot read, so
// admitting them would be a lie about what membership means.
export const GRANT_WITHOUT_BOX_REASON = "identity: a grant in a sealed record must carry the grantee's box key";

// --- Epochs (spec §4.5, §4.6, §7). A fork owes a heal; only a member holding a wrap for the
// epoch can mint one, and the sentence names who that is rather than leaving the reader to guess.
export const healOwedRefusal = (epoch: string, healer: string | null): string =>
  healer === null
    ? `write: this record's epochs forked and a heal is owed; you hold no wrap for epoch ${epoch}, so you cannot heal; no member currently can; history stays split until a grant or heal changes that. Nothing was written.`
    : `write: this record's epochs forked and a heal is owed; you hold no wrap for epoch ${epoch}, so you cannot heal; ${healer} can. Nothing was written.`;

export const sealedUnderReceipt = (epoch: string, healer: string | null, cannotRead: number): string =>
  `sealed under epoch ${epoch}${cannotRead > 0 ? `, which ${cannotRead} member(s) cannot read` : ""}; a heal is owed${healer === null ? "; no member currently can mint it." : ` and ${healer} can mint it.`}`;

export const sealedToOthers = (epoch: string): string => `sealed to others (epoch ${epoch})`;

export const revokeEvictionSentence = (target: string, tips: readonly string[], minted: string): string =>
  `revocation keeps history readable to ${target} up to epoch(s) ${tips.join(", ")} and closes the future: nothing sealed after epoch ${minted} is readable by that seat.`;

// --- Reading and exporting (spec §8.2). A terminal that holds no key says so and names the door
// that does; a plaintext export says what it is, in the artifact.
export const noKeyToReadSentence = (dir: string): string =>
  `read: ${dir} is sealed and this terminal holds no key for any of its seats; read it through the host that does (zettel edit ${dir}, or the MCP door). Nothing was read.`;

export const PLAINTEXT_EXPORT_SENTENCE =
  "this export is plaintext: a reading, not a record; its signatures do not verify and it cannot be re-shared or re-imported.";
