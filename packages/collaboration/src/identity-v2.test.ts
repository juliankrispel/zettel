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

const BIRTH = "julian.0.json";

const wrapTo = (granteeSeat: string, epochName: string = BIRTH) =>
  wrapEpochKey({
    epochKey: epoch0, recordSalt: salt, epochName,
    granterSeat: "julian", granteeSeat, granteeBox: founderBox.publicKey,
  });

// The founding shape (spec §4.2's founding row, §2.3, §3.1), with every clause a parameter. The
// negative tests below break exactly ONE clause each and SIGN the result — never string-patch
// signed bytes — so the signature still verifies and the only thing that fails is the shape.
const sealedBirthWith = (extra: Parameters<typeof sealedFile>[4]) => sealedFile("julian", "0", 1, BIRTH, extra);

const sealedBirth = () =>
  sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrapTo("julian")],
  });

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
  expect(cls.kind === "signed" && cls.valid.has("julian.1.json")).toBe(false);
});

test("a tv:1 file in a sealed record is quarantined with the regime reason", () => {
  const cls = classifyRecord([sealedBirth(), clearFile("julian", "1", 2)]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason)
    .toBe(REGIME_CLEAR_IN_SEALED_REASON);
  expect(cls.kind === "signed" && cls.valid.has("julian.1.json")).toBe(false);
});

test("a grant without a box key in a sealed record is quarantined", () => {
  const nik = mintKeypair();
  const g = sealedFile("julian", "1", 2, "julian.0.json", { grant: { seat: "nik", keys: [nik.publicKey] } });
  const cls = classifyRecord([sealedBirth(), g]);
  expect(cls.kind === "signed" && cls.quarantined.find((q) => q.name === "julian.1.json")?.reason)
    .toBe(GRANT_WITHOUT_BOX_REASON);
});

// --- THE FOUNDING SHAPE, CLAUSE BY CLAUSE (spec §4.2's founding row, §2.3, §3.1). A sealed
// founding transaction is the only place a record's salt, its founder's box key, and epoch zero
// can come from; a first file missing any one of them founds nothing, and the record reads as
// case 2 — a tampered or missing birth — rather than as a sealed record nobody holds a key to.
// Each case below is validly SIGNED, so `malformed-signed` can only come from the broken clause.

const kindOfBirth = (birth: { name: string; json: string }): string => classifyRecord([birth]).kind;

test("a sealed founding grant without a box key founds nothing", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey] },
    mint: { parents: [], salt },
    wraps: [wrapTo("julian")],
  }))).toBe("malformed-signed");
});

test("a sealed founding mint with parents founds nothing — epoch zero has none", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: ["x"], salt },
    wraps: [wrapTo("julian")],
  }))).toBe("malformed-signed");
});

test("a sealed founding mint without the record salt founds nothing", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [] },
    wraps: [wrapTo("julian")],
  }))).toBe("malformed-signed");
});

test("a sealed founding transaction carrying two wraps founds nothing — epoch zero goes to the founder alone", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrapTo("julian"), wrapTo("nik")],
  }))).toBe("malformed-signed");
});

test("a sealed founding wrap for another epoch founds nothing — the epoch is named by this very file", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrapTo("julian", "julian.9.json")],
  }))).toBe("malformed-signed");
});

test("a sealed founding wrap addressed to another seat founds nothing", () => {
  expect(kindOfBirth(sealedBirthWith({
    grant: { seat: "julian", keys: [founder.publicKey], box: founderBox.publicKey },
    mint: { parents: [], salt },
    wraps: [wrapTo("nik")],
  }))).toBe("malformed-signed");
});

// --- Sealing, like signing, is a birth property: a tv:2 file smuggled into an UNSIGNED record is
// named in `skipped`, never applied and never silent (the mirror of tv:1's own receipt).
test("a tv:2 file in an unsigned record is skipped with its own named receipt", () => {
  const tv0Birth = {
    name: "julian.0.json",
    json: txnToJson(envelopeOf({ ops: [], meta: { agent: "julian", origin: "test" } }, "0", "test", { seq: 1, time: 0 })),
  };
  const cls = classifyRecord([tv0Birth, sealedFile("julian", "1", 2, BIRTH)]);
  expect(cls.kind).toBe("unsigned");
  if (cls.kind !== "unsigned") return;
  expect(cls.skipped.find((x) => x.name === "julian.1.json")?.reason)
    .toBe("`tv:2` transaction in an unsigned record — skipped: sealing, like signing, is a birth property");
});
