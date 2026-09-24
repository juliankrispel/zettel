// Build a real record by running the CLI's own verbs, so a fixture can never drift from the
// transactions the shipped doors write. The alternative -- hand-assembling envelopes -- is exactly
// the "fixture-hygiene hazard" footprint.ts's header warns about, and a reply's island-path op is
// the shape under test here, so it must come from the reply door itself.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const CLI_ENTRY = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

export const runCli = (args: readonly string[], seat: string): string => {
  const result = spawnSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    env: { ...process.env, ZETTEL_AGENT: seat },
    stdio: "pipe",
  });
  if (result.error) throw result.error;
  const stdout = (result.stdout ?? Buffer.alloc(0)).toString();
  if (result.status !== 0) {
    throw new Error(`cli ${args.join(" ")} exited ${result.status}: ${(result.stderr ?? "").toString()}`);
  }
  return stdout;
};

/** A fresh record directory under a fresh temp root, born by `seat`. */
export const newRecord = (seat = "julian", name = "probe"): string => {
  const dir = join(mkdtempSync(join(tmpdir(), "change-scan-")), `${name}.zettel`);
  runCli(["init", dir], seat);
  return dir;
};

export const append = (dir: string, seat: string, text: string): void => {
  runCli(["append", dir, text], seat);
};

/** Block handles in document order, as `read --handles --json` prints them. */
export const blockHandles = (dir: string): readonly string[] =>
  runCli(["read", dir, "--handles", "--json"], "julian")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => (JSON.parse(line) as { handle: string }).handle);

/** Opens a thread on a block and returns its handle. */
export const comment = (dir: string, seat: string, blockHandle: string, text: string): string => {
  const said = runCli(["comment", dir, blockHandle, text], seat);
  const handle = /thread (\S+)/.exec(said)?.[1];
  if (handle === undefined) throw new Error(`comment printed no thread handle: ${said}`);
  return handle;
};

export const reply = (dir: string, seat: string, threadHandle: string, text: string): void => {
  runCli(["reply", dir, threadHandle, text], seat);
};

/** Surgical edit of one block: the door `revise` documents (--reading, --old, --new). */
export const revise = (dir: string, seat: string, blockHandle: string, from: string, to: string): void => {
  const reading = runCli(["read", dir, "--handles", "--json"], seat)
    .split("\n").filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as { handle: string; reading: string })
    .find((row) => row.handle === blockHandle)?.reading;
  if (reading === undefined) throw new Error(`no reading token for ${blockHandle}`);
  runCli(["revise", "--reading", reading, "--old", from, "--new", to, dir, blockHandle], seat);
};

export const txnFiles = (dir: string): readonly string[] => readdirSync(join(dir, "txns")).sort();

/** The files a step added -- the precise subject of "this transaction does not count". */
export const filesAddedBy = (dir: string, step: () => void): readonly string[] => {
  const before = new Set(txnFiles(dir));
  step();
  return txnFiles(dir).filter((name) => !before.has(name));
};
