import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve as resolvePath, sep } from "node:path";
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
  /**
   * The editor's static chrome — `index.html`, its stylesheet and its bundle.
   *
   * Absent means this server relays records and serves no page, which is what every test that
   * predates the merge wants. Present means `GET /<name>/` is the editor.
   */
  readonly staticDir?: string;
}

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json",
  ".map": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg",
  ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml", ".woff2": "font/woff2",
  ".txt": "text/plain",
};

/**
 * Send a file, refusing anything that resolves outside `root`.
 *
 * The containment check is on the RESOLVED path, not the requested one: `..` survives being
 * decoded, joined and normalised, and only comparing the final absolute path can see where the
 * request actually landed.
 *
 * IT IS UNREACHABLE OVER HTTP TODAY, and that is worth saying rather than leaving for someone to
 * discover: the router refuses any path with a `..` segment before this runs, so no request can
 * arrive here carrying one. Deleting it changes no test — measured, by deleting it. It stays as
 * defence in depth with a real reason rather than a hopeful one: `sendFile` takes a root and a
 * caller-supplied relative path, and the next caller may not have the router's refusal in front of
 * it. The gate that has teeth is on the router's check, where the refusal actually happens.
 */
const sendFile = async (res: ServerResponse, root: string, relative: string): Promise<void> => {
  const file = resolvePath(join(root, relative));
  if (file !== root && !file.startsWith(root + sep)) {
    res.writeHead(403, { "content-type": "application/json" });
    return void res.end(JSON.stringify({ error: "that path is outside the directory it was asked of" }));
  }
  try {
    const bytes = await readFile(file);
    res.writeHead(200, { "content-type": CONTENT_TYPES[extname(file).toLowerCase()] ?? "application/octet-stream" });
    res.end(bytes);
  } catch {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: `no such file: ${relative}` }));
  }
};

/** Everything the shelf knows about one document, for `GET /`. */
interface ShelfEntry { readonly name: string; readonly path: string }

export const serveRoots = (roots: readonly string[], opts: ServeOptions = {}): Server => {
  const idle = idleWatch(opts.idleExit);
  // See RecordOptions: minted once, here, and handed to every record this process builds.
  const epoch = randomUUID();
  const { idleExit: _idleExit, ...recordOpts } = opts;

  const records = new Map<string, ServedRecord>();
  const staticRoot = opts.staticDir === undefined ? null : resolvePath(opts.staticDir);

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

    // THE PAGE, AND WHY THE TRAILING SLASH IS LOAD-BEARING. `index.html` references its stylesheet
    // and bundle RELATIVELY (`./newsprint.css`). A browser resolves those against the directory of
    // the current URL: at `/margin/` that is `/margin/newsprint.css`, and at `/margin` it is
    // `/newsprint.css` — no document, 404, a blank editor. So the slashless form redirects rather
    // than serving a page whose own links cannot load. The query rides along, or `?as=<seat>` is
    // lost on the way and the editor opens with no seat.
    if (staticRoot !== null) {
      if (hit.rest === "/" && !pathname.endsWith("/")) {
        res.writeHead(302, { location: `${pathname}/${url.search}` });
        return void res.end();
      }
      if (hit.rest === "/") return void sendFile(res, staticRoot, "index.html");
      // A record's own assets live under the record, not the chrome, and each record's are reached
      // only through its own name.
      if (hit.rest.startsWith("/assets/")) {
        return void sendFile(res, resolvePath(join(doc.path, "assets")), hit.rest.slice("/assets/".length));
      }
    }

    if (recordFor(doc.name, doc.path).handle(req, res, hit.rest, url)) return;
    // Not a record route. It may still be a file the page asked for -- the chrome is tried AFTER
    // the record, so a static file can never shadow an endpoint.
    if (staticRoot !== null && req.method === "GET") return void sendFile(res, staticRoot, hit.rest.slice(1));
    sendJson(res, 404, JSON.stringify({ error: `no route for ${req.method} ${hit.rest}` }));
  });

  server.on("listening", () => idle.ready());
  server.on("close", () => {
    for (const record of records.values()) record.close();
    records.clear();
    idle.stop();
  });
  return server;
};
