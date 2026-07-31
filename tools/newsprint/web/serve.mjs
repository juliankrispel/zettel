import { buildWeb } from "./build.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

// Bundle once, then static-serve web/ + the committed chrome.html (the design template the
// browser fills from the record). Point the page at a butler with ?butler=... &agent=...
await buildWeb();

const PORT = Number(process.env.PORT ?? 5174);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".map": "application/json" };

const server = createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (p === "/") p = "/index.html";
  // newsprint has no chrome.html (that was a homepage-only design template) -- every
  // request is served straight out of web/, so an unknown path 404s naturally.
  const file = join("web", p);
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end("not found");
  }
});
// Same two properties the bundled server has (tools/zettel-cli/src/newsprint-server.ts): a bind
// failure is a sentence rather than a stack, and the host is bound EXPLICITLY to the one the URL
// below names — a wildcard bind can succeed while another process owns 127.0.0.1:<port>, which
// makes the printed address a claim about somebody else's software. NARROW ON PURPOSE
// (2026-07-30, accepted): no longer reachable from another machine; that wants an explicit
// `--host` if it is ever wanted, not a silent revert to `listen(PORT)`.
server.on("error", (err) => {
  console.error(
    err.code === "EADDRINUSE"
      ? `newsprint: port ${PORT} is already in use — the editor surface is not serving`
      : `newsprint: could not listen on port ${PORT}: ${err.message}`,
  );
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => console.log(`newsprint surface on http://127.0.0.1:${server.address().port}  (default butler http://127.0.0.1:4321)`));
