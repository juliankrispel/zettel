#!/usr/bin/env node
// Builds and serves the Zettel mobile harness & showcase over LAN (`0.0.0.0:5600`) for physical
// iPhone / Pixel testing, and accepts `POST /trace` to save real-device JSON event traces directly
// into `device-tests/artifacts/`.
import { build } from "esbuild";
import { createServer } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { extname, join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const PUBLIC = join(ROOT, "packages/kitchen-sink/public");
const ARTIFACTS = join(ROOT, "device-tests/artifacts");
const PORT = Number(process.env.PORT ?? 5600);
const HOST = process.env.HOST ?? "0.0.0.0";

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
};

await build({
  entryPoints: [
    join(ROOT, "packages/kitchen-sink/src/main.ts"),
    join(ROOT, "packages/kitchen-sink/src/mobile-harness.ts"),
    join(ROOT, "packages/kitchen-sink/src/showcase.ts"),
  ],
  outdir: PUBLIC,
  bundle: true,
  format: "esm",
  sourcemap: true,
  target: "es2022",
});

const server = createServer((req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (req.method === "POST" && url.pathname === "/trace") {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      mkdirSync(ARTIFACTS, { recursive: true });
      const body = Buffer.concat(chunks).toString("utf8");
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      const outPath = join(ARTIFACTS, `device-trace-${stamp}.json`);
      writeFileSync(outPath, body);
      console.log(`[trace saved] ${outPath} (${body.length} bytes)`);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, path: outPath }));
    });
    return;
  }

  const rel = url.pathname === "/" ? "/mobile-harness.html" : url.pathname;
  const full = resolve(PUBLIC, "." + rel);
  if (!full.startsWith(PUBLIC) || !existsSync(full)) {
    res.writeHead(404, { "content-type": "text/plain" });
    res.end("Not found");
    return;
  }
  const mime = MIME[extname(full)] ?? "application/octet-stream";
  res.writeHead(200, { "content-type": mime, "cache-control": "no-store" });
  res.end(readFileSync(full));
});

server.listen(PORT, HOST, () => {
  console.log(`Zettel mobile harness listening on http://${HOST}:${PORT}`);
  console.log(`  - Mobile harness: /mobile-harness.html`);
  console.log(`  - Showcase:       /showcase.html`);
  console.log(`  - Trace receiver: POST /trace -> device-tests/artifacts/`);
});
