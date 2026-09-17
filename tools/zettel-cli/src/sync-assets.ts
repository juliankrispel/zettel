import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync, linkSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { classifyRecord, parseAnyTxn, parseSealedBase } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { heldEpochsFor, seatsWithKeys, viewsOf } from "./epoch-keys.ts";
import { keyFor } from "./keystore.ts";
import { ASSET_NAME, ASSET_ID, MAX_ASSET_BYTES, assetHash, assetId, packAsset, checkAssetPacket, unpackAsset } from "./relay-assets.ts";
import type { RelayClient } from "./relay-client.ts";

export interface AssetSyncReport {
  pushed: string[];
  fetched: string[];
  pending: string[];
  refused: { name: string; reason: string }[];
}

/** Only referenced files cross; orphan uploads and arbitrary files beside a record stay local. */
export const syncAssets = async (a: {
  dir: string; recordId: string; keysRoot: string; client: RelayClient; checkBinding: () => unknown;
}): Promise<AssetSyncReport | undefined> => {
  const { baseJson, txns } = readDir(a.dir), cls = classifyRecord(txns);
  if (cls.kind !== "signed") return;
  const views = viewsOf(a.dir, a.keysRoot);
  if (!views) return;
  const refs = new Map<string, { name: string; epoch: string | null }>();
  const collect = (value: unknown, epoch: string | null): void => {
    if (typeof value === "string") {
      if (ASSET_NAME.test(value)) refs.set(`${epoch ?? ""}:${value}`, { name: value, epoch });
      // Island props and reply bodies are themselves JSON in mark values.
      else if (value.startsWith("{") || value.startsWith("[")) {
        try { collect(JSON.parse(value), epoch); } catch { /* prose */ }
      }
    } else if (value && typeof value === "object") for (const child of Object.values(value)) collect(child, epoch);
  };
  collect(JSON.parse(views.baseJson), parseSealedBase(baseJson)?.epoch ?? null);
  const envelopes = new Map(txns.filter(t => cls.valid.has(t.name)).map(t => [t.name, parseAnyTxn(t.json)]));
  for (const t of views.txns) {
    if (!cls.valid.has(t.name)) continue;
    const env = envelopes.get(t.name)!;
    collect(JSON.parse(t.json), env.tv === 2 ? env.epoch : null);
  }
  if (refs.size === 0) return;
  const report: AssetSyncReport = { pushed: [], fetched: [], pending: [], refused: [] };
  const seats = seatsWithKeys(cls, a.keysRoot);
  const ring = new Map<string, Buffer>();
  for (const seat of seats) for (const [epoch, key] of heldEpochsFor(txns, seat, a.keysRoot)) ring.set(epoch, key);
  const signerSeat = seats.find(s => !cls.revoked.has(s) && cls.authorized.get(s)?.includes(keyFor(s, a.keysRoot).publicKey));
  const signer = signerSeat === undefined ? null : keyFor(signerSeat, a.keysRoot);
  // Refresh after transactions crossed: the relay may now have attachments announced by peers.
  const manifest = await a.client.manifest(a.recordId);
  const remote = (manifest.body as { assets?: unknown } | null)?.assets;
  if (manifest.status !== 200 || !Array.isArray(remote) || !remote.every(id => typeof id === "string" && ASSET_ID.test(id))) {
    report.refused.push({ name: "assets", reason: "relay needs an attachment-sync update or returned an invalid manifest" });
    report.pending.push(...[...refs.values()].map(r => r.name));
    return report;
  }
  const available = new Set<string>(remote), assetsDir = join(a.dir, "assets");
  for (const { name, epoch } of refs.values()) {
    try {
      a.checkBinding();
      const epochKey = epoch === null ? undefined : ring.get(epoch);
      if (epoch !== null && !epochKey) continue;
      const id = assetId(a.recordId, name, epoch, epochKey), path = join(a.dir, name);
      if (existsSync(assetsDir) && lstatSync(assetsDir).isSymbolicLink()) throw new Error("attachment: refusing a symlinked assets directory");
      let bytes: Buffer | undefined;
      const stat = lstatSync(path, { throwIfNoEntry: false });
      if (stat) {
        if (!stat.isFile() || stat.size > MAX_ASSET_BYTES) throw new Error("attachment: not a regular file within the 25 MiB limit");
        if (available.has(id)) continue; // No transfer: do not reread large files on every keystroke.
        bytes = readFileSync(path);
        if (assetHash(bytes) !== name.slice(7, 71)) throw new Error("attachment: local content hash does not match; file left untouched");
      }
      if (bytes && !available.has(id) && signer && signerSeat) {
        const result = await a.client.postAsset(a.recordId, packAsset({
          recordId: a.recordId, name, bytes, epoch, epochKey, salt: cls.salt,
          seat: signerSeat, key: signer.publicKey, privateKeyPem: signer.privateKeyPem,
        }));
        if (result.status !== 200 && result.status !== 201) throw new Error(`attachment upload refused (${result.status}): ${JSON.stringify(result.body)}`);
        available.add(id); report.pushed.push(name);
      } else if (!bytes && available.has(id)) {
        const result = await a.client.fetchAsset(a.recordId, id);
        if (result.status !== 200) throw new Error(`attachment download refused (${result.status})`);
        const packet = checkAssetPacket(result.body, a.recordId, cls, txns, false);
        if (packet.epoch !== epoch) throw new Error("attachment: wrong epoch");
        bytes = unpackAsset(packet, name, cls.salt, epochKey);
        a.checkBinding();
        mkdirSync(assetsDir, { recursive: true });
        if (lstatSync(assetsDir).isSymbolicLink()) throw new Error("attachment: refusing a symlinked assets directory");
        const temp = join(assetsDir, `.download-${randomUUID()}`);
        try {
          writeFileSync(temp, bytes, { flag: "wx" });
          try { linkSync(temp, path); } catch (err) {
            if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
            const existing = lstatSync(path);
            if (!existing.isFile() || existing.size > MAX_ASSET_BYTES || assetHash(readFileSync(path)) !== name.slice(7,71))
              throw new Error("attachment: a conflicting local file appeared during download; left untouched");
          }
        } finally { if (existsSync(temp)) unlinkSync(temp); }
        report.fetched.push(name);
      } else if (!bytes || !available.has(id)) report.pending.push(name);
    } catch (err) {
      report.pending.push(name);
      report.refused.push({ name, reason: (err as Error).message });
    }
  }
  return report;
};
