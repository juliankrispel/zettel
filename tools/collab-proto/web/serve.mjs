import { buildWeb } from "./build.mjs";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { join, extname } from "node:path";

// Bundle once, then static-serve web/ (the playground). Separate from the butler on purpose:
// the butler stays a dumb doc relay; this serves the app. CORS on the butler lets them talk
// across origins. Point the page at a butler with ?butler=... &agent=...
await buildWeb();

const PORT = Number(process.env.PORT ?? 5173);
const TYPES = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".map": "application/json" };

createServer(async (req, res) => {
  let p = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
  if (p === "/") p = "/index.html";
  try {
    const buf = await readFile(join("web", p));
    res.writeHead(200, { "content-type": TYPES[extname(p)] ?? "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404); res.end("not found");
  }
}).listen(PORT, () => console.log(`web playground on http://127.0.0.1:${PORT}  (default butler http://127.0.0.1:4321)`));
