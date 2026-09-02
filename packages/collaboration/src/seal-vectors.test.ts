// FROZEN VECTORS. Generated once with E2EE_VECTORS_WRITE=1, committed, and reproduced forever.
// Fixed inputs: fixed keys (PEM), fixed salt, fixed names, fixed nonce, fixed ephemeral key.
import { expect, test } from "vitest";
import { existsSync, readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { contentSubkey, mintBoxKeypair, sealContent, wrapEpochKey } from "./seal.ts";

const DIR = join(dirname(fileURLToPath(import.meta.url)), "fixtures", "e2ee-vectors");
const WRITE = process.env["E2EE_VECTORS_WRITE"] === "1";

// Deterministic inputs. The keys below are minted ONCE when WRITE=1 and stored in the fixture;
// afterwards they are read back so the vector is self-contained.
interface Vectors {
  readonly epochKeyHex: string; readonly recordSalt: string; readonly epochName: string; readonly fileName: string;
  readonly nonceHex: string; readonly plaintext: string;
  readonly granteeBox: string; readonly granteeBoxPrivateKeyPem: string; readonly ephPrivateKeyPem: string;
  readonly granterSeat: string; readonly granteeSeat: string;
  readonly expected: { readonly subkeyHex: string; readonly enc: string; readonly wrap: { epoch: string; to: string; eph: string; ct: string } };
}

const load = (): Vectors => JSON.parse(readFileSync(join(DIR, "vectors.json"), "utf8"));

const compute = (v: Omit<Vectors, "expected">) => {
  const epochKey = Buffer.from(v.epochKeyHex, "hex");
  const subkeyHex = contentSubkey({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, fileName: v.fileName }).toString("hex");
  const enc = sealContent({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, fileName: v.fileName, plaintext: v.plaintext, nonce: Buffer.from(v.nonceHex, "hex") });
  const wrap = wrapEpochKey({ epochKey, recordSalt: v.recordSalt, epochName: v.epochName, granterSeat: v.granterSeat, granteeSeat: v.granteeSeat, granteeBox: v.granteeBox, ephPrivateKeyPem: v.ephPrivateKeyPem });
  return { subkeyHex, enc, wrap };
};

test("the frozen vectors reproduce byte-for-byte", () => {
  if (WRITE || !existsSync(join(DIR, "vectors.json"))) {
    if (!WRITE) throw new Error("no vectors.json — run once with E2EE_VECTORS_WRITE=1");
    const grantee = mintBoxKeypair();
    const eph = mintBoxKeypair();
    const inputs = {
      epochKeyHex: "00112233445566778899aabbccddeeff00112233445566778899aabbccddeeff",
      recordSalt: "AAAAAAAAAAAAAAAAAAAAAA", epochName: "julian.0.json", fileName: "julian.1.json",
      nonceHex: "000102030405060708090a0b", plaintext: '{"meta":{"agent":"julian","origin":"test"},"ops":[]}',
      granteeBox: grantee.publicKey, granteeBoxPrivateKeyPem: grantee.privateKeyPem, ephPrivateKeyPem: eph.privateKeyPem,
      granterSeat: "julian", granteeSeat: "alice",
    };
    mkdirSync(DIR, { recursive: true });
    writeFileSync(join(DIR, "vectors.json"), JSON.stringify({ ...inputs, expected: compute(inputs) }, null, 2) + "\n");
  }
  const v = load();
  expect(compute(v)).toEqual(v.expected);
});
