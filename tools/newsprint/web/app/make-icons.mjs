// One-off rasterizer for the Colophon mark. Outputs are CHECKED IN — bundle mode ships files,
// not toolchains — so this only runs when the mark changes. Run from the repo root:
//   node tools/newsprint/web/app/make-icons.mjs
import { chromium } from "@playwright/test";
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const svg = readFileSync(join(HERE, "colophon.svg"), "utf8");

// name, canvas size, glyph size. The maskable export pads the mark into the central ~66% —
// Android and some launchers crop maskable icons to a circle, so a full-bleed mark gets its
// edges guillotined; everything outside the safe zone must be plain white.
const RENDERS = [
  ["icon-192.png", 192, 192],
  ["icon-512.png", 512, 512],
  ["apple-touch-icon.png", 180, 180],
  ["icon-maskable.png", 512, 340],
];

const browser = await chromium.launch();
const page = await browser.newPage({ colorScheme: "light" });
for (const [name, canvas, glyph] of RENDERS) {
  const inset = (canvas - glyph) / 2;
  await page.setViewportSize({ width: canvas, height: canvas });
  await page.setContent(`<body style="margin:0;background:#ffffff">
    <div style="position:absolute;left:${inset}px;top:${inset}px;width:${glyph}px;height:${glyph}px">${svg}</div>
  </body>`);
  await page.screenshot({ path: join(HERE, name) });
  console.log(`${name}: ${canvas}x${canvas}, glyph ${glyph}`);
}
await browser.close();
