import { expect, test } from "vitest";
import { serialize, doc as emptyDocOf } from "@zettel/model";
import { classifyRecord, loadDoc, mintKeypair, signTxnFile, txnToJson, envelopeOf } from "./index.ts";

const founder = mintKeypair();
const base = serialize(emptyDocOf());
const birthOf = (seat: string) =>
  signTxnFile(
    { name: `${seat}.0.json`, json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "init" } }, "0", "test", { seq: 1, time: 0 })) },
    { key: founder.publicKey, grant: { seat, keys: [founder.publicKey] } },
    founder.privateKeyPem,
  );
const writeBy = (seat: string, seq: number, range: string) =>
  signTxnFile(
    { name: `${seat}.${range}.json`, json: txnToJson(envelopeOf({ ops: [], meta: { agent: seat, origin: "test" } }, range, "test", { seq, time: 0 })) },
    { key: founder.publicKey },
    founder.privateKeyPem,
  );

// A file this build cannot read, shaped the way a later dialect's file will be: the version
// says 3. (It said 2 until tv:2 shipped; the claim under test is about a version this build does
// NOT speak, so the fixture moves up with the build, and the test keeps its subject.)
const unknownVersion = (seat: string, range: string) => {
  const v1 = writeBy(seat, 5, range);
  return { name: v1.name, json: v1.json.replace('"tv":1', '"tv":3') };
};

test("a tv:3 file under a tv:2-speaking build is quarantined BY NAME and the rest still reads", () => {
  const files = [birthOf("julian"), writeBy("julian", 2, "1"), unknownVersion("julian", "2")];
  const cls = classifyRecord(files);
  expect(cls.kind).toBe("signed");
  if (cls.kind !== "signed") return;
  expect([...cls.valid].sort()).toEqual(["julian.0.json", "julian.1.json"]);
  const q = cls.quarantined.find((x) => x.name === "julian.2.json");
  expect(q).toBeDefined();
  expect(q!.reason).toMatch(/unsupported txn format tv 3/);

  const seen: string[] = [];
  const doc = loadDoc(base, files, (bad) => seen.push(...bad.map((b) => b.name)));
  expect(seen).toEqual(["julian.2.json"]);
  expect(doc).toBeDefined(); // the fold returned a document; it did not throw
});
