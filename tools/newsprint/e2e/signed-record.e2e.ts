import { test, expect } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { heldRootOf, startSession, txnNames, typeInto, waitUntilReady } from "./harness.ts";

// THE GATE THIS DIRECTORY OWES THE SIGNED PATH. Records born through the custody door (the MCP's
// `zettel_create_record`, `POST /.well-known/zettel/records`) are SIGNED: every transaction is a
// tv:1 envelope carrying `key` and `sig` (spec §5). On 2026-08-30 the first such record opened in
// the editor raised the NOT CONNECTED banner — `txn-io: unsupported txn format tv 1 (expected 0,
// provisional)` — because the page parsed every served txn with the tv:0-only `txnFromJson`,
// while the Client underneath it already spoke both dialects (`parseAnyTxn`, ADR 023: a Client is
// a MATERIALIZER, not a verifier). Every gate in this directory births its record with `zettel
// init`, which is unsigned tv:0, so the whole suite was structurally blind to the signed dialect.
// This file walks the exact path that failed: birth through the door, open, type, land.
test("a record born signed through the custody door opens, takes a keystroke, and lands it", async ({ page }) => {
  const s = await startSession({ prefix: "newsprint-signed-", seat: "agent" });
  try {
    // Born through the SAME door the MCP uses, on the live server — not a hand-built fixture.
    const birth = await fetch(`${s.origin}/.well-known/zettel/records`, {
      method: "POST",
      body: JSON.stringify({ name: "sr", seat: s.seat }),
    });
    const receipt = (await birth.json()) as { keyPath?: string };
    expect(birth.status, JSON.stringify(receipt)).toBe(201);
    // The premise this gate stands on, pinned so it cannot rot vacuously: the birth is SIGNED.
    // `keyPath` is present only for a signed birth (custody.ts BirthReceipt), and the txn on
    // disk says tv:1. If custody ever stops signing births, this gate refuses to go green on an
    // unsigned record that proves nothing.
    expect(receipt.keyPath, "the birth receipt names no key — this record is not signed").toBeDefined();
    const heldRec = join(heldRootOf(s.home), "sr.zettel");
    const birthTxn = txnNames(heldRec)[0]!;
    expect(readFileSync(join(heldRec, "txns", birthTxn), "utf8")).toContain('"tv":1');

    await page.goto(`${s.origin}/sr/?as=${s.seat}`);
    // The failing form of this walk is the boot notice pinned at "the editor did not start" under
    // a NOT CONNECTED banner; when that happens, fail saying what the banner says.
    await waitUntilReady(page).catch(async (err) => {
      const alarm = (await page.locator("#alarm").textContent())?.trim() ?? "(no #alarm text)";
      throw new Error(`the signed record never became editable — #alarm says: ${alarm}`, { cause: err });
    });

    const before = txnNames(heldRec);
    await typeInto(page, "signed records open here");

    // The keystroke LANDS: the page posts tv:0, the door signs it (txn-door.ts), the record
    // grows. This half proves the write path of the same dialect seam, not just the read.
    await expect.poll(() => txnNames(heldRec).length, { timeout: 10_000 }).toBeGreaterThan(before.length);

    // And a fresh load rebuilds the doc from the signed record and shows the text.
    await page.goto(`${s.origin}/sr/?as=${s.seat}`);
    await expect(page.locator("#editor")).toContainText("signed records open here");
    await expect(page.locator("#alarm")).toBeHidden();
  } finally {
    await s.stop();
  }
});
