import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));
const SEAT = "agent/image-placement-test";
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);

const env = (root: string): NodeJS.ProcessEnv => ({
  ...process.env,
  ZETTEL_AGENT: "",
  XDG_CONFIG_HOME: join(root, "xdg"),
});

const cli = (root: string, args: string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root,
    encoding: "utf8",
    env: env(root),
    stdio: ["ignore", "pipe", "pipe"],
  });

const run = (root: string, args: string[]): { code: number; stdout: string; stderr: string } => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: root,
    encoding: "utf8",
    env: env(root),
    stdio: ["ignore", "pipe", "pipe"],
  });
  return { code: result.status ?? -1, stdout: result.stdout ?? "", stderr: result.stderr ?? "" };
};

const txnNames = (dir: string): string[] =>
  (readdirSync(join(dir, "txns"), { recursive: true }) as string[])
    .filter((name) => String(name).endsWith(".json"))
    .map(String)
    .sort();

interface Fixture {
  readonly root: string;
  readonly dir: string;
  readonly image: string;
  readonly alpha: string;
}

const fixture = (): Fixture => {
  const root = mkdtempSync(join(tmpdir(), "zettel-image-placement-"));
  const dir = join(root, "record.zettel");
  const image = join(root, "pixel.png");
  writeFileSync(image, PNG);
  cli(root, ["--agent", SEAT, "init", dir]);
  cli(root, ["--agent", SEAT, "append", dir, "Alpha paragraph."]);
  cli(root, ["--agent", SEAT, "append", dir, "Omega paragraph."]);
  const rows = cli(root, ["read", dir, "--handles", "--json"])
    .trim()
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as { handle: string; text: string });
  const alpha = rows.find((row) => row.text === "Alpha paragraph.")?.handle;
  assert.ok(alpha, "fixture must discover Alpha's permanent block handle from the record");
  return { root, dir, image, alpha };
};

for (const flag of ["--before", "--after"] as const) {
  test(`${flag} immediately after the image file refuses instead of becoming alt text`, () => {
    const f = fixture();
    try {
      const before = txnNames(f.dir);
      const result = run(f.root, [
        "--agent", SEAT, "image", f.dir, f.image, flag, f.alpha, "A diagram",
      ]);

      assert.notEqual(result.code, 0, result.stdout);
      assert.match(result.stderr, new RegExp(`image: ${flag}`));
      assert.match(result.stderr, /must precede <dir>/);
      assert.deepEqual(txnNames(f.dir), before, "a refused option must write no transaction");
      assert.equal(existsSync(join(f.dir, "assets")), false, "and must not import orphaned bytes");
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}

test("image's receipt names the durable asset path", () => {
  const f = fixture();
  try {
    const output = cli(f.root, ["--agent", SEAT, "image", f.dir, f.image, "A diagram"]);
    const hash = createHash("sha256").update(PNG).digest("hex");
    assert.match(output, new RegExp(`asset=assets/${hash}\\.png`), output);
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

test("an invalid image placement refuses before importing orphaned bytes", () => {
  const f = fixture();
  try {
    const before = txnNames(f.dir);
    const absent = "999.YWdlbnQvaW1hZ2UtcGxhY2VtZW50LXRlc3Q";
    const result = run(f.root, [
      "--agent", SEAT, "image", "--after", absent, f.dir, f.image, "A diagram",
    ]);

    assert.notEqual(result.code, 0, result.stdout);
    assert.deepEqual(txnNames(f.dir), before, "a bad placement must write no transaction");
    assert.equal(existsSync(join(f.dir, "assets")), false, "validation must run before asset import");
  } finally {
    rmSync(f.root, { recursive: true, force: true });
  }
});

for (const [flag, expected] of [
  ["--before", ["A diagram", "Alpha paragraph.", "Omega paragraph."]],
  ["--after", ["Alpha paragraph.", "A diagram", "Omega paragraph."]],
] as const) {
  test(`image ${flag} places the figure beside the named block`, () => {
    const f = fixture();
    try {
      const output = cli(f.root, [
        "--agent", SEAT, "image", flag, f.alpha, f.dir, f.image, "A diagram",
      ]);
      assert.match(output, new RegExp(`${flag.slice(2)} ${f.alpha}`), output);

      const markdown = cli(f.root, ["read", f.dir, "--markdown"]);
      const offsets = expected.map((text) => markdown.indexOf(text));
      assert.ok(offsets.every((offset) => offset >= 0), markdown);
      assert.deepEqual(offsets, [...offsets].sort((a, b) => a - b), markdown);
    } finally {
      rmSync(f.root, { recursive: true, force: true });
    }
  });
}
