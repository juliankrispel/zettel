// THE EPOCH DAG, computed from clear fields of chain-valid transactions only. Spec §4.3–§4.7.
// Nothing here decrypts. Coverage is who WAS WRAPPED; whether a host can OPEN a wrap is the
// host's knowledge (epoch-keys.ts, task 8) and enters only as `held` in decideForWriter.
import type { RecordClass } from "./identity.ts";
import { parseAnyTxn } from "./identity.ts";
import type { Wrap } from "./seal.ts";
import type { TxnFile } from "./doc-dir.ts";

type Signed = Extract<RecordClass, { readonly kind: "signed" }>;

export interface EpochNode { readonly name: string; readonly parents: readonly string[]; readonly minter: string }

export interface EpochView {
  readonly nodes: ReadonlyMap<string, EpochNode>;
  readonly tips: readonly string[]; // sorted by name
  readonly coverage: ReadonlyMap<string, ReadonlySet<string>>; // epoch → member seats holding a wrap (members only)
  // Every wrap addressed to `seat`, from chain-valid files, paired with the AGENT of the file
  // that carried it (a controller ruling amending the brief: a later task needs to know who
  // granted a wrap, not just its content).
  readonly wrapsFor: (seat: string) => readonly { readonly wrap: Wrap; readonly granter: string }[];
  // Each member seat's X25519 box key, read from the chain-valid grant that admitted it
  // (`grant.box`; the founding self-grant admits the founder) — a controller ruling amending
  // the brief, exposed from the start because a later task needs it.
  readonly boxOf: ReadonlyMap<string, string>;
  readonly tainted: ReadonlySet<string>;
  readonly underCovered: ReadonlySet<string>;
  readonly healOwed: boolean;
  readonly eligible: readonly string[]; // members holding a wrap for every tip, sorted
  readonly expectedHealer: string | null;
}

const strCmp = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

// The fold's "member" (spec §4.3's "merged member" / §4.5's "merged member set"): a seat the
// record has admitted whose admission has not since been revoked. `cls.authorized` never drops a
// revoked seat's entry — the original grant that admitted it stays chain-valid forever, only its
// FUTURE writes and re-grants are blocked (spec §5) — so "current member" is authorized-minus-
// revoked, computed here rather than read off `authorized` alone.
const currentMembers = (cls: Signed): readonly string[] =>
  [...cls.authorized.keys()].filter((s) => !cls.revoked.has(s));

export const epochsOf = (cls: Signed, txns: readonly TxnFile[]): EpochView => {
  const members = new Set(currentMembers(cls));
  const revokedSeats = new Set(cls.revoked.keys());
  const nodes = new Map<string, EpochNode>();
  const wrapsByRecipient = new Map<string, { readonly wrap: Wrap; readonly granter: string }[]>();
  const coverage = new Map<string, Set<string>>();
  const boxOf = new Map<string, string>();

  for (const t of txns) {
    if (!cls.valid.has(t.name)) continue; // over chain-valid transactions only (spec §4.3)
    const env = parseAnyTxn(t.json);
    if (env.tv !== 2) continue; // this fold reads only the sealed dialect's clear fields
    if (env.mint !== undefined) nodes.set(t.name, { name: t.name, parents: env.mint.parents, minter: env.agent });
    if (env.grant?.box !== undefined) boxOf.set(env.grant.seat, env.grant.box);
    for (const w of env.wraps ?? []) {
      const list = wrapsByRecipient.get(w.to) ?? [];
      list.push({ wrap: w, granter: env.agent });
      wrapsByRecipient.set(w.to, list);
      // Coverage counts only current members (spec §4.3: "the member seats holding a wrap").
      if (members.has(w.to)) {
        const set = coverage.get(w.epoch) ?? new Set<string>();
        set.add(w.to);
        coverage.set(w.epoch, set);
      }
    }
  }

  // Tips: epochs with no child (spec §4.3).
  const hasChild = new Set<string>();
  for (const n of nodes.values()) for (const p of n.parents) hasChild.add(p);
  const tips = [...nodes.keys()].filter((n) => !hasChild.has(n)).sort(strCmp);

  // Tainted tip: its coverage intersects the merged fold's revoked set (spec §4.3) — read over
  // EVERY wrap ever addressed to a now-revoked seat, not just the member-only `coverage` map,
  // since a revoked seat is by definition no longer a "member" there.
  const revokedHolds = (epoch: string): boolean => {
    for (const [seat, list] of wrapsByRecipient)
      if (revokedSeats.has(seat) && list.some((e) => e.wrap.epoch === epoch)) return true;
    return false;
  };
  const tainted = new Set(tips.filter(revokedHolds));

  // Under-covered tip: a merged member lacks a wrap for it (spec §4.3).
  const underCovered = new Set(
    tips.filter((tip) => [...members].some((m) => !(coverage.get(tip)?.has(m) ?? false))),
  );

  // Eligible healer: a merged member holding a wrap for every tip. Expected healer: the
  // canonically-first eligible member — plain string order over seat names (spec §4.3; the fold
  // exports no dedicated seat comparator).
  const eligible = [...members]
    .filter((m) => tips.every((tip) => coverage.get(tip)?.has(m) ?? false))
    .sort(strCmp);

  return {
    nodes,
    tips,
    coverage,
    wrapsFor: (seat) => wrapsByRecipient.get(seat) ?? [],
    boxOf,
    tainted,
    underCovered,
    healOwed: tainted.size > 0 || underCovered.size > 0,
    eligible,
    expectedHealer: eligible[0] ?? null,
  };
};

export type WriterDecision =
  | { readonly kind: "seal"; readonly epoch: string; readonly receiptDebt: { readonly healer: string | null; readonly cannotRead: number } | null }
  | { readonly kind: "heal-then-seal"; readonly parents: readonly string[]; readonly wrapTo: readonly string[]; readonly rewrap: readonly { readonly epoch: string; readonly to: string }[] }
  | { readonly kind: "refuse"; readonly epoch: string; readonly healer: string | null };

/**
 * §4.4. `held` is the set of epochs this writer's host can actually open (Task 8 computes it
 * from the keystore). The view knows who WAS wrapped; the host knows what it CAN open — eligible
 * to heal requires both: a wrap for every tip (the fold's knowledge) AND that every tip is held
 * (the host's), because a heal must carry history forward and a member who cannot open a tip
 * cannot re-wrap it.
 *
 * §4.4's unifying sentence: an eligible writer ALWAYS heals when a heal is owed, whatever the
 * cause — taint or under-coverage alike. Only once that is decided does the ineligible-writer
 * branch consider taint (a confidentiality boundary: never seal under a tainted tip) versus
 * under-coverage (an availability defect: proceed under the safe tip, leave a debt receipt).
 */
export const decideForWriter = (view: EpochView, cls: Signed, seat: string, held: ReadonlySet<string>): WriterDecision => {
  const members = [...currentMembers(cls)].sort(strCmp);
  const canHeal = view.eligible.includes(seat) && view.tips.every((t) => held.has(t));
  if (view.healOwed && canHeal) {
    const rewrap: { epoch: string; to: string }[] = [];
    for (const tip of view.tips)
      for (const m of members)
        if (!(view.coverage.get(tip)?.has(m) ?? false)) rewrap.push({ epoch: tip, to: m });
    return { kind: "heal-then-seal", parents: view.tips, wrapTo: members, rewrap };
  }
  const safe = view.tips.filter((t) => !view.tainted.has(t) && held.has(t));
  if (safe.length === 0) {
    const first = view.tips.find((t) => !held.has(t)) ?? view.tips[0]!;
    return { kind: "refuse", epoch: first, healer: view.expectedHealer };
  }
  const epoch = safe[0]!;
  if (!view.healOwed) return { kind: "seal", epoch, receiptDebt: null };
  const cannotRead = members.filter((m) => !(view.coverage.get(epoch)?.has(m) ?? false)).length;
  return { kind: "seal", epoch, receiptDebt: { healer: view.expectedHealer, cannotRead } };
};
