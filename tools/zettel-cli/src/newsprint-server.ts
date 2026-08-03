import { createServer, type Server } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname, resolve, sep } from "node:path";
import type { AddressInfo } from "node:net";
import { newsprintStaticDir } from "./paths.ts";

// The BUNDLED newsprint surface server. Static files, and nothing else.
//
// This is NOT a bundle of tools/newsprint/web/serve.mjs, and cannot be: that file calls
// `await buildWeb()` at startup, running esbuild at request-zero. Right for `pnpm dev`,
// impossible in a tarball that ships no esbuild. serve.mjs stays exactly as it is for dev.
//
// The butler is NOT proxied and never was -- the browser talks to it directly, using the
// ?butler= query parameter that `zettel edit` bakes into the URL it opens.
//
// Forty lines is a feature. If this file grows a second responsibility, stop and ask why.

const TYPES: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".map": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
};

export const createNewsprintServer = (staticDir: string, assetDir?: string): Server => {
  const root = resolve(staticDir);
  const assets = assetDir === undefined ? null : resolve(assetDir);
  return createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (p.startsWith("/assets/") && assets !== null) {
      const file = resolve(join(assets, p.slice("/assets/".length)));
      if (!file.startsWith(assets + sep)) { res.writeHead(403); res.end("forbidden"); return; }
      try { const buf = await readFile(file); res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" }); res.end(buf); }
      catch { res.writeHead(404); res.end("not found"); }
      return;
    }
    if (p === "/") p = "/index.html";
    // Resolve THEN check containment: join() alone happily walks out of the root on "..".
    const file = resolve(join(root, p));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403);
      res.end("forbidden");
      return;
    }
    try {
      const buf = await readFile(file);
      res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" });
      res.end(buf);
    } catch {
      res.writeHead(404);
      res.end("not found");
    }
  });
};

// Entrypoint: only when run directly, so the test can import createNewsprintServer freely.
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env["PORT"] ?? 5174);
  const server = createNewsprintServer(newsprintStaticDir(), process.env["ZETTEL_ASSET_DIR"]);
  // A bind failure must be a sentence, not a stack: `zettel edit` reads this stream to learn
  // whether its own child came up, and an unhandled 'error' event throws out of the event loop.
  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === "EADDRINUSE"
        ? `newsprint: port ${port} is already in use — the editor surface is not serving`
        : `newsprint: could not listen on port ${port}: ${err.message}`,
    );
    process.exit(1);
  });
  // 127.0.0.1 EXPLICITLY, matching the URL printed below. A wildcard bind can succeed on macOS
  // while another process already owns 127.0.0.1:<port> (dual-stack lets both listen), so the
  // address we advertise would be served by someone else's software — the exact defect that
  // opened a stranger's page in the owner's browser. Binding the host we name makes the claim
  // enforceable: if it is not ours, we do not start.
  //
  // NARROW ON PURPOSE, 2026-07-30: a deliberate behaviour change, accepted by the owner. The
  // surface is no longer reachable from another machine on the LAN. If that is ever wanted it
  // wants an explicit `--host`; reverting to `listen(port)` would restore it by accident, along
  // with the defect above.
  server.listen(port, "127.0.0.1", () => {
    // The BOUND port, from server.address() -- not the requested one. With an ephemeral
    // request (port 0) the requested number is 0, and printing it is simply a lie.
    const bound = (server.address() as AddressInfo).port;
    console.log(`newsprint surface on http://127.0.0.1:${bound}`);
  });
}
