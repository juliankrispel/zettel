// Row 78: the CLI's `image` door built its own markdown, and a bad alt DESTROYED the image.
//
// `imageMarkdown` (packages/collaboration/src/client-core.ts) is the ONE place image markdown is
// constructed: it validates the asset path and replaces `]`, CR and LF in the alt text with a
// space. `cmdImage` did neither — it hand-built `![${alt}](${relative})` and handed that to
// `cmdAppend`, so the browser door was sanitized and the CLI door was not.
//
// Measured on 2026-08-28 before the fix, via `read --handles --json`, and the damage is worse than
// "alt text reaches the record unescaped":
//
//   alt = "A plain cat"        ->  block text "🗨"                     — a real image island.
//   alt = "bad] alt"           ->  block text "![bad] alt](assets/….png)" — LITERAL PROSE.
//   alt = "line one\nline two" ->  block text "!line one line two"        — LITERAL PROSE.
//
// A `]` or a newline makes the markdown malformed, so no image block is ever built: the record
// gains a paragraph that merely LOOKS like image syntax, the asset bytes are imported anyway and
// left orphaned, and the receipt prints `block=…  asset=…` as though it worked. That is silent
// data loss in an append-only record, which is why these gates assert on the block's STRUCTURE
// (is it an island?) rather than on the receipt or on prose rendering.
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const SEAT = "agent/image-alt-test";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
/** How the CLI renders any island in a reading (`reading.ts` collapses every island to this). */
const ISLAND = "🗨";

const cli = (root: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root,
    encoding: "utf8",
    env: { ...process.env, ZETTEL_AGENT: "", XDG_CONFIG_HOME: join(root, "xdg") },
    stdio: ["ignore", "pipe", "pipe"],
  });

interface Row { readonly handle: string; readonly text: string }

const fixture = (): { root: string; dir: string; image: string } => {
  const root = mkdtempSync(join(tmpdir(), "zettel-image-alt-"));
  const dir = join(root, "record.zettel");
  const image = join(root, "pixel.png");
  writeFileSync(image, PNG);
  cli(root, ["--agent", SEAT, "init", dir]);
  return { root, dir, image };
};

/** The block the `image` write produced — the last one in the reading. */
const lastBlock = (root: string, dir: string): Row => {
  const rows = cli(root, ["read", dir, "--handles", "--json"])
    .trim().split("\n").filter(Boolean)
    .map((line) => JSON.parse(line) as Row);
  const last = rows[rows.length - 1];
  assert.ok(last, "the reading must have at least one block");
  return last;
};

// Prove the fixture before the property: a well-formed alt really does produce an island, so a
// failure below means the ALT broke it, not that this assertion never holds.
test("a well-formed alt produces an image island — the control", () => {
  const f = fixture();
  try {
    cli(f.root, ["--agent", SEAT, "image", f.dir, f.image, "A cat, sitting (mostly) still"]);
    assert.equal(lastBlock(f.root, f.dir).text, ISLAND);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});

for (const [name, alt] of [
  ["a ]", "cat] injected](evil.png)"],
  ["a newline", "line one\nline two"],
  ["a CR", "before\rafter"],
  // THE REACHABILITY BOUNDARY, and this arm is load-bearing beyond its own assertion.
  //
  // These exact bytes are what `builder-is-the-only-refuser.test.ts`'s `image` row used to forge:
  // a real newline in the alt made the generated markdown's SECOND line an exact GFM table
  // delimiter, which `refuseTables` refused — and that refusal was the proof that `image`'s choke
  // was the shared builder rather than a private branch. Row 78's sanitizer makes that line
  // unconstructible, so the choke became unreachable through this door and the row was deleted
  // (advisor ruling, 2026-08-28: deletion accepted, reconstruction not required).
  //
  // What must stay true is the boundary: REMOVE THE SANITIZER AND THIS ARM MUST RED, on the same
  // bytes that once proved the choke. Without it, a future revert of `imageMarkdown` would restore
  // the injection with nothing anywhere to notice — the deleted proof gone AND its replacement
  // blind to the one input it was written about.
  ["a newline forging a GFM table delimiter", "caption\n|---|---|\nmore"],
] as const) {
  test(`${name} in alt text still produces an image island, not prose`, () => {
    const f = fixture();
    try {
      cli(f.root, ["--agent", SEAT, "image", f.dir, f.image, alt]);
      const block = lastBlock(f.root, f.dir);
      // The founding failure: this used to be literal markdown text, with no image block at all
      // and the imported asset left orphaned.
      assert.equal(block.text, ISLAND, `alt with ${name} destroyed the image: ${JSON.stringify(block.text)}`);
    } finally { rmSync(f.root, { recursive: true, force: true }); }
  });
}

test("the injected link target never reaches the record at all", () => {
  const f = fixture();
  try {
    cli(f.root, ["--agent", SEAT, "image", f.dir, f.image, "cat] injected](evil.png)"]);
    assert.equal(cli(f.root, ["read", f.dir]).includes("evil.png"), false);
  } finally { rmSync(f.root, { recursive: true, force: true }); }
});
