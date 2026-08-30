// tools/newsprint/web/app/fetch-fonts.mjs
//
// VENDOR THE THREE TYPEFACES. Run when a face needs adding or refreshing:
//
//   node tools/newsprint/web/app/fetch-fonts.mjs
//
// It writes .woff2 files into ./fonts/ and prints the @font-face block to paste into
// newsprint.css. The files are committed; this script is provenance, not a build step -- a
// surface that cannot render its own type without a network fetch is not one you can trust on
// a train, and `zettel serve` is a localhost tool.
//
// WHY SELF-HOST RATHER THAN LINK GOOGLE. Three reasons, in order of weight. The page would
// look different offline, which is precisely when a local-first editor is most likely to be
// open. Every reader's IP would reach a third party on every load of a private record. And the
// CSS Google serves varies by user-agent, so the face a reader gets would depend on the browser
// rather than on this repository.
//
// SUBSETS: latin and latin-ext only. The other unicode-ranges Google splits out (Cyrillic,
// Greek, Vietnamese) fall through to the system stacks named beside each family in the CSS,
// which is the same thing that happened before any of these were vendored.
import { writeFile, mkdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
const OUT = join(HERE, "fonts");

// The modern-browser UA is load-bearing: Google serves woff2 variable fonts to it and older,
// heavier static formats to anything it does not recognise.
const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 "
  + "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";

/** The subsets we keep, recognised by the first codepoint of their unicode-range. */
const KEEP = new Map([
  ["U+0000-00FF", "latin"],
  ["U+0100-02BA", "latin-ext"],
]);

const FAMILIES = [
  { css: "Literata:ital,opsz,wght@0,7..72,400..700;1,7..72,400..700", slug: "literata" },
  { css: "Inter:wght@400..700", slug: "inter" },
  { css: "IBM+Plex+Mono:wght@400;600", slug: "plex-mono" },
];

/** Split a Google stylesheet into its @font-face blocks, each parsed into the fields we need. */
const faces = (css) =>
  [...css.matchAll(/@font-face\s*\{([^}]*)\}/g)].map(([, body]) => ({
    family: /font-family:\s*'([^']+)'/.exec(body)?.[1] ?? "",
    style: /font-style:\s*([^;]+);/.exec(body)?.[1].trim() ?? "normal",
    weight: /font-weight:\s*([^;]+);/.exec(body)?.[1].trim() ?? "400",
    stretch: /font-stretch:\s*([^;]+);/.exec(body)?.[1].trim() ?? "",
    url: /src:\s*url\(([^)]+)\)/.exec(body)?.[1] ?? "",
    range: /unicode-range:\s*([^;]+);/.exec(body)?.[1].trim() ?? "",
  }));

await mkdir(OUT, { recursive: true });
const rules = [];

for (const { css, slug } of FAMILIES) {
  const sheet = await fetch(`https://fonts.googleapis.com/css2?family=${css}&display=swap`, {
    headers: { "user-agent": UA },
  });
  if (!sheet.ok) throw new Error(`${slug}: stylesheet ${sheet.status}`);
  const text = await sheet.text();

  for (const face of faces(text)) {
    const subset = KEEP.get(face.range.split(",")[0].trim());
    if (subset === undefined) continue;

    // The weight belongs in the filename: IBM Plex Mono ships 400 and 600 as two separate
    // upright faces, and naming on style alone would have the second silently overwrite the
    // first. A variable face's range ("400 700") slugifies to "400-700".
    const weight = face.weight.replace(/\s+/g, "-");
    const name = `${slug}-${face.style}-${weight}-${subset}.woff2`;
    const binary = await fetch(face.url, { headers: { "user-agent": UA } });
    if (!binary.ok) throw new Error(`${name}: ${binary.status}`);
    const bytes = Buffer.from(await binary.arrayBuffer());
    await writeFile(join(OUT, name), bytes);
    console.error(`${name}  ${(bytes.length / 1024).toFixed(1)}kB`);

    rules.push([
      "@font-face {",
      `  font-family: "${face.family}";`,
      `  font-style: ${face.style};`,
      `  font-weight: ${face.weight};`,
      ...(face.stretch === "" ? [] : [`  font-stretch: ${face.stretch};`]),
      "  font-display: swap;",
      `  src: url("/.app/fonts/${name}") format("woff2");`,
      `  unicode-range: ${face.range};`,
      "}",
    ].join("\n"));
  }
}

console.log(rules.join("\n\n"));
