import { createHash } from "node:crypto";
import { Client, classifyRecord } from "@zettel/collaboration";
import { isMintableSeat } from "@zettel/collaboration/src/seat-grammar.ts";
import { readDir, withTxnMessage } from "./doc-io.ts";
import { bodyReadings } from "./reading.ts";
import { ensureNotebook, notebookName } from "./notebooks.ts";
import { checkGrantRules, grantAtDoor, writeAtDoor, type OnLanded } from "./identity-door.ts";
import { hasKeyFor, keyFor, introduceSeat, introductionOf, listIntroductions } from "./keystore.ts";
import type { CustodyHandlers } from "./custody.ts";
import type { McpCtx } from "./mcp.ts";

/** Called only after the local person’s invitation door checks their granted key. */
export const prepareMentionHire = (args: Record<string, unknown>, ctx: McpCtx, opts: {
  keysRoot: string; syncRoot: string; custody: CustodyHandlers | null; onLanded?: OnLanded;
}) => {
  const { name, holder, briefing, seat: owner, record } = args;
  if (typeof name !== "string" || name.includes("/") || !isMintableSeat(name)) throw new Error("Choose a new name using lowercase letters, numbers and interior hyphens.");
  if (holder !== "session" && holder !== "claude") throw new Error("Choose Claude Code or a session of yours.");
  if (typeof briefing !== "string" || !briefing.trim() || briefing.length > 16000) throw new Error("Write a briefing of 1–16000 characters before sending.");
  if (typeof owner !== "string" || typeof record !== "string") throw new Error("Choose a record and person first.");
  const seat = `${name}/${holder}`, notebook = notebookName(seat);
  const source = ctx.resolveDir(record);
  if (!source) throw new Error("Choose a record first.");
  const cls = classifyRecord(readDir(source.dir).txns);
  if (cls.kind !== "signed" || cls.revoked.has(seat)) throw new Error(`${seat} cannot be hired in this record.`);
  const existingKey = hasKeyFor(seat, opts.keysRoot) ? keyFor(seat, opts.keysRoot).publicKey : "new-agent";
  const admission = checkGrantRules(cls, owner, seat, [existingKey]);
  if (!admission.ok) throw new Error(admission.refusal);
  if ([...cls.authorized.keys(), ...listIntroductions(opts.keysRoot).map(row => row.seat)].some(known => known !== seat && known.split("/")[0] === name)) throw new Error(`${name} already names someone. Choose their full seat or a new name.`);
  const marker = `hire:${createHash("sha256").update(JSON.stringify([record, owner, seat, briefing])).digest("hex")}`;
  const existing = ctx.resolveDir(notebook);
  let seeded = false;
  if (existing) {
    const files = readDir(existing.dir), trust = classifyRecord(files.txns);
    if (trust.kind !== "signed" || trust.regime !== "clear" || trust.founder !== owner || trust.revoked.has(seat)) throw new Error("That notebook belongs to another seat. Choose another name.");
    seeded = files.txns.some(file => trust.valid.has(file.name) && JSON.parse(file.json).meta?.message === marker);
    const client = new Client(owner, files.baseJson, files.txns.filter(file => trust.valid.has(file.name)));
    // Only a matching retry is seeded; an empty notebook of this owner's is still hireable.
    if (!seeded && bodyReadings(client.doc).some(row => row.text.trim() !== "")) throw new Error("That agent already has a briefing. Mention its full seat instead.");
  }
  // A key already held means the name is taken -- hiring is the act that mints one (below), so the
  // only seat that may already hold a key here is this same hire being retried, which `seeded` names.
  if (hasKeyFor(seat, opts.keysRoot) && !seeded) throw new Error(`${seat} already exists. Choose its full seat in the @ menu.`);
  if (args.check === true) return { seat, notebook };
  if (args.check !== undefined && args.check !== false) throw new Error("check must be a boolean.");
  // HIRING IS INTRODUCING (board row 180). In-app runners are retired, so a hire no longer stores a
  // command anywhere: it introduces the seat -- which is what makes it met -- and grants it. Whoever
  // holds the seat is brought to it over the MCP door and answers by waiting.
  if (introductionOf(seat, opts.keysRoot) === null) introduceSeat(seat, briefing.replace(/\s+/gu, " ").slice(0, 200), opts.keysRoot);
  const grant = grantAtDoor(ctx, opts.keysRoot, { ...(opts.onLanded ? { onLanded: opts.onLanded } : {}) });
  const home = ensureNotebook({ seat, owner, custody: opts.custody, resolveDir: ctx.resolveDir, grant });
  if (home.kind === "refused") throw new Error(home.reason);
  const dir = ctx.resolveDir(notebook)!.dir;
  const notebookTrust = classifyRecord(readDir(dir).txns);
  if (notebookTrust.kind !== "signed" || !notebookTrust.authorized.has(seat)) {
    const admitted = grant({ record: notebook, seat: owner, grantee: seat });
    if (!admitted.ok) throw new Error(admitted.refusal);
  }
  if (!seeded) {
    const files = readDir(dir), trust = classifyRecord(files.txns);
    const client = new Client(owner, files.baseJson, files.txns.filter(file => trust.kind === "signed" && trust.valid.has(file.name)));
    client.reserveCounters(files.txns);
    const file = withTxnMessage(client.appendBlocks([{ kind: "paragraph", text: briefing, spans: [] }], undefined, undefined, "hire", Date.now()), marker);
    writeAtDoor(dir, file, owner, files.txns, { keysRoot: opts.keysRoot }, { syncRoot: opts.syncRoot, ...(opts.onLanded ? { onLanded: opts.onLanded } : {}) });
  }
  if (!cls.authorized.has(seat)) {
    const granted = grant({ record, seat: owner, grantee: seat });
    if (!granted.ok) throw new Error(granted.refusal);
  }
  return { seat, notebook };
};
