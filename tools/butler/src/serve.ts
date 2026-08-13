import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import { idleWatch, type IdleExit } from "./idle.ts";
import { createRecord, type RecordOptions, type ServedRecord } from "./server.ts";
import { refusalFor, resolve as resolveName, shelfFor, type Shelf } from "../../zettel-cli/src/shelf.ts";

// ONE SERVER, MANY DOCUMENTS.
//
// `createButler` serves exactly one record and owns a process. This serves every record under a
// set of roots, and owns the process instead. The per-record machinery is unchanged and untouched:
// `createRecord` is the same closure, built once per document and kept.
//
// What changes is who owns what. The event log, the seat book, the parks, the retention floor and
// the sequence numbers are PER RECORD -- one server holding many documents must not let a busy
// document evict a quiet one's tail, or a seat held in one refuse the same seat in another. The
// epoch is PER PROCESS: it names the memory all of those live in, and they die together.

// TRANSITIONAL DUPLICATION, NAMED SO IT GETS REMOVED RATHER THAN SETTLING IN. `createButler` also
// splits a `/<name>/` prefix, against the single name it was built for; this splits against the
// shelf, longest-first, because it may hold many. They are not the same algorithm and neither is a
// special case of the other while `createButler` exists at all -- but `createButler` is scheduled
// to die with the two-process shape, and this file is what replaces it. If that stops being true,
// the two splits must become one; two routers deciding which document a request means is exactly
// the shape of defect this whole change exists to close.

export interface ServeOptions extends Omit<RecordOptions, "epoch" | "idle"> {
  readonly idleExit?: IdleExit;
}

/** Everything the shelf knows about one document, for `GET /`. */
interface ShelfEntry { readonly name: string; readonly path: string }

export const serveRoots = (roots: readonly string[], opts: ServeOptions = {}): Server => {
  const idle = idleWatch(opts.idleExit);
  // See RecordOptions: minted once, here, and handed to every record this process builds.
  const epoch = randomUUID();
  const { idleExit: _idleExit, ...recordOpts } = opts;

  const records = new Map<string, ServedRecord>();

  // The shelf is CACHED and re-read on a miss, rather than re-scanned per request or read once at
  // boot. Re-scanning every request costs a directory walk on the hot path; reading once means a
  // document created after boot is invisible until a restart, which is the "nothing to restart"
  // promise broken. A miss is exactly the moment the cache might be wrong, so that is when it is
  // refreshed -- hits pay nothing.
  let shelf: Shelf = shelfFor(roots);
  const lookUp = (name: string): ReturnType<typeof resolveName> => {
    const first = resolveName(shelf, name);
    if (first.kind !== "unknown") return first;
    shelf = shelfFor(roots);
    return resolveName(shelf, name);
  };

  /**
   * Split `/a/b/c` into the LONGEST leading run that names a document, and the rest.
   *
   * Longest-first, because a name grows a segment when two documents collide (`docs/margin`), and
   * a shortest-first scan would match a hypothetical `docs` and hand `margin/doc` to it as a route.
   * The remainder always starts with "/" so a record sees exactly what `createButler` gives it.
   */
  const split = (pathname: string): { found: ReturnType<typeof resolveName>; rest: string } | null => {
    const segments = pathname.split("/").filter((s) => s !== "");
    for (let take = segments.length; take > 0; take--) {
      const name = segments.slice(0, take).join("/");
      const found = lookUp(name);
      if (found.kind === "one" || found.kind === "ambiguous") {
        const rest = segments.slice(take).join("/");
        return { found, rest: rest === "" ? "/" : `/${rest}` };
      }
    }
    return null;
  };

  const recordFor = (name: string, dir: string): ServedRecord => {
    const already = records.get(name);
    if (already !== undefined) return already;
    const made = createRecord(dir, { ...recordOpts, epoch, idle });
    records.set(name, made);
    return made;
  };

  const shelfJson = (): string => {
    shelf = shelfFor(roots);
    const entries: ShelfEntry[] = shelf.docs.map((doc) => ({ name: doc.name, path: doc.path }));
    return JSON.stringify(entries);
  };

  const sendJson = (res: ServerResponse, status: number, body: string): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(body);
  };

  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    // Decoded, so `%2e%2e` cannot smuggle a traversal past a check written against literal dots.
    // A malformed escape is a refusal, never a pass-through: `decodeURIComponent` throws on one.
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return sendJson(res, 400, JSON.stringify({ error: "malformed percent-encoding in the path" }));
    }
    // A name is a key into the shelf, never a path to walk. `..` cannot appear in a name the shelf
    // produced, so a request carrying one cannot match -- but refusing it by NAME rather than
    // letting it fall through to "no document named" says which rule it broke.
    if (pathname.split("/").some((s) => s === "..")) {
      return sendJson(res, 400, JSON.stringify({ error: "a document name cannot contain '..'" }));
    }

    if (pathname === "/" || pathname === "") return sendJson(res, 200, shelfJson());

    const hit = split(pathname);
    if (hit === null) {
      return sendJson(res, 404, JSON.stringify({
        error: `no document named ${JSON.stringify(pathname.split("/").filter(Boolean)[0] ?? "")} in this server's roots`,
      }));
    }
    if (hit.found.kind === "ambiguous") {
      // Named, never guessed: two documents answering to one name is the caller's to resolve.
      return sendJson(res, 409, JSON.stringify({ error: refusalFor(hit.found) }));
    }
    const doc = hit.found.doc;
    if (!recordFor(doc.name, doc.path).handle(req, res, hit.rest, url)) {
      sendJson(res, 404, JSON.stringify({ error: `no route for ${req.method} ${hit.rest}` }));
    }
  });

  server.on("listening", () => idle.ready());
  server.on("close", () => {
    for (const record of records.values()) record.close();
    records.clear();
    idle.stop();
  });
  return server;
};
