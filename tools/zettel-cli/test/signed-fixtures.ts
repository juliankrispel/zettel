import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { birthAsPerson } from "./person-doors.ts";

/**
 * THE ONE PLACE A TEST RECORD IS BORN.
 *
 * Written because the snapshot work passed nine unit tests against an unsigned fixture while being
 * wrong on all six real records. Unsigned is the EXCEPTION here — `zettel init` makes one (`tv: 0`,
 * no key, no signature; row 172), and nothing else does. A test that uses it by default is testing
 * the case that does not occur.
 *
 * Nothing here is new machinery. `birthAsPerson` already wraps `custodyHandlers(...).birth`, the
 * same call the app's own `POST /.well-known/zettel/records` makes, and `BirthRegime` is already
 * exactly `"sealed" | "clear" | "unsigned"`. This module only gives the three regimes names a test
 * can ask for by intent, so no later task rebuilds its own and quietly picks the wrong one.
 */
export interface Fixture {
  /** The record directory. */
  readonly dir: string;
  /** The keystore the founder's key lives in. A sealed record cannot be read without it — its
   *  `base.json` is ciphertext, so a bare `readDir` + `loadDoc` throws rather than misreads. */
  readonly keysRoot: string;
  /** The founding seat. */
  readonly seat: string;
  readonly regime: "sealed" | "clear" | "unsigned";
}

const scratch = (label: string): { heldRoot: string; keysRoot: string } => {
  const home = mkdtempSync(join(tmpdir(), `zettel-fixture-${label}-`));
  return { heldRoot: join(home, "held"), keysRoot: join(home, "keys") };
};

const born = (
  label: string, name: string, seat: string, regime: Fixture["regime"],
): Fixture => {
  const { heldRoot, keysRoot } = scratch(label);
  const receipt = birthAsPerson(heldRoot, keysRoot, name, seat, {
    ...(regime === "unsigned" ? { unsigned: true } : {}),
    ...(regime === "clear" ? { clear: true } : {}),
    solo: true,
  });
  if (receipt.regime !== regime) {
    throw new Error(`fixture: asked for a ${regime} record and the door made a ${receipt.regime} one`);
  }
  // `BirthReceipt` carries the record's NAME, not its path -- the door owns where a held record
  // lives. Derived here and checked, rather than assumed: a fixture that silently points at
  // nothing is exactly the kind of quiet wrongness this module exists to stop.
  const dir = join(heldRoot, `${receipt.name}.zettel`);
  if (!existsSync(join(dir, "base.json"))) {
    throw new Error(`fixture: born as "${receipt.name}" but no base.json under ${dir}`);
  }
  return { dir, keysRoot, seat, regime };
};

/** Signed, SEALED — the shape `Colophon Roadmap` and every other real record actually has. Reach
 *  for this one by default; it is the case that occurs. */
export const signedSealedRecord = (seat = "julian"): Fixture =>
  born("sealed", "sealed fixture", seat, "sealed");

/** Signed, CLEAR — a real regime, not a degenerate one: clear records have carried a founding salt
 *  since 143b, so this exercises signing without sealing rather than "signing turned off". */
export const signedClearRecord = (seat = "julian"): Fixture =>
  born("clear", "clear fixture", seat, "clear");

/** UNSIGNED — what `zettel init` makes, and the EXCEPTION. Named so plainly because a fixture like
 *  this one hid the defect that made the whole snapshot design change shape: it has no signature
 *  chain, so nothing that depends on validating one can be proven with it. */
export const unsignedRecord = (seat = "julian"): Fixture =>
  born("unsigned", "unsigned fixture", seat, "unsigned");
