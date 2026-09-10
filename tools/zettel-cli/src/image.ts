import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { imageMarkdown, parseMarkdownToParas } from "@zettel/collaboration";
import { cmdAppend, type AppendOptions } from "./append.ts";

type ImageOptions = Pick<AppendOptions, "before" | "after" | "message">;

const imageExt = (path: string): string => {
  const ext = extname(path).toLowerCase();
  if (!new Set([".png", ".jpg", ".jpeg", ".gif", ".webp"]).has(ext)) {
    throw new Error("zettel image: supported formats are PNG, JPEG, GIF, and WebP");
  }
  return ext === ".jpeg" ? ".jpg" : ext;
};

/** Import bytes once under their content hash, then write only the durable reference. */
export const cmdImage = (dir: string, source: string, alt: string, seat: string, opts: ImageOptions = {}): void => {
  if (!existsSync(source) || !statSync(source).isFile()) throw new Error(`zettel image: file not found: ${source}`);
  const ext = imageExt(source);
  const bytes = readFileSync(source);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const relative = `assets/${hash}${ext}`;
  const target = join(dir, relative);
  // Row 78: through the SHARED builder, not a second copy. `imageMarkdown` validates `relative`
  // against the asset-path shape and neutralises `]`/CR/LF in the alt — without it a bad alt made
  // the markdown malformed, so `cmdAppend` parsed no image at all and wrote literal `![…](…)`
  // prose into an append-only record while still importing the bytes above.
  cmdAppend(dir, imageMarkdown(relative, alt || basename(source)), seat, {
    ...opts,
    placementDoor: "image",
    door: "image",
    prepareWrite: () => {
      mkdirSync(join(dir, "assets"), { recursive: true });
      if (!existsSync(target)) copyFileSync(source, target);
    },
  });
  console.log(`  asset=${relative}`);
};

/** Check all image references before a multi-beat reply or a comment can file anything. */
export const requireReplyAssets = (dir: string, markdown: string): void => {
  for (const block of parseMarkdownToParas(markdown)) {
    if (block.kind !== "image") continue;
    const asset = block.asset!; // the Markdown parser only recognizes record asset paths
    if (!existsSync(join(dir, asset)) || !statSync(join(dir, asset)).isFile()) {
      throw new Error(`reply: image asset not found: ${asset}. Nothing was written.`);
    }
  }
};
