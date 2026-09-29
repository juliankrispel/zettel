import { classifyRecord } from "@zettel/collaboration";
import { isMintableSeat } from "@zettel/collaboration/src/seat-grammar.ts";
import { readDir } from "./doc-io.ts";
import { checkGrantRules, grantAtDoor, type OnLanded } from "./identity-door.ts";
import { hasKeyFor, keyFor, introduceSeat, introductionOf, listIntroductions } from "./keystore.ts";
import type { McpCtx } from "./mcp.ts";

/** Called only after the local person’s invitation door checks their granted key. */
export const prepareMentionHire = (args: Record<string, unknown>, ctx: McpCtx, opts: {
  keysRoot: string; onLanded?: OnLanded;
}) => {
  const { name, holder, briefing, seat: owner, record } = args;
  if (typeof name !== "string" || name.includes("/") || !isMintableSeat(name)) throw new Error("Choose a new name using lowercase letters, numbers and interior hyphens.");
  if (holder !== "session" && holder !== "claude") throw new Error("Choose Claude Code or a session of yours.");
  if (typeof briefing !== "string" || !briefing.trim() || briefing.length > 16000) throw new Error("Write a briefing of 1–16000 characters before sending.");
  if (typeof owner !== "string" || typeof record !== "string") throw new Error("Choose a record and person first.");
  const seat = `${name}/${holder}`;
  const source = ctx.resolveDir(record);
  if (!source) throw new Error("Choose a record first.");
  const cls = classifyRecord(readDir(source.dir).txns);
  if (cls.kind !== "signed" || cls.revoked.has(seat)) throw new Error(`${seat} cannot be hired in this record.`);
  const existingKey = hasKeyFor(seat, opts.keysRoot) ? keyFor(seat, opts.keysRoot).publicKey : "new-agent";
  const admission = checkGrantRules(cls, owner, seat, [existingKey]);
  if (!admission.ok) throw new Error(admission.refusal);
  if ([...cls.authorized.keys(), ...listIntroductions(opts.keysRoot).map(row => row.seat)].some(known => known !== seat && known.split("/")[0] === name)) throw new Error(`${name} already names someone. Choose their full seat or a new name.`);
  // THE BRIEFING IS THE PURPOSE, and nothing else now. Until 2026-09-28 a hire also founded a
  // notebook record and wrote the briefing into it as the seat's memory; the memory abstraction is
  // retired (board row 180) -- whoever brings an agent supplies its context. Existing notebook
  // records are untouched, and the briefing still reaches the record as the mention the person is
  // composing when they hire.
  // TRIMMED LAST, AND NOT OPTIONAL: `introduceSeat` trims before it stores, so a purpose computed
  // without trimming can never equal the one read back -- which would make `seeded` below always
  // false and refuse the second of the `@` menu's two posts. Trim AFTER the slice, because a cut
  // at 200 can land mid-space and put the whitespace back.
  const purpose = briefing.replace(/\s+/gu, " ").slice(0, 200).trim();
  // A RETRY MUST COST NOTHING: the `@` menu posts this twice per hire, and a dropped response
  // makes a person press send again. The notebook used to carry a marker saying "this exact hire
  // already landed"; the introduction is now the only artifact a hire leaves, so its purpose is
  // the marker. Same seat, same briefing: idempotent. A seat that already exists under a
  // DIFFERENT briefing is not a retry -- including a seat introduced by some other route, whose
  // key alone would otherwise let a hire rewrite who it is for.
  const seeded = introductionOf(seat, opts.keysRoot)?.purpose === purpose;
  // A key already held means the name is taken -- hiring is the act that mints one (below), so the
  // only seat that may already hold a key here is this same hire being retried, which `seeded` names.
  if (hasKeyFor(seat, opts.keysRoot) && !seeded) throw new Error(`${seat} already exists. Choose its full seat in the @ menu.`);
  if (args.check === true) return { seat };
  if (args.check !== undefined && args.check !== false) throw new Error("check must be a boolean.");
  // HIRING IS INTRODUCING (board row 180). In-app runners are retired, so a hire no longer stores a
  // command anywhere: it introduces the seat -- which is what makes it met -- and grants it. Whoever
  // holds the seat is brought to it over the MCP door and answers by waiting.
  if (introductionOf(seat, opts.keysRoot) === null) introduceSeat(seat, purpose, opts.keysRoot);
  if (!cls.authorized.has(seat)) {
    const grant = grantAtDoor(ctx, opts.keysRoot, { ...(opts.onLanded ? { onLanded: opts.onLanded } : {}) });
    const granted = grant({ record, seat: owner, grantee: seat });
    if (!granted.ok) throw new Error(granted.refusal);
  }
  return { seat };
};
