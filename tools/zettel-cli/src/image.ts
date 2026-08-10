import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { cmdAppend } from "./append.ts";

const imageExt = (path: string): string => {
  const ext = extname(path).toLowerCase();
  if (!new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]).has(ext)) {
    throw new Error("zettel image: supported formats are PNG, JPEG, GIF, and WebP");
  }
  return ext === ".jpeg" ? ".jpg" : ext;
};

/** Import bytes once under their content hash, then write only the durable reference. */
export const cmdImage = (dir: string, source: string, alt: string, seat: string, message: string | null = null): void => {
  if (!existsSync(source) || !statSync(source).isFile()) throw new Error(`zettel image: file not found: ${source}`);
  const ext = imageExt(source);
  const bytes = readFileSync(source);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const relative = `assets/${hash}${ext}`;
  const target = join(dir, relative);
  mkdirSync(join(dir, "assets"), { recursive: true });
  if (!existsSync(target)) copyFileSync(source, target);
  cmdAppend(dir, `![${alt || basename(source)}](${relative})`, seat, { message });
};
