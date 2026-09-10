import { execFileSync } from "node:child_process";
import { readFileSync, renameSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { test, expect } from "@playwright/test";
import { classifyRecord } from "@zettel/collaboration";
import { startSession, txnNames, typeInto, waitUntilReady, zettel } from "./harness.ts";

const RECORDS_ROUTE = "/.well-known/zettel/records";

const heldRecord = (home: string, name: string): string =>
  join(home, "data", "zettel", "held", `${name}.zettel`);

const txnsIn = (dir: string) => txnNames(dir).map((name) => ({
  name,
  json: readFileSync(join(dir, "txns", name), "utf8"),
}));

/** The real identity fold verifies the founding signature and self-grant; no receipt claim counts. */
const expectSignedBirth = (dir: string, seat: string): void => {
  const classified = classifyRecord(txnsIn(dir));
  expect(classified.kind).toBe("signed");
  if (classified.kind !== "signed") return;
  expect(classified.founder).toBe(seat);
  expect(classified.quarantined).toHaveLength(0);
  expect(classified.valid.size).toBeGreaterThanOrEqual(1);
  expect(classified.authorized.get(seat)).toHaveLength(1);
};

/** `pgrep` exits 1 for an empty answer. Any other failure is a broken gate, not zero children. */
const childPids = (pid: number): string[] => {
  try {
    const out = execFileSync("pgrep", ["-P", String(pid)], { encoding: "utf8" }).trim();
    return out === "" ? [] : out.split(/\s+/);
  } catch (error) {
    if ((error as { status?: number }).status === 1) return [];
    throw error;
  }
};

/**
 * Birth a second record on the SAME server, strictly newer than "r".
 *
 * Every gate below needs this: with only "r" on the server, the door's own fallback
 * (`byActive[0]` in front-door.ts's redirect script) IS "r" -- so a round trip that lands back on
 * "/r/..." would say nothing about the `newsprint:last-record` write, or about the door's `last`
 * lookup, since the fallback path lands there too. A second record whose activity is unambiguously
 * newer makes the two paths diverge: landing on "r" can only mean the remembered-record path fired,
 * and landing on the sibling can only mean the fallback did.
 *
 * BACKDATED FORWARD, NOT LEFT TO WALL-CLOCK LUCK. `newestActivity` (butler/src/serve.ts) reads
 * mtimes off `txns/`, and two `zettel init`s a few milliseconds apart can land in the same
 * filesystem-mtime bucket -- which ties, and the tie-break is alphabetical NAME order ("r" sorts
 * before "second"), silently picking the wrong record and making this fixture flaky rather than
 * simply wrong. An hour out is unambiguous under any filesystem's mtime resolution.
 */
const addNewerSibling = (home: string, seat: string, name: string): void => {
  const dir = join(home, `${name}.zettel`);
  const born = zettel(["init", dir, "--agent", seat], home);
  expect(born.status, born.stderr || born.stdout).toBe(0);
  const future = new Date(Date.now() + 60 * 60 * 1000);
  for (const rel of txnNames(dir)) utimesSync(join(dir, "txns", rel), future, future);
};

// THE DOCK LAUNCH, ROUND TRIP. Reading a record teaches the browser which book is open
// (newsprint:last-record); launching at / — what the installed Colophon app does, start_url "/"
// — must reopen that book, seated, without the CLI in the loop. One test carries both halves:
// the write on boot and the read on launch.
test("visiting / after reading a record reopens that record, seated", async ({ page }) => {
  const s = await startSession();
  try {
    // This is the DEFAULT-surface round trip. The shared harness URL deliberately keeps the
    // legacy suite on /legacy/ after the flip, so name the default page here.
    await page.goto(`${s.origin}/r/?as=${encodeURIComponent(s.seat)}`); // boot writes last-record (either shell)
    await waitUntilReady(page);

    // See addNewerSibling's doc comment: without this, the assertions below would pass even if
    // the last-record write (or the door's read of it) were deleted outright.
    addNewerSibling(s.home, s.seat, "second");

    // PORTED FROM shelf.e2e.ts (retired): the shelf PAGE's fallback list is gone (the menu opens a
    // pane instead — guarded by keyboard-navigation.e2e.ts / quick-find.e2e.ts / shelf-link.test.ts,
    // none of which retire with the page), but "/" still hands out every record as a real, seated
    // link — `a.doc` became `a.record`. Fetched directly rather than navigated: navigating to "/"
    // here fires the door's own redirect script before a click could ever land, and that redirect
    // IS the round trip this test's second half proves, so a click-through would just race it.
    const html = await (await page.request.get(`${s.origin}/`, { headers: { accept: "text/html" } })).text();
    expect(html, "the front door renders the record as a seated a.record anchor").toContain(
      `<a class="record" href="/r/zoom/?as=${encodeURIComponent(s.seat)}">r</a>`,
    );

    await page.goto(`${s.origin}/`);  // the dock launch
    // Lands on "r", the record just read -- NOT "second", which is both newer and the door's own
    // fallback pick. Only the remembered-record path explains that.
    // The door opens the READING PAGE, the quiet shell, not the margin shell the record was read in.
    await page.waitForURL(`${s.origin}/r/zoom/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);       // and the page it landed on actually boots
  } finally { await s.stop(); }
});

test("a cold launch at / lands on the most recently active record", async ({ page }) => {
  const s = await startSession();
  try {
    // No browser visit at all before the launch -- this test is entirely about the fallback path,
    // never touching localStorage. "second" is born strictly newer than "r" (addNewerSibling), so
    // landing here rather than on "r" positively proves the most-recently-active fallback, not just
    // "landed somewhere with a seat".
    addNewerSibling(s.home, s.seat, "second");

    await page.goto(`${s.origin}/`);  // no last-record in this fresh context
    await page.waitForURL(`${s.origin}/second/zoom/?as=${encodeURIComponent(s.seat)}`);
  } finally { await s.stop(); }
});

test("the masthead births through lifecycle custody and lands ready to type", async ({ page }) => {
  const s = await startSession({ seat: "agent" });
  const title = "Masthead birth";
  const dir = heldRecord(s.home, title);
  const birthPaths: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.postData()?.includes(`\"name\":\"${title}\"`)) {
      birthPaths.push(new URL(request.url()).pathname);
    }
  });
  await page.route("**/backlinks", (route) => route.abort());
  try {
    await page.goto(s.url);
    await waitUntilReady(page);

    await page.locator("#new-document summary").click();
    await page.locator("#new-document-title").fill(title);
    await page.locator("#new-document-form button[type=submit]").click();
    await page.waitForURL(`${s.origin}/Masthead%20birth/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);

    expect(birthPaths).toEqual([RECORDS_ROUTE]);
    const beforeTyping = new Set(txnNames(dir));
    await typeInto(page, "m");
    await expect.poll(() => txnNames(dir).length).toBeGreaterThan(1);
    expectSignedBirth(dir, s.seat);
    expect(txnsIn(dir).filter(({ name }) => !beforeTyping.has(name))
      .map(({ json }) => (JSON.parse(json) as { agent?: string }).agent)).toContain(s.seat);
  } finally { await s.stop(); }
});

test("an empty front door keeps init, births signed with no child, and dismisses the key notice", async ({ page }) => {
  const s = await startSession({ seat: "agent" });
  const title = "Front door birth";
  const dir = heldRecord(s.home, title);
  const birthPaths: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.postData()?.includes(`\"name\":\"${title}\"`)) {
      birthPaths.push(new URL(request.url()).pathname);
    }
  });
  await page.route("**/backlinks", (route) => route.abort());
  try {
    const global = zettel(["seat", "--global", s.seat], s.home);
    expect(global.status, global.stderr || global.stdout).toBe(0);
    // Preserve the seed record but move it under the shelf's dot-pruned namespace: zero visible
    // records, without deleting an append-only fixture while the server is live.
    renameSync(s.rec, join(s.home, ".seed-record"));
    const childrenBeforeBirth = childPids(s.server.pid!);

    await page.goto(`${s.origin}/`);
    await expect(page.locator("#new-document-form")).toBeVisible();
    await expect(page.locator(".empty-terminal")).toContainText("zettel init <dir>");
    await page.locator("#new-document-title").fill(title);
    await page.locator("#new-document-form button[type=submit]").click();
    await page.waitForURL(`${s.origin}/Front%20door%20birth/zoom/?as=${encodeURIComponent(s.seat)}`);
    await waitUntilReady(page);

    expect(birthPaths).toEqual([RECORDS_ROUTE]);
    expect(childPids(s.server.pid!)).toEqual(childrenBeforeBirth);
    const notice = page.locator("#birth-receipt");
    await expect(notice).toBeVisible();
    await expect(page.locator("#birth-receipt-text")).toHaveText(
      /^your key lives at .+; if you lose it and you're the only member, this record becomes read-only\.$/,
    );

    await page.locator("#birth-receipt-dismiss").click();
    await expect(notice).toBeHidden();
    await page.reload();
    await waitUntilReady(page);
    await expect(notice).toBeHidden();

    const beforeTyping = new Set(txnNames(dir));
    await typeInto(page, "f");
    await expect.poll(() => txnNames(dir).length).toBeGreaterThan(1);
    expect(txnsIn(dir).filter(({ name }) => !beforeTyping.has(name))
      .map(({ json }) => (JSON.parse(json) as { agent?: string }).agent)).toContain(s.seat);
    expectSignedBirth(dir, s.seat);
    const lifecycle = await (await page.request.get(`${s.origin}${RECORDS_ROUTE}`)).json() as readonly Record<string, unknown>[];
    const born = lifecycle.find((record) => record["name"] === title);
    expect(born).toMatchObject({ name: title, custody: "held", signed: true });
    expect(born).not.toHaveProperty("dir");
  } finally { await s.stop(); }
});
