import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { registerCommentIsland } from "@zettel/island-comment";
import { readThreads } from "@zettel/marginalia";
import { readDir } from "../src/doc-io.ts";
import { Client } from "../../collab-proto/src/client-core.ts";

// THE MILESTONE'S OWN THESIS, AS A STANDING GATE. M2 exists to end two-readers-of-one-record
// disagreement. Round 1 of Task 10 found exactly that disease: `readThreads` was blind to
// twelve real conversational turns this record actually holds (its `readReplies` opened a reply
// only on a REPLY_FIRST-typed marker, so four legacy threads -- authored before that marker-type
// distinction existed -- read with zero replies). This asserts, going forward, that the CLI's
// OWN printer (`commentsText` in tools/zettel-cli/src/index.ts, which itself calls
// `readThreads`) and a direct `readThreads` call over the SAME directory report the same
// threads, the same turn counts, and the same bylines in the same order.
//
// WHAT THIS DOES NOT CATCH, stated precisely because it is easy to overclaim: both sides call
// the identical `readThreads` (and, underneath, the identical `opensNewReply`/`readReplies`) from
// the same workspace source. A defect reintroduced INSIDE that shared logic makes both sides
// wrong in the same way, and they still agree -- this gate would stay green through exactly the
// round-1 authorship-folding bug. What it DOES catch is the two readers DIVERGING: a second
// printer that stops going through `readThreads`, a stale copied-out version of the grouping
// logic, or a materialization difference (one side seeing a different txn set than the other --
// proven red this way, see reply-boundary and specimen.test.ts's own red-first records). The
// shared-regression case is what `specimen.test.ts`'s corpus test catches instead, by decoding
// its ground truth from raw transaction JSON that shares no code with either reader. See
// ADR 020's Gates section for the fuller statement of this pairing.

registerCommentIsland();

const CLI_DIR = join(dirname(fileURLToPath(import.meta.url)), "..");
const CLI_ENTRY = join(CLI_DIR, "src", "index.ts");
const TSX_LOADER = fileURLToPath(import.meta.resolve("tsx"));

const SPECIMEN_PATH = join(CLI_DIR, "..", "newsprint", "web", "fixtures", "specimen.json");
const specimen = JSON.parse(readFileSync(SPECIMEN_PATH, "utf8")) as {
  readonly base: unknown;
  readonly txns: readonly { readonly name: string; readonly json: string }[];
};

// The four legacy threads round 1 recovered (docket: task-10-report.md, "Fix round 2" MINOR).
const LEGACY_HANDLES = ["0.anVsaWFu", "133.anVsaWFu", "328.anVsaWFu", "379.anVsaWFu"];

// Materialize the fixture's `{base, txns:[{name,json}]}` shape (Client's constructor input,
// per-agent test data) into a REAL directory the CLI can `zettel read` -- a filesystem layout,
// which is a different thing from the in-memory shape entirely.
const materialize = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "zettel-reader-cli-agreement-"));
  writeFileSync(join(dir, "base.json"), JSON.stringify(specimen.base));
  for (const t of specimen.txns) {
    const target = join(dir, "txns", t.name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, t.json);
  }
  return dir;
};

const ENV = { ...process.env, ZETTEL_AGENT: "anonymous/read", ZETTEL_NO_BROWSER: "1" };
const zettel = (dir: string, args: readonly string[]): string =>
  execFileSync("node", ["--import", TSX_LOADER, CLI_ENTRY, ...args], {
    cwd: dir, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"],
  });

// Parse `commentsText`'s OWN printed shape (index.ts: `    ${tag}${author}: ${text}...   [${handle}]`
// per reply, under a `● ${state}"${anchorText}"  ${handle}` head, blocks separated by a blank
// line) -- the SHAPE only, not a re-implementation of what any of it MEANS. A printer format
// change shows up here as a parse failure or an empty result, not as a silently-stale copy.
interface PrintedThread { readonly authors: readonly string[] }
const parsePrintedComments = (out: string): Map<string, PrintedThread> => {
  const marker = "\n--- comments ---\n";
  const idx = out.indexOf(marker);
  assert.ok(idx >= 0, `CLI output has no "--- comments ---" section:\n${out}`);
  const commentsSection = out.slice(idx + marker.length);
  const byHandle = new Map<string, PrintedThread>();
  for (const block of commentsSection.split("\n\n")) {
    const lines = block.split("\n").filter((l) => l.length > 0);
    if (lines.length === 0) continue;
    const head = lines[0]!;
    const handleMatch = /  (\d+\.[A-Za-z0-9_-]+)(?:  |$)/.exec(head);
    if (!handleMatch) continue; // not a thread head (shouldn't happen; be honest if it does)
    const authors: string[] = [];
    for (const line of lines.slice(1)) {
      const m = /^ {4}(?:\[[^\]]+\] )?([^:]+):/.exec(line);
      if (m) authors.push(m[1]!);
    }
    byHandle.set(handleMatch[1]!, { authors });
  }
  return byHandle;
};

test("the CLI printer and readThreads agree: same threads, same turn counts, same bylines", () => {
  const dir = materialize();

  const printed = parsePrintedComments(zettel(dir, ["read", dir, "--comments"]));

  const { baseJson, txns } = readDir(dir);
  const client = new Client("anonymous/read", baseJson, txns);
  const structured = readThreads(client.doc);

  for (const handle of LEGACY_HANDLES) {
    const printedThread = printed.get(handle);
    assert.ok(printedThread, `CLI printed no thread ${handle}:\n${[...printed.keys()].join(", ")}`);
    const thread = structured.find((t) => t.handle === handle);
    assert.ok(thread, `readThreads has no thread ${handle}`);
    assert.equal(
      thread!.replies.length, printedThread!.authors.length,
      `${handle}: turn count disagrees -- readThreads says ${thread!.replies.length}, the CLI printed ${printedThread!.authors.length}`,
    );
    assert.deepEqual(
      thread!.replies.map((r) => r.author), printedThread!.authors,
      `${handle}: bylines disagree, in order`,
    );
  }
});
