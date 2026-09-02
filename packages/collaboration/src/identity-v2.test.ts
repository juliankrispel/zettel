// THE tv:2 ENVELOPE AND THE REGIME (spec §2.1, §2.5, §3.1, §4.2). identity.test.ts owns tv:1;
// this file owns the sealed dialect: that a tv:2 envelope parses, verifies, and is strict about
// its field set; that a sealed founding self-grant classifies as a signed record whose regime is
// sealed and whose salt is readable; and that a record refuses the other dialect for life.
import { expect, test } from "vitest";
import {
  classifyRecord, envelopeOf, mintKeypair, parseAnyTxn, signSealedTxnFile, signTxnFile, txnToJson,
  verifySignature,
} from "./index.ts";
import { mintBoxKeypair, mintEpochKey, mintRecordSalt, sealContent, wrapEpochKey } from "./seal.ts";
import { sealedHalfOf } from "./identity.ts";
import { GRANT_WITHOUT_BOX_REASON, REGIME_CLEAR_IN_SEALED_REASON, REGIME_SEALED_IN_CLEAR_REASON } from "./sentences.ts";

const founder = mintKeypair();
const founderBox = mintBoxKeypair();
const salt = mintRecordSalt();
const epoch0 = mintEpochKey();

const sealedFile = (
  seat: string,
  range: string,
  seq: number,
  epochName: string,
  extra: {
    grant?: { seat: string; keys: string[]; box?: string };
    mint?: { parents: string[]; salt?: string };
    wraps?: ReturnType<typeof wrapEpochKey>[];
  } = {},
) => {
  const name = `${seat}.${range}.json`;
  const enc = sealContent({
    epochKey: epoch0, recordSalt: salt, epochName, fileName: name,
    plaintext: sealedHalfOf({ meta: { agent: seat, origin: "test" }, ops: [] }),
  });
  return signSealedTxnFile(
    { name, sealed: { epoch: epochName, enc } },
    { agent: seat, range, seq, key: founder.publicKey, ...extra },
    founder.privateKeyPem,
  );
};

const sealedBirth = () => {
  const name = "julian.0.json";
  const wrap = wrapEpochKey({
    epochKey: epoch0, recordSalt: salt, epochName: name,
    granterSeat: "julian", granteeSeat: "julian", granteeBox: founderBox.publicKey,
  });
  return sealedFile("julian", "0", 1, name, {
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrap],
  });
};

const clearFile = (seat: string, range: string, seq: number) =>
  signTxnFile(
    {
      name: `${seat}.${range}.json`,
      json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "test" } }, range, "test", { seq, time: 0 })),
    },
    { key: founder.publicKey },
    founder.privateKeyPem,
  );

test("a tv:2 envelope parses, verifies, and is refused on any unknown field or a tv:3", () => {
  const f = sealedBirth();
  const env = parseAnyTxn(f.json);
  expect(env.tv).toBe(2);
  expect(verifySignature(f.json).ok).toBe(true);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":3'))).toThrow(/unsupported txn format tv 3/);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":2,"pack":1'))).toThrow(/unknown field `pack`/);
  expect(() => parseAnyTxn(f.json.replace('"tv":2', '"tv":2,"ops":[]'))).toThrow(/unknown field `ops`/);
});

test("a sealed founding self-grant classifies as signed + sealed, with the salt", () => {
  const cls = classifyRecord([sealedBirth()]);
  expect(cls.kind).toBe("signed");
  if (cls.kind !== "signed") return;
  expect(cls.regime).toBe("sealed");
  expect(cls.salt).toBe(salt);
  expect([...cls.valid]).toEqual(["julian.0.json"]);
});

test("a clear founding classifies as clear, and a tv:2 file in it is quarantined with the regime reason", () => {
  const birth = signTxnFile(
    clearFile("julian", "0", 1),
    { key: founder.publicKey, grant: { seat: "julian", keys: [founder.publicKey] } },
    founder.privateKeyPem,
  );
  const cls = classifyRecord([birth, sealedFile("julian", "1", 2, "julian.0.json")]);
  expect(cls.kind === "signed" && cls.regime).toBe("clear");
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason)
    .toBe(REGIME_SEALED_IN_CLEAR_REASON);
});

test("a tv:1 file in a sealed record is quarantined with the regime reason", () => {
  const cls = classifyRecord([sealedBirth(), clearFile("julian", "1", 2)]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason)
    .toBe(REGIME_CLEAR_IN_SEALED_REASON);
});

test("a grant without a box key in a sealed record is quarantined", () => {
  const nik = mintKeypair();
  const g = sealedFile("julian", "1", 2, "julian.0.json", { grant: { seat: "nik", keys: [nik.publicKey] } });
  const cls = classifyRecord([sealedBirth(), g]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason)
    .toBe(GRANT_WITHOUT_BOX_REASON);
});
