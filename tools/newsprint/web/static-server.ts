import { createServer, type Server, type ServerResponse } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, resolve, sep } from "node:path";

const TYPES: Readonly<Record<string, string>> = {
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

const sendFile = async (file: string, requestedPath: string, res: ServerResponse): Promise<void> => {
  try {
    const buf = await readFile(file);
    res.writeHead(200, { "content-type": TYPES[extname(requestedPath)] ?? "application/octet-stream" });
    res.end(buf);
  } catch {
    res.writeHead(404);
    res.end("not found");
  }
};

/** Static newsprint chrome plus the record-scoped `/assets/` mount used by figure images. */
export const createNewsprintServer = (staticDir: string, assetDir?: string): Server => {
  const root = resolve(staticDir);
  const assets = assetDir === undefined ? null : resolve(assetDir);
  return createServer(async (req, res) => {
    let path = decodeURIComponent(new URL(req.url ?? "/", "http://x").pathname);
    if (path.startsWith("/assets/") && assets !== null) {
      const file = resolve(join(assets, path.slice("/assets/".length)));
      if (!file.startsWith(assets + sep)) { res.writeHead(403); res.end("forbidden"); return; }
      await sendFile(file, path, res);
      return;
    }
    if (path === "/") path = "/index.html";
    const file = resolve(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) { res.writeHead(403); res.end("forbidden"); return; }
    await sendFile(file, path, res);
  });
};
