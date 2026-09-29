// The two doors the zoom composer's "grant and mention" row needs (row 139), as fetches: who this
// host has met, and the butler's own grant route. Kept out of composer.ts so the composer takes
// both as functions and its tests can hand it stubs without standing up a server.

import { nextCounterFor } from "@zettel/collaboration";
import type { Allocator } from "@zettel/model";
import { snapshotOf } from "../../staff-model.ts";
import type { KnownSeat } from "./compose.ts";

/**
 * Seats this host has met: every one that introduced itself through the MCP door, with the line it
 * gave. Read from `/.well-known/zettel/staff` on demand when an `@` menu opens, never on a timer.
 *
 * INTRODUCED IS THE WHOLE LIST (board row 180, 2026-09-28). There is no second kind of colleague
 * any more: nothing in the app spawns an agent, so a seat is known exactly when it has said who it
 * is. A reading that still carries `runners` is read past rather than refused -- offering one would
 * name a seat this machine has no way to summon.
 */
export const fetchKnownSeats = async (fetcher: typeof fetch = fetch): Promise<readonly KnownSeat[]> => {
  const response = await fetcher("/.well-known/zettel/staff");
  if (!response.ok) throw new Error(`the staff reading answered ${response.status}`);
  const snapshot = snapshotOf(await response.json());
  return (snapshot.introduced ?? []).map((agent) => ({ ...agent, source: "introduced" as const }));
};

/**
 * THE PAGE GRANTS THROUGH THE BUTLER'S OWN ROUTE, never the MCP door, which refuses a person's
 * seat (0.141.0). The route is the SAME `grantAtDoor` `zettel_grant` calls -- "two doors, one law"
 * -- and a refusal comes back as `{error}` with a 403, thrown here as the door's own sentence.
 */
export const grantAtRoute = async (
  fetcher: typeof fetch,
  args: { readonly record: string; readonly seat: string; readonly grantee: string },
): Promise<void> => {
  const response = await fetcher("/.well-known/zettel/records/grant", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
  });
  if (response.ok) return;
  let reason = `signed write door answered ${response.status}`;
  try {
    const body: unknown = await response.json();
    if (body !== null && typeof body === "object" && typeof (body as { error?: unknown }).error === "string") {
      reason = (body as { error: string }).error;
    }
  } catch { /* an unreadable refusal keeps the status line */ }
  throw new Error(reason);
};

/**
 * A record's path on the butler: `/<name>/`, each segment encoded. The SAME rule as `shellPathFor`
 * (shelf.ts), written out here rather than imported because the zoom fence pins shelf.ts to
 * `bootShell` alone ("the shelf and links coupling is exactly bootShell's, and no wider") -- the
 * same reason zoom/main.ts spells its `pathForRecord` inline. The test pins this against the real
 * helper, so the two cannot drift apart unnoticed.
 */
export const recordPathFor = (name: string): string =>
  `/${name.split("/").filter(Boolean).map(encodeURIComponent).join("/")}/`;

/**
 * THE GRANT, THEN THE COUNTERS IT SPENT. The route is signed by the HOST as `seat`, so the grant
 * lands under one of `seat`'s counters in this record -- a counter `alloc` never saw. A reply minted
 * straight after would reuse it, and the butler refuses a counter the seat has already written as a
 * stale tab (412): the grant landed, the reply did not, and the send said nothing. Found by the
 * real-browser walk, not by any unit test. So the grant resolves only once `alloc` has been moved
 * past every counter the record holds for `seat`, read from the record's own `/txns` -- the same
 * catch-up the margin composer's grant-at-send already performs (`observeRecordCounters`).
 *
 * `record` IS A GETTER, NOT A STRING. The zoom page builds its composer before a record is open and
 * swaps records without a reload, so a name captured at build time is `""` or the PREVIOUS record:
 * the walk caught exactly that (a grant posted with `record: ""`, refused 400). A getter makes the
 * stale capture unwritable rather than something a caller has to remember.
 */
export const grantThenCatchUp = (
  fetcher: typeof fetch,
  target: { readonly record: () => string; readonly seat: string; readonly alloc: Allocator },
) => async (grantee: string): Promise<void> => {
  const record = target.record();
  await grantAtRoute(fetcher, { record, seat: target.seat, grantee });
  const path = `${recordPathFor(record)}txns`;
  const response = await fetcher(path);
  if (!response.ok) throw new Error(`${path} answered ${response.status}`);
  const body: unknown = await response.json();
  const txns = body !== null && typeof body === "object" ? (body as { txns?: unknown }).txns : undefined;
  if (!Array.isArray(txns) || !txns.every((txn) => txn !== null && typeof txn === "object"
    && typeof (txn as { name?: unknown }).name === "string")) {
    throw new Error(`${path} did not return transactions`);
  }
  const next = nextCounterFor(txns.map((txn) => (txn as { name: string }).name), target.seat);
  if (next > 0) target.alloc.observe({ agent: target.seat, counter: next - 1 });
};
