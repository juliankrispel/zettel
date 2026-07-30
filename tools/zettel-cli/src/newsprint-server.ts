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
};

export const createNewsprintServer = (staticDir: string): Server => {
  const root = resolve(staticDir);
  return createServer(async (req, res) => {
    let p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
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
  const server = createNewsprintServer(newsprintStaticDir());
  server.listen(port, () => {
    // The BOUND port, from server.address() -- not the requested one. With an ephemeral
    // request (port 0) the requested number is 0, and printing it is simply a lie.
    const bound = (server.address() as AddressInfo).port;
    console.log(`newsprint surface on http://127.0.0.1:${bound}`);
  });
}
