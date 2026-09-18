import { prepareMentionHire } from "./mention-hire.ts";
import type { CustodyHandlers } from "./custody.ts";
import type { OnLanded } from "./identity-door.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Client, classifyRecord, recordIdOf } from "@zettel/collaboration";
import { isMintableSeat } from "@zettel/collaboration/src/seat-grammar.ts";
import { readDir } from "./doc-io.ts";
import { viewsOf } from "./epoch-keys.ts";
import { hasKeyFor, keyFor } from "./keystore.ts";
import { loadBinding } from "./sync-state.ts";
import { parseInvite, pendingSeatsFor, redeemPayload } from "./invite.ts";
import { writeStoredSeat } from "./seat.ts";
import { relayClient } from "./relay-client.ts";
import { titleOf } from "./shelf-state.ts";
import { checkGrantRules } from "./identity-door.ts";
import type { McpCtx, McpTool } from "./mcp.ts";

export const relayOrigin = (value: string): string => {
  const url = new URL(value);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)))
    || url.username || url.password || url.search || url.hash || url.pathname !== "/") {
    throw new Error("Use an HTTPS relay origin, or HTTP on loopback for a local relay.");
  }
  return url.origin;
};

/** The person's HTTP door reuses the existing share/invite/join protocol. */
export const invitationDoor = (opts: { keysRoot: string; syncRoot: string; configDir: string; tools: readonly McpTool[]; custody?: CustodyHandlers | null; onLanded?: OnLanded }) => {
  const call = async (name: string, args: Record<string, unknown>, ctx: McpCtx) =>
    JSON.parse(await opts.tools.find(t => t.name === name)!.call(args, ctx));
  // Joins reserve directories after network reads. Serialize this host's invitation accepts.
  let joining: Promise<unknown> = Promise.resolve();
  const person = (value: unknown): string => {
    if (typeof value !== "string" || value.includes("/") || !isMintableSeat(value)) throw new Error("Use a person's name: lowercase letters, numbers and interior hyphens.");
    return value;
  };
  return async (action: "people" | "invite" | "join" | "find" | "hire", args: Record<string, unknown>, ctx: McpCtx): Promise<unknown> => {
    if (action === "find") {
      const seat = person(args.seat);
      const rows = ctx.list().filter(row => recordIdOf(readDir(row.dir).txns) === args.recordId);
      if (rows.length !== 1 || !hasKeyFor(seat, opts.keysRoot)) return { found: false };
      const row = rows[0]!, cls = classifyRecord(readDir(row.dir).txns);
      if (cls.kind !== "signed" || cls.revoked.has(seat) || !(cls.authorized.get(seat) ?? []).includes(keyFor(seat, opts.keysRoot).publicKey)) return { found: false };
      return { found: true, name: row.name, seat };
    }
    if (action === "join") {
      const accept = async () => {
        if (typeof args.blob !== "string" || args.blob.length > 16384) throw new Error("This invitation is invalid.");
        const invite = parseInvite(args.blob);
        person(invite.seat); relayOrigin(invite.relay);
        if (!/^[A-Za-z0-9_-]{43}$/.test(invite.recordId) || !/^[A-Za-z0-9_-]{43}$/.test(invite.secret)) throw new Error("This invitation is invalid.");
        const matches = ctx.list().filter(row => recordIdOf(readDir(row.dir).txns) === invite.recordId);
        if (matches.length > 1) throw new Error("This record has multiple local copies; choose one before joining.");
        let row = matches[0];
        if (row) {
          const cls = classifyRecord(readDir(row.dir).txns);
          if (cls.kind !== "signed") throw new Error("This record has no valid membership chain.");
          if (cls.revoked.has(invite.seat)) throw new Error(`${invite.seat} was revoked from this record; a revoked name cannot be invited again.`);
          const binding = loadBinding(opts.syncRoot, invite.recordId, ctx.list().map(r => r.dir), row.dir);
          const owns = hasKeyFor(invite.seat, opts.keysRoot) && (cls.authorized.get(invite.seat) ?? []).includes(keyFor(invite.seat, opts.keysRoot).publicKey);
          if (!owns) {
            if (binding?.relay !== invite.relay || !binding.pendingInvites.some(p => p.seat === invite.seat && p.secret === invite.secret)) throw new Error("This invitation cannot open the existing local copy as that person.");
            const key = keyFor(invite.seat, opts.keysRoot);
            const posted = await relayClient(binding.relay).postJoin(invite.recordId, redeemPayload(invite, key.publicKey, key.box.publicKey));
            if (posted.status !== 200 && posted.status !== 201) throw new Error("The relay could not accept your join. Open the invitation again to retry.");
          }
        } else {
          const preview = JSON.parse(Buffer.from(args.blob, "base64url").toString("utf8"));
          const label = typeof preview.title === "string" ? preview.title.toLowerCase().replace(/[^a-z0-9]+/gu, "-").slice(0, 48).replace(/^-|-$/gu, "") : "";
          const result = await call("zettel_join", { blob: args.blob, name: `${label || "shared"}-${invite.recordId.slice(0, 12)}` }, ctx);
          row = ctx.resolveDir(result.name) ?? undefined;
          if (!row) throw new Error("The joined record is not yet on this shelf. Open the invitation again.");
        }
        writeStoredSeat(row.dir, invite.seat, { configDir: opts.configDir });
        return { name: row.name, seat: invite.seat, recordId: invite.recordId };
      };
      const result = joining.then(accept, accept);
      joining = result.then(() => undefined, () => undefined);
      return result;
    }
    if (typeof args.record !== "string") throw new Error("Choose a record first.");
    const row = ctx.resolveDir(args.record);
    if (!row) throw new Error("This record is not on the shelf.");
    const { txns } = readDir(row.dir), cls = classifyRecord(txns), id = recordIdOf(txns);
    if (action === "people" && cls.kind === "unsigned") return { regime: "unsigned", canInvite: false, canGrant: false, people: [] };
    if (cls.kind !== "signed" || id === null) throw new Error("Invitations need a signed record.");
    const actor = person(args.seat);
    const canGrant = !cls.revoked.has(actor) && hasKeyFor(actor, opts.keysRoot)
      && (cls.authorized.get(actor) ?? []).includes(keyFor(actor, opts.keysRoot).publicKey);
    const canInvite = actor === cls.founder && canGrant;
    const binding = loadBinding(opts.syncRoot, id, ctx.list().map(r => r.dir), row.dir);
    const pending = binding ? pendingSeatsFor(txns, binding.pendingInvites) : [];
    const view = viewsOf(row.dir, opts.keysRoot);
    const title = (view ? titleOf(new Client(actor, view.baseJson, view.txns).doc) ?? row.name : row.name).replace(/\s+/gu, " ").slice(0, 250);
    if (action === "people") return {
      title, regime: cls.regime, founder: cls.founder, canInvite, canGrant,
      people: [...new Set([...cls.authorized.keys(), ...cls.revoked.keys(), ...pending])].map(seat => ({
        seat, state: cls.revoked.has(seat) ? "revoked" : pending.includes(seat) ? "invited" : "joined",
      })),
    };
    if (action === "hire") {
      if (cls.revoked.has(actor) || !hasKeyFor(actor, opts.keysRoot) || !(cls.authorized.get(actor) ?? []).includes(keyFor(actor, opts.keysRoot).publicKey)) throw new Error("Your seat needs a grant in this record before hiring an agent.");
      return prepareMentionHire(args, ctx, { ...opts, custody: opts.custody ?? null });
    }
    if (!canInvite) throw new Error("Only this record's founder can send invitations from this Mac.");
    const invitee = person(args.invitee);
    const admission = checkGrantRules(cls, actor, invitee, ["invitation-placeholder"]);
    if (!admission.ok) throw new Error(admission.refusal);
    let relay = binding?.relay;
    if (!relay) {
      let settings: { relay?: string } = {};
      try { settings = JSON.parse(readFileSync(join(opts.configDir, "sharing.json"), "utf8")); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("The sharing preference could not be read."); }
      relay = relayOrigin(settings.relay ?? "https://relay.colophon.news");
      await call("zettel_share", { record: row.name, relay }, ctx);
    }
    const minted = await call("zettel_invite", { record: row.name, seat: invitee }, ctx);
    // Labels are a preview, never authority. The existing join verifies the actual record.
    const blob = Buffer.from(JSON.stringify({ ...parseInvite(minted.blob), title, inviter: actor, regime: cls.regime })).toString("base64url");
    return { url: `colophon://join#${blob}`, seat: invitee };
  };
};
