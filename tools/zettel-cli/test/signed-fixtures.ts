import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { addMark, spliceAt, tx, type Doc } from "@zettel/model";
import { Client, type TxnFile } from "@zettel/collaboration";
import { readDir } from "../src/doc-io.ts";
import { viewsOf } from "../src/epoch-keys.ts";
import { acceptTxn } from "../src/txn-door.ts";
import { grantAtDoor } from "../src/identity-door.ts";
import { birthAsPerson } from "./person-doors.ts";

/**
 * THE ONE PLACE A TEST RECORD IS BORN, AND THE ONE PLACE ONE GETS A HISTORY.
 *
 * Written because the snapshot work passed nine unit tests against an unsigned, single-transaction
 * fixture while being wrong on all six real records. Two lessons are baked in here:
 *
 *   - **Unsigned is the EXCEPTION.** `zettel init` makes one (`tv: 0`, no key, no signature; row
 *     172) and nothing else does. Reach for `signedSealedRecord` by default: sealed is the shape
 *     every real record actually has.
 *   - **A fixture that cannot exercise the property is worse than none**, because it passes. The
 *     builders here write a real history: two seats interleaved, each deleting some of the other's
 *     text, a mark, an island, and at least one CAUSAL INVERSION — a transaction with a lower
 *     causal key landing on disk after higher ones. That last is the property this whole week
 *     turned on, so the fixture carries it forever.
 *
 * No server is needed. `acceptTxn` seals and signs a `tv:0` carrier as a plain function, and
 * `grantAtDoor` admits the second seat the same way the HTTP route does.
 */
export interface Fixture {
  readonly dir: string;
  /** A sealed record cannot be read without this: its `base.json` is ciphertext. */
  readonly keysRoot: string;
  readonly seat: string;
  readonly second: string;
  readonly regime: "sealed" | "clear" | "unsigned";
  /** How many transactions landed on disk out of causal order, by construction. */
  readonly inversions: number;
}

const FOUNDER = "julian";
const SECOND = "cc/fixture-peer";

const scratch = (label: string): { heldRoot: string; keysRoot: string } => {
  const home = mkdtempSync(join(tmpdir(), `zettel-fixture-${label}-`));
  return { heldRoot: join(home, "held"), keysRoot: join(home, "keys") };
};

/** A client over this seat's own reading — the unsealed view when the record is sealed. */
const clientFor = (dir: string, keysRoot: string, seat: string): Client => {
  const view = viewsOf(dir, keysRoot, () => {}) ?? readDir(dir);
  return new Client(seat, view.baseJson, view.txns);
};

/** Put a minted `tv:0` carrier through the signing door and onto disk, exactly as `POST /txn` does. */
const land = (dir: string, keysRoot: string, file: TxnFile): void => {
  const verdict = acceptTxn(keysRoot)(dir, file.name, file.json);
  if (!verdict.ok) throw new Error(`fixture: the door refused ${file.name}: ${verdict.refusal}`);
  const path = join(dir, "txns", file.name);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, verdict.bytes, "utf8");
};

const causalKeyOf = (json: string): { seq: number; agent: string } => {
  const e = JSON.parse(json) as { seq: number; agent: string };
  return { seq: e.seq, agent: e.agent };
};

/**
 * A real history, written in an order that is deliberately NOT causal order.
 *
 * The last write is held back and landed after transactions that sort above it, so every reader
 * of this fixture meets the case that cost this project a week: a file on disk whose causal key is
 * lower than one already present.
 */
const withHistory = (dir: string, keysRoot: string, regime: Fixture["regime"]): number => {
  if (regime !== "unsigned") {
    const granted = grantAtDoor({ resolveDir: () => ({ dir }) }, keysRoot)({ record: dir, seat: FOUNDER, grantee: SECOND });
    if (typeof granted === "object" && granted !== null && "error" in granted) {
      throw new Error(`fixture: could not admit ${SECOND}: ${String((granted as { error: unknown }).error)}`);
    }
  }

  const a1 = clientFor(dir, keysRoot, FOUNDER).append("First paragraph, by the founder.", "fixture");
  land(dir, keysRoot, a1);
  const a2 = clientFor(dir, keysRoot, FOUNDER).append("Second paragraph, also the founder's.", "fixture");
  land(dir, keysRoot, a2);

  const b1 = clientFor(dir, keysRoot, SECOND).append("A paragraph from the second seat.", "fixture");
  land(dir, keysRoot, b1);

  // Each seat deletes some of the OTHER's text, so tombstones are interleaved by author.
  // `livenessId` is REQUIRED on a delete: it is the LWW identity stamped onto the tombstoned span,
  // and `spliceAt` throws without one rather than letting a delete land unattributed.
  const cutSome = (seat: string, from: number, to: number): TxnFile =>
    clientFor(dir, keysRoot, seat).edit(
      (doc: Doc, alloc) => tx({ agent: seat, origin: "fixture" },
        spliceAt(doc, from, to - from, undefined, undefined, undefined, alloc.alloc(1)[0]!)),
      "fixture");
  land(dir, keysRoot, cutSome(FOUNDER, 40, 52));
  land(dir, keysRoot, cutSome(SECOND, 5, 12));

  // A mark, and an island.
  land(dir, keysRoot, clientFor(dir, keysRoot, SECOND).edit(
    (doc: Doc, alloc) => tx({ agent: SECOND, origin: "fixture" }, addMark(doc, 0, 5, "bold", alloc.alloc(1)[0]!, true)),
    "fixture"));
  land(dir, keysRoot, clientFor(dir, keysRoot, FOUNDER).appendImage("assets/" + "ab".repeat(32) + ".png", "a figure", "fixture"));

  // THE INVERSION. Mint against the record as it stands, then land two higher-keyed writes first,
  // so this file's causal key is below theirs when it finally appears on disk.
  const held = clientFor(dir, keysRoot, SECOND).append("Held back, landed last, sorts first.", "fixture");
  land(dir, keysRoot, clientFor(dir, keysRoot, FOUNDER).append("Landed before the held one.", "fixture"));
  land(dir, keysRoot, clientFor(dir, keysRoot, FOUNDER).append("And another before it.", "fixture"));
  land(dir, keysRoot, held);

  // Count what a reader would actually meet: files whose causal key is below one already on disk.
  const heldKey = causalKeyOf(readFileSync(join(dir, "txns", held.name), "utf8"));
  const higher = readDir(dir).txns.filter((t) => {
    const k = causalKeyOf(t.json);
    return k.seq > heldKey.seq;
  }).length;
  return higher > 0 ? 1 : 0;
};

const born = (label: string, name: string, regime: Fixture["regime"]): Fixture => {
  const { heldRoot, keysRoot } = scratch(label);
  const receipt = birthAsPerson(heldRoot, keysRoot, name, FOUNDER, {
    ...(regime === "unsigned" ? { unsigned: true } : {}),
    ...(regime === "clear" ? { clear: true } : {}),
    solo: true,
  });
  if (receipt.regime !== regime) {
    throw new Error(`fixture: asked for a ${regime} record and the door made a ${receipt.regime} one`);
  }
  // `BirthReceipt` carries the record's NAME, not its path. Derived and CHECKED: a fixture that
  // silently points at nothing is the quiet wrongness this module exists to stop.
  const dir = join(heldRoot, `${receipt.name}.zettel`);
  if (!existsSync(join(dir, "base.json"))) throw new Error(`fixture: born as "${receipt.name}" but no base.json under ${dir}`);
  const inversions = withHistory(dir, keysRoot, regime);
  return { dir, keysRoot, seat: FOUNDER, second: SECOND, regime, inversions };
};

/** Signed, SEALED — the shape every real record has. Reach for this one by default. */
export const signedSealedRecord = (): Fixture => born("sealed", "sealed fixture", "sealed");
/** Signed, CLEAR — a real regime: clear records have carried a founding salt since 143b. */
export const signedClearRecord = (): Fixture => born("clear", "clear fixture", "clear");
/** UNSIGNED — what `zettel init` makes, and the EXCEPTION. A fixture like this hid the defect
 *  that changed the snapshot design; it is kept so that case is tested, never as the default. */
export const unsignedRecord = (): Fixture => born("unsigned", "unsigned fixture", "unsigned");

/** One more transaction on an existing fixture, through the same signing door birth used.
 *  Returns the file that landed so a test can name it. */
export const appendToFixture = (fx: Fixture, text: string, seat: string = FOUNDER): TxnFile => {
  const file = clientFor(fx.dir, fx.keysRoot, seat).append(text, "fixture");
  land(fx.dir, fx.keysRoot, file);
  return file;
};
