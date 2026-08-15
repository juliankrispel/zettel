// tools/zettel-cli/test/txn-digest.ts
import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * A record's bytes, as one digest: base.json plus every transaction file, name-sorted.
 *
 * Shared by every "reading never writes" gate. Names ride into the hash alongside contents, so
 * a file that appears or vanishes changes the digest even if the remaining bytes are identical.
 */
export const digestOf = (record: string): string => {
  const parts: string[] = [];
  const txns = join(record, "txns");
  for (const name of (readdirSync(txns, { recursive: true }) as string[]).sort()) {
    const full = join(txns, name);
    if (statSync(full).isDirectory()) continue;
    parts.push(`${name}:${createHash("sha256").update(readFileSync(full)).digest("hex")}`);
  }
  parts.push(`base.json:${createHash("sha256").update(readFileSync(join(record, "base.json"))).digest("hex")}`);
  return createHash("sha256").update(parts.join("\n")).digest("hex");
};
