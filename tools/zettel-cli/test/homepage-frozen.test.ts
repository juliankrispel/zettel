import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { digestOf } from "./txn-digest.ts";

// ROW 75'S BYTE GATE, re-scoped 2026-08-28. It originally pinned the LIVE `site/homepage.zettel`
// as frozen data — and then fired exactly as designed when live seats (julian + agent/session-*)
// resumed writing to that record five days later. Julian ruled the new traffic fine, so the gate
// now pins a VENDORED copy of the Revision-4 state (`fixtures/homepage-frozen/`, the 165-txn
// tracked content at merge `9f075caa`, extracted via `git archive`): every digest below stays
// exact, on data no live seat can reach. What it proves is unchanged — the CLI's reading and
// canonical serialization of a rich real record are byte-stable, with or without the retired
// gloss registration (row 75's double characterization, both arms green). A RED HERE still
// means stop and report, never re-record.
//
// `--show-deleted` without `--comments` is byte-identical to a plain `read` — the flag is live
// only on the comments surface. Recorded as a finding when these goldens were measured
// (2026-08-23); both shapes are pinned so a future change to either is loud.

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const RECORD = join(CLI_DIR, "test", "fixtures", "homepage-frozen", "homepage.zettel");

const run = (args: string[]): string =>
  execFileSync("node", ["--import", "tsx", "src/index.ts", ...args], { cwd: CLI_DIR, encoding: "utf8" });

const sha256 = (s: string): string => createHash("sha256").update(s).digest("hex");

test("the vendored record's bytes are exactly what revision 4 left (165 txns + base.json)", () => {
  assert.equal(digestOf(RECORD), "976c8ee4a85fff5746f74dff209a8f6b423d174c08da8b724110c63ed0f43afb");
});

test("the ordinary reading is byte-identical, with and without gloss registration", () => {
  assert.equal(sha256(run(["read", RECORD])), "524f9497e3241bb58e50b6e62d420e0a1e56248af07441af2b4d3c0e3d7a8cbd");
});

test("--show-deleted (inert without --comments) still reads the same bytes as a plain read", () => {
  assert.equal(sha256(run(["read", "--show-deleted", RECORD])), "524f9497e3241bb58e50b6e62d420e0a1e56248af07441af2b4d3c0e3d7a8cbd");
});

test("the comments reading and its --show-deleted form are byte-identical to the goldens", () => {
  assert.equal(sha256(run(["read", "--comments", RECORD])), "84d1d0e4d18ff4745a0f9658155f223ea5bf10155dd7073f00b3db1cbf383100");
  assert.equal(sha256(run(["read", "--comments", "--show-deleted", RECORD])), "2043ca1d57557c060298489e00e5224f9b6da85c3dc2a10b4fee0fc0231035ae");
});

// UPDATED ONCE, BY RULING (row 173, 2026-09-24). `serialize` now coalesces adjacent text runs, so
// every digest taken over its output shifts exactly once. This is the declared one-time cost, and
// the three tests above are the proof that it costs nothing else: the vendored record's own bytes,
// the ordinary reading and both comments readings are all still byte-identical to revision 4. The
// FROZEN ARTIFACT IS UNTOUCHED — `base.json` is neither compacted nor re-serialized on disk, which
// is what CLAUDE.md's freeze forbids. What moved is a value DERIVED from it.
//
// Previous token, kept so the shift is legible rather than merely overwritten:
//   r1:177:1c002b4353901cb8ac9fd728bf2f55e5906b5310163a5233b416319b7d8a53fb
test("serialization is unchanged: the reading token digests the canonical serialize", () => {
  const first = run(["read", "--handles", "--json", RECORD]).split("\n")[0]!;
  const token = (JSON.parse(first) as { reading: string }).reading;
  assert.equal(token, "r1:177:b0c4aafbdf67e0d58899150ec47c36f42c318fd2f883dad792420d13edd3eac8");
});

// And the point of the row: the new token is STABLE. A digest that shifted on every read would make
// the reading-token refusal ("read again") loop, which is the failure this change exists to prevent.
test("the reading token is now a fixpoint — a second read yields the same token", () => {
  const read = () => (JSON.parse(run(["read", "--handles", "--json", RECORD]).split("\n")[0]!) as { reading: string }).reading;
  assert.equal(read(), read());
});
