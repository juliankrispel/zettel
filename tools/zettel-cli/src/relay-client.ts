import { MAX_ASSET_WIRE_BYTES, type AssetPacket } from "./relay-assets.ts";
// A THIN FETCH WRAPPER over the relay's HTTP routes (spec §3, `tools/butler/src/serve.ts`'s
// `RELAY_RECORDS` namespace) — no dependencies beyond node's own `fetch`. Every method returns
// the identical `{status, body}` shape `RelayHandlers` itself returns (butler's `serve.ts`), so
// `sync-engine.ts` reads one contract whether it is driving a real relay over HTTP or (in a unit
// test) `relayHandlers(...)` behind an in-process `http` server — the wire is the only thing this
// file adds.

export interface RelayResult {
  readonly status: number;
  readonly body: unknown;
}

export interface RelayClient {
  readonly fetchAsset: (recordId: string, id: string) => Promise<RelayResult>;
  readonly postAsset: (recordId: string, packet: AssetPacket) => Promise<RelayResult>;
  readonly create: (body: {
    readonly base: string;
    readonly founding: { readonly name: string; readonly json: string };
  }) => Promise<RelayResult>;
  readonly manifest: (recordId: string) => Promise<RelayResult>;
  readonly base: (recordId: string) => Promise<RelayResult>;
  readonly fetchTxn: (recordId: string, name: string) => Promise<RelayResult>;
  readonly postTxn: (recordId: string, file: { readonly name: string; readonly json: string }) => Promise<RelayResult>;
  readonly postJoin: (recordId: string, body: unknown) => Promise<RelayResult>;
  readonly listJoins: (recordId: string) => Promise<RelayResult>;
  readonly eventsSince: (recordId: string, cursor: number) => Promise<RelayResult>;
}

const RELAY_RECORDS = "/.well-known/zettel/relay/records";

// The relay answers EVERY route (2xx and 4xx alike) with a JSON body (relay-handlers.ts), so one
// parse covers every status this client's callers need to branch on. A response that is not JSON
// at all (a proxy's own error page, a dropped connection) is left to throw — that is a transport
// failure, not a relay answer, and `syncOnce` has nothing sensible to do with it either.
const asResult = async (res: Response): Promise<RelayResult> => ({ status: res.status, body: await res.json() });

/** `relayClient(url)`: `url` is the relay's origin (e.g. `http://host:port`), with or without a
 *  trailing slash. */
export const relayClient = (url: string, signal?: AbortSignal): RelayClient => {
  const origin = url.endsWith("/") ? url.slice(0, -1) : url;

  // NAME THE OPERATION AND THE ORIGIN (fix round 1, LOW). A dead relay -- refused connection,
  // DNS failure, anything `fetch` itself throws for rather than answers with a status -- used to
  // surface as Node's own bare `fetch failed`, naming neither which relay nor which call was
  // being attempted. Every `get`/`post` caller below passes its own operation name, so EVERY
  // method on this client inherits the wrapped message for free, in one place.
  const wrapped = async (op: string, run: () => Promise<Response>): Promise<Response> => {
    try {
      return await run();
    } catch (err) {
      throw new Error(`relay unreachable at ${origin} (${op}): ${(err as Error).message}`);
    }
  };
  const get = async (op: string, path: string): Promise<RelayResult> =>
    asResult(await wrapped(op, () => fetch(`${origin}${path}`, { signal })));
  const post = async (op: string, path: string, body: unknown): Promise<RelayResult> =>
    asResult(
      await wrapped(op, () => fetch(`${origin}${path}`, {
        method: "POST", signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      })),
    );

  const assetResult = async (res: Response): Promise<RelayResult> => {
    const chunks: Uint8Array[] = []; let size = 0;
    if (!res.body) throw new Error("attachment: relay returned no body");
    for await (const chunk of res.body) {
      size += chunk.length;
      if (size > MAX_ASSET_WIRE_BYTES) throw new Error("attachment: relay response exceeds size limit");
      chunks.push(chunk);
    }
    return { status: res.status, body: JSON.parse(Buffer.concat(chunks).toString("utf8")) };
  };
  return {
    fetchAsset: async (id, asset) => assetResult(await wrapped("fetchAsset", () => fetch(`${origin}${RELAY_RECORDS}/${id}/assets/${asset}`, { signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]) }))),
    postAsset: async (id, packet) => assetResult(await wrapped("postAsset", () => fetch(`${origin}${RELAY_RECORDS}/${id}/assets`, {
      method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(packet), signal: AbortSignal.any([AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]),
    }))),
    create: (body) => post("create", RELAY_RECORDS, body),
    manifest: (recordId) => get("manifest", `${RELAY_RECORDS}/${recordId}/manifest`),
    base: (recordId) => get("base", `${RELAY_RECORDS}/${recordId}/base`),
    // `name` may itself carry a `/` (a slash seat's own convention, same as every txn name in
    // this codebase) — inserted verbatim, exactly as the relay's own route splits it back out
    // (`tail.slice("/txns/".length)`, `tools/butler/src/serve.ts`), never URI-encoded.
    fetchTxn: (recordId, name) => get("fetchTxn", `${RELAY_RECORDS}/${recordId}/txns/${name}`),
    postTxn: (recordId, file) => post("postTxn", `${RELAY_RECORDS}/${recordId}/txns`, file),
    postJoin: (recordId, body) => post("postJoin", `${RELAY_RECORDS}/${recordId}/joins`, body),
    listJoins: (recordId) => get("listJoins", `${RELAY_RECORDS}/${recordId}/joins`),
    eventsSince: (recordId, cursor) => get("eventsSince", `${RELAY_RECORDS}/${recordId}/events?cursor=${cursor}`),
  };
};
