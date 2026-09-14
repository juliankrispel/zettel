import assert from "node:assert/strict";
import { Client, type TxnFile } from "@zettel/collaboration";
import { custodyHandlers, type BirthReceipt } from "../src/custody.ts";
import { readDir } from "../src/doc-io.ts";
import { viewsOf } from "../src/epoch-keys.ts";

// THE PERSON'S DOORS, for tests that used to reach for the MCP door with a bare human seat.
//
// Since 2026-09-14 the MCP door refuses a bare human seat outright (`humanSeatRefusal`,
// mcp-tools.ts): people write through the browser, an agent writes as itself. Every served scene
// that birthed, granted or wrote "as julian" through `tools/call` was therefore exercising a path
// the product no longer has. These three helpers are the doors the person really uses -- the
// app's own birth (the records route calls this same `custody.birth`), the butler's grant route,
// and the raw `POST /txn` door the browser posts through -- so the scenes keep their human
// founders and human invitees while every MCP call in them is an agent's.

export const GRANT_ROUTE = "/.well-known/zettel/records/grant";
export const REVOKE_ROUTE = "/.well-known/zettel/records/revoke";

/** The app births for the person. In production this is `POST /.well-known/zettel/records`,
 *  which calls exactly this `custody.birth`; in-process here so a scene can pick the regime. */
export const birthAsPerson = (
  heldRoot: string, keysRoot: string, name: string, seat: string,
  opts?: { readonly unsigned?: boolean; readonly clear?: boolean; readonly solo?: boolean },
): BirthReceipt => custodyHandlers(heldRoot, { keysRoot }).birth(name, seat, opts);

/** The butler's grant route, the same `grantAtDoor` the MCP tool calls. Asserts success. */
export const grantAsPerson = async (
  origin: string, record: string, seat: string, grantee: string, key?: string,
): Promise<{ granted: string; by: string }> => {
  const res = await fetch(`${origin}${GRANT_ROUTE}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ record, seat, grantee, ...(key === undefined ? {} : { key }) }),
  });
  const body = await res.text();
  assert.equal(res.status, 200, `grant of ${grantee} by ${seat} refused: ${body}`);
  return JSON.parse(body) as { granted: string; by: string };
};

/** The butler's grant route, expecting a refusal; returns the door's sentence. */
export const grantAsPersonRefused = async (
  origin: string, record: string, seat: string, grantee: string,
): Promise<string> => {
  const res = await fetch(`${origin}${GRANT_ROUTE}`, {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify({ record, seat, grantee }),
  });
  const body = (await res.json()) as { error?: string };
  assert.equal(res.status, 403, `expected the grant route to refuse, got ${res.status}: ${JSON.stringify(body)}`);
  return body.error ?? "";
};

/** A client over the person's own reading of the record: the unsealed view when the record is
 *  sealed (this host's keysRoot builds it), the files themselves otherwise. */
export const clientAsPerson = (dir: string, keysRoot: string, seat: string): Client => {
  const view = viewsOf(dir, keysRoot, () => {}) ?? readDir(dir);
  return new Client(seat, view.baseJson, view.txns);
};

/** The raw door the browser posts through: `POST /<record>/txn`. The door signs (and seals) a
 *  tv:0 carrier for an authorized seat. Asserts the 201 and returns the file as minted. */
export const postAsPerson = async (
  origin: string, record: string, file: TxnFile,
): Promise<TxnFile> => {
  const res = await fetch(`${origin}/${encodeURIComponent(record)}/txn?name=${encodeURIComponent(file.name)}`, {
    method: "POST", body: file.json,
  });
  assert.equal(res.status, 201, `POST /txn as the person refused: ${await res.text()}`);
  return file;
};

/** Build one write against the person's reading and post it. Returns the minted file. */
export const writeAsPerson = async (
  origin: string, record: string, dir: string, keysRoot: string, seat: string,
  build: (client: Client) => TxnFile,
): Promise<TxnFile> => postAsPerson(origin, record, build(clientAsPerson(dir, keysRoot, seat)));
