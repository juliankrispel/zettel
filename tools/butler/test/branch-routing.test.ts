import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { createButler } from "../src/server.ts";
import type { Thread, Branch } from "../../../packages/marginalia/src/index.ts";
import type { TxnFile } from "../../collab-proto/src/doc-dir.ts";

// Task 8 (reply-branches slice): the butler derives the wake AUDIENCE from branch membership by
// folding the txn envelope alone -- no doc is ever materialized (the watcher's founding rule).
// Pin A: this file NEVER hand-writes an expected seat list -- the expected side of every
// differential replays the accumulated txn files through a real Client and asks
// readThreads + foldBranches + branchMembers (the SAME reading the CLI renders from) who belongs.
// A hand-written list is the third implementation Pin A rules out.
//
// PLAIN `node --test` (this package's own test script, and Step 2/4's verification commands)
// runs with NO loader: it strips TS types but does not rewrite a `.js`-suffixed relative
// specifier to the `.ts` file that actually exists -- exactly the shape marginalia's OWN
// internal imports use (comments.ts imports "./mentions.js"; the package barrel re-exports
// "./layout.js", etc). server.ts never hits this (its one marginalia import, mentions.ts, is
// self-contained -- zero runtime imports of its own). This file's `readThreads` differential
// needs the real reading, carrier and all, so it registers `tsx`'s ESM loader hooks IN-PROCESS
// (no CLI flag, no change to package.json's test script) and reaches every workspace import
// through a dynamic `import()` issued AFTER that registration -- type-only imports above stay
// static since they are erased before resolution is ever attempted.
const { register } = await import("tsx/esm/api");
register();
const { Client } = await import("../../collab-proto/src/client-core.ts");
const { readThreads, foldBranches, branchMembers, mentionedSeats } = await import("../../../packages/marginalia/src/index.ts");
const { parsePositionId } = await import("../../../packages/model/src/ids.ts");
const { importMarkdown } = await import("../../md-import/src/import.ts");
const { registerCommentIsland } = await import("../../../packages/island-comment/src/index.ts");
type ClientInstance = InstanceType<typeof Client>;

registerCommentIsland();

const SEED_BASE_JSON = importMarkdown("Hello world paragraph here.\n", "import/md");

let docDir: string;
let server: Server;
let base: string;

const listen = (srv: Server): Promise<number> =>
  new Promise((res) => srv.listen(0, () => res((srv.address() as AddressInfo).port)));

const nameOf = (dir: string): string => basename(dir, ".zettel");

const startWith = async (): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "butler-branches-"));
  writeFileSync(join(docDir, "base.json"), SEED_BASE_JSON);
  mkdirSync(join(docDir, "txns"), { recursive: true });
  server = createButler(docDir);
  const port = await listen(server);
  base = `http://127.0.0.1:${port}/${nameOf(docDir)}`;
};

// Like `startWith`, but the txn files exist ON DISK BEFORE `createButler` ever runs -- the
// startup-replay path (server.ts's own loop over `listTxnFiles`, which folds `turnOf` the same
// way `offerTxn` does) rather than the live one. Every OTHER scene in this file starts against an
// empty `txns/` and only exercises the live fold; this is the one that proves membership is
// record-derived, not merely accumulated from traffic this process happened to see.
const startWithFiles = async (files: readonly TxnFile[]): Promise<void> => {
  docDir = mkdtempSync(join(tmpdir(), "butler-branches-startup-"));
  writeFileSync(join(docDir, "base.json"), SEED_BASE_JSON);
  const txnsDir = join(docDir, "txns");
  mkdirSync(txnsDir, { recursive: true });
  for (const f of files) {
    const target = join(txnsDir, f.name);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, f.json);
  }
  server = createButler(docDir);
  const port = await listen(server);
  base = `http://127.0.0.1:${port}/${nameOf(docDir)}`;
};

const cleanup = (): void => {
  server?.close();
  if (docDir && existsSync(docDir)) rmSync(docDir, { recursive: true, force: true });
};

const until = async (ok: () => boolean, ms = 1000): Promise<void> => {
  const deadline = Date.now() + ms;
  for (;;) {
    if (ok()) return;
    if (Date.now() > deadline) throw new Error("timed out waiting for condition");
    await new Promise((r) => setTimeout(r, 20));
  }
};
const settle = (): Promise<void> => new Promise((r) => setTimeout(r, 60));

type Audience = "mention" | "branch" | "thread";
interface MentionFrame {
  readonly event: "mention";
  readonly seq: number;
  readonly file: string;
  readonly to: string;
  readonly via: Audience;
  readonly mintingSeat: string | null;
  readonly pointer: {
    readonly kind: string;
    readonly seat: string;
    readonly dir: string;
    readonly turn: string | null;
    readonly threadHandle: string | null;
    readonly wakes: readonly { readonly file: string; readonly from: string | null }[];
  };
}

// A single, unnamed observer connection: `publish()` broadcasts every frame to every open
// socket regardless of `?as=`, so one anonymous reader sees the whole audience for every file.
//
// `working` (Task 10) collects each `event: working` frame's full snapshot array, same shape
// butler.test.ts's own observer already uses for the pre-branches claim roundtrip -- this file
// adds the branch-carrying half of that same roundtrip rather than duplicating a second harness.
const openObserver = async (): Promise<{
  txns: string[]; frames: MentionFrame[]; working: unknown[][]; close: () => void;
}> => {
  const ctrl = new AbortController();
  const res = await fetch(`${base}/events`, { signal: ctrl.signal });
  const txns: string[] = [];
  const frames: MentionFrame[] = [];
  const working: unknown[][] = [];
  const reader = res.body!.getReader();
  void (async () => {
    const dec = new TextDecoder();
    let buf = "";
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return;
        buf += dec.decode(value, { stream: true });
        const parts = buf.split("\n\n");
        buf = parts.pop() ?? "";
        for (const frame of parts) {
          const txnMatch = /^event: txn\ndata: (.*)$/m.exec(frame);
          if (txnMatch) {
            const payload = JSON.parse(txnMatch[1]!) as { file?: unknown };
            if (typeof payload.file === "string") txns.push(payload.file);
          }
          const mentionMatch = /^event: mention\ndata: (.*)$/m.exec(frame);
          if (mentionMatch) frames.push(JSON.parse(mentionMatch[1]!) as MentionFrame);
          const workingMatch = /^event: working\ndata: (.*)$/m.exec(frame);
          if (workingMatch) working.push(JSON.parse(workingMatch[1]!) as unknown[]);
        }
      }
    } catch { /* aborted */ }
  })();
  return { txns, frames, working, close: () => ctrl.abort() };
};

const post = async (file: TxnFile): Promise<void> => {
  const res = await fetch(`${base}/txn?name=${encodeURIComponent(file.name)}`, { method: "POST", body: file.json });
  assert.equal(res.status, 201, `POST ${file.name} failed`);
};

// Every earlier file that touched this thread's path, unioned for its direct mentions -- the
// test-side twin of `subscribe()`'s own fold (server.ts), used ONLY to derive the referenceless
// (thread-wide) arm of the expected audience below.
const subscribersBefore = (
  filesBefore: readonly TxnFile[], threadId: { agent: string; counter: number },
): Set<string> => {
  const out = new Set<string>();
  for (const f of filesBefore) {
    const txn = JSON.parse(f.json) as { ops?: unknown };
    const ops = txn.ops;
    if (!Array.isArray(ops)) continue;
    const touches = ops.some((op) => {
      const path = (op as { path?: unknown } | null)?.path;
      const step = Array.isArray(path) && path.length > 0 ? path[0] : null;
      const islandId = (step as { islandId?: { agent?: unknown; counter?: unknown } } | null)?.islandId;
      return islandId?.agent === threadId.agent && islandId?.counter === threadId.counter;
    });
    if (touches) for (const seat of mentionedSeats(txn)) out.add(seat);
  }
  return out;
};

// THE DIFFERENTIAL'S EXPECTED SIDE (Pin A). Direct mentions come off the new txn's own envelope;
// branch/thread membership comes from replaying the record AS OF this txn through readThreads +
// foldBranches + branchMembers -- never a hand-written seat list. The one fact this helper keeps
// for itself is WHICH reply is new, and even that is read off the reply COUNT (grew by exactly
// one), not asserted from the test's own knowledge of which builder call it just made.
const expectedAudience = (
  filesUpTo: readonly TxnFile[], filesBefore: readonly TxnFile[], newFile: TxnFile,
  minting: string, threadHandle: string,
): Map<string, Audience> => {
  const recipients = new Map<string, Audience>();
  const txn = JSON.parse(newFile.json) as { ops?: unknown };
  for (const seat of mentionedSeats(txn)) recipients.set(seat, "mention");

  const before: Thread | undefined = readThreads(new Client("expected/before", SEED_BASE_JSON, filesBefore).doc, { showDeleted: true })
    .find((t) => t.handle === threadHandle);
  const after: Thread | undefined = readThreads(new Client("expected/after", SEED_BASE_JSON, filesUpTo).doc, { showDeleted: true })
    .find((t) => t.handle === threadHandle);
  // Set difference, NOT "the last array entry": once a reply is retracted, `Thread.replies`'
  // own order no longer tracks insertion order (a dead entry can sort elsewhere), so the newly
  // minted reply is whichever handle `after` has that `before` does not -- still read off the
  // reading, never asserted from which builder call the test happened to make.
  const beforeHandles = new Set((before?.replies ?? []).map((r) => r.handle));
  const newOnes = after !== undefined ? after.replies.filter((r) => !beforeHandles.has(r.handle)) : [];
  const grewByOne = after !== undefined && newOnes.length === 1;

  if (grewByOne && after !== undefined && !after.resolved) {
    const newest = newOnes[0]!;
    if (newest.inReplyTo !== undefined) {
      const branch: Branch | undefined = foldBranches(after).find(
        (b) => b.rootHandle === newest.handle || b.turns.some((t) => t.reply.handle === newest.handle),
      );
      if (branch !== undefined)
        for (const seat of branchMembers(after, branch))
          if (seat !== minting && !recipients.has(seat)) recipients.set(seat, "branch");
    } else {
      for (const seat of subscribersBefore(filesBefore, parsePositionId(threadHandle)))
        if (seat !== minting && !recipients.has(seat)) recipients.set(seat, "thread");
    }
  }
  recipients.delete(minting);
  return recipients;
};

const cmpPair = (a: readonly [string, string], b: readonly [string, string]): number => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

// Waits for the txn's own frame to land, gives any mention frames the same tick to catch up
// (they are published synchronously, right after, by the same offerTxn call), then diffs the
// actual audience against the marginalia-derived expected one. Returns the actual frames so a
// caller can assert shape (B-G8) or pointer fields (B-G9) on top.
const checkAudience = async (
  watcher: { txns: string[]; frames: MentionFrame[] },
  file: TxnFile, filesBefore: readonly TxnFile[], filesAfter: readonly TxnFile[],
  minting: string, threadHandle: string, label: string,
): Promise<MentionFrame[]> => {
  await until(() => watcher.txns.includes(file.name));
  await settle();
  const actual = watcher.frames.filter((f) => f.file === file.name);
  const expected = expectedAudience(filesAfter, filesBefore, file, minting, threadHandle);
  assert.deepEqual(actual.map((f) => [f.to, f.via] as const).sort(cmpPair), [...expected].sort(cmpPair), label);
  return actual;
};

// The reply this Client just minted locally. NOT simply `.replies.at(-1)`: once some earlier
// reply in the thread has been retracted, `Thread.replies`' own order no longer tracks insertion
// order (a dead entry sorts to the end regardless of when it was created) -- filtering to LIVE
// replies first restores insertion order among the ones that still have it.
const latestReplyHandle = (c: ClientInstance, threadHandle: string): string => {
  const live = readThreads(c.doc, { showDeleted: true }).find((t) => t.handle === threadHandle)!.replies.filter((r) => !r.deleted);
  return live.at(-1)!.handle;
};

test("B-G6/B-G7/B-G8/B-G9/B-G10: branch-derived audience is differential-gated end to end", async (t) => {
  t.after(cleanup);
  await startWith();
  const watcher = await openObserver();
  t.after(watcher.close);

  let files: TxnFile[] = [];

  // --- comment: mints no turn (island-file + a top-level anchor mark, no reply marker) -------
  const c0 = new Client("julian", SEED_BASE_JSON, files);
  const { file: commentFile, handle: H } = c0.comment(0, 5, "test", 1000);
  {
    const before = files;
    files = [...files, commentFile];
    await post(commentFile);
    await checkAudience(watcher, commentFile, before, files, "julian", H, "comment mints no turn: no frames");
  }

  // --- B-G6/B-G10 fixture, Pin B: julian roots the thread, mentions cc/codex AND
  // watcher/never-spoke -- a REFERENCELESS turn, so audience = direct mentions only (thread
  // subscribers are still empty at this point). -----------------------------------------------
  const c1 = new Client("julian", SEED_BASE_JSON, files);
  const rootFile = c1.replyMarkdown(H, "Rooting the thread. @cc/codex @watcher/never-spoke", "test", 1001, ["cc/codex", "watcher/never-spoke"]);
  const R = latestReplyHandle(c1, H);
  let rootFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, rootFile];
    await post(rootFile);
    rootFrames = await checkAudience(watcher, rootFile, before, files, "julian", H, "root turn: direct mentions only");
  }
  assert.deepEqual(new Set(rootFrames.map((f) => f.to)), new Set(["cc/codex", "watcher/never-spoke"]));
  // B-G9: the pointer names the summoning turn and its thread, even for a referenceless turn.
  for (const f of rootFrames) {
    assert.equal(f.pointer.turn, R, "B-G9: pointer.turn names the root turn that woke this frame");
    assert.equal(f.pointer.threadHandle, H, "B-G9: pointer.threadHandle names the thread");
  }

  // --- B-G6/Pin B: cc/codex answers into the branch (replyTo=R) -- a REFERENCED turn. Audience
  // = branch members (julian) minus self; watcher/never-spoke is mention-granted but never
  // spoke in this branch, so Pin B's chosen silencing must exclude it. --------------------------
  const c2 = new Client("cc/codex", SEED_BASE_JSON, files);
  const codexFile = c2.replyMarkdown(H, "I'll take this.", "test", 1002, [], R);
  const codexReply = latestReplyHandle(c2, H);
  let codexFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, codexFile];
    await post(codexFile);
    codexFrames = await checkAudience(watcher, codexFile, before, files, "cc/codex", H, "branch turn 1: julian only, via branch");
  }
  assert.deepEqual(codexFrames.map((f) => f.to).sort(), ["julian"]);
  assert.ok(!codexFrames.some((f) => f.to === "watcher/never-spoke"), "Pin B: never-spoke absent from a referenced turn");
  // B-G8: an agent-minted branch turn's frame carries mintingSeat and via="branch" verbatim.
  assert.equal(codexFrames[0]!.mintingSeat, "cc/codex");
  assert.equal(codexFrames[0]!.via, "branch");
  // B-G9: for the branch scene the pointer names the ACTUAL turn that woke -- cc/codex's own new
  // reply, not the root it replied to.
  assert.equal(codexFrames[0]!.pointer.turn, codexReply);
  assert.equal(codexFrames[0]!.pointer.threadHandle, H);

  // --- B-G6/Pin B: nik replies into the same branch -- membership now includes cc/codex too. --
  const c3 = new Client("nik", SEED_BASE_JSON, files);
  const nikFile = c3.replyMarkdown(H, "Also on it.", "test", 1003, [], R);
  let nikFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, nikFile];
    await post(nikFile);
    nikFrames = await checkAudience(watcher, nikFile, before, files, "nik", H, "branch turn 2: julian + cc/codex, via branch");
  }
  assert.deepEqual(nikFrames.map((f) => f.to).sort(), ["cc/codex", "julian"]);
  assert.ok(!nikFrames.some((f) => f.to === "watcher/never-spoke"), "Pin B: never-spoke absent from a referenced turn");

  // --- a turn this scene will retract: cc/scribe joins the branch. ----------------------------
  const c4 = new Client("cc/scribe", SEED_BASE_JSON, files);
  const scribeFile = c4.replyMarkdown(H, "Standing by.", "test", 1004, [], R);
  const scribeReply = latestReplyHandle(c4, H);
  {
    const before = files;
    files = [...files, scribeFile];
    await post(scribeFile);
    await checkAudience(watcher, scribeFile, before, files, "cc/scribe", H, "branch turn 3: julian + cc/codex + nik, via branch");
  }

  // --- the retraction itself mints no turn (a pure delete: deleteIds, no insert.content). -----
  const c5 = new Client("julian", SEED_BASE_JSON, files);
  const retractFile = c5.retractReply(H, scribeReply, "test", 1005);
  {
    const before = files;
    files = [...files, retractFile];
    await post(retractFile);
    await checkAudience(watcher, retractFile, before, files, "julian", H, "retraction mints no turn: no frames");
  }

  // --- Q3/mutation-proof-(a) target: a branch turn AFTER the retraction must exclude cc/scribe,
  // a dead turn, from membership -- live turns only. -------------------------------------------
  const c6 = new Client("cc/codex", SEED_BASE_JSON, files);
  const postRetractFile = c6.replyMarkdown(H, "Following up post-retraction.", "test", 1006, [], R);
  let postRetractFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, postRetractFile];
    await post(postRetractFile);
    postRetractFrames = await checkAudience(watcher, postRetractFile, before, files, "cc/codex", H, "branch turn after retraction: cc/scribe excluded (dead)");
  }
  assert.deepEqual(postRetractFrames.map((f) => f.to).sort(), ["julian", "nik"]);
  assert.ok(!postRetractFrames.some((f) => f.to === "cc/scribe"), "a retracted turn's author is not a member");

  // --- B-G6/Pin B/B-G10: a SECOND referenceless turn rides thread-wide routing, and NOW reaches
  // watcher/never-spoke, mention-granted back on the root turn and never silenced for a
  // referenceless turn. ---------------------------------------------------------------------
  const c7 = new Client("nik", SEED_BASE_JSON, files);
  const secondRootFile = c7.replyMarkdown(H, "A fresh top-level thought.", "test", 1007, []);
  const R2 = latestReplyHandle(c7, H);
  let secondRootFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, secondRootFile];
    await post(secondRootFile);
    secondRootFrames = await checkAudience(watcher, secondRootFile, before, files, "nik", H, "referenceless turn 2: thread-wide, never-spoke now included");
  }
  assert.deepEqual(secondRootFrames.map((f) => f.to).sort(), ["cc/codex", "watcher/never-spoke"]);
  assert.ok(secondRootFrames.every((f) => f.via === "thread"), "B-G10: a referenceless turn routes via=\"thread\"");
  for (const f of secondRootFrames) assert.equal(f.pointer.turn, R2, "B-G9: pointer.turn names this referenceless turn");

  // --- B-G7 (half 1): resolve mints no turn either. -------------------------------------------
  const c8 = new Client("julian", SEED_BASE_JSON, files);
  const resolveFile = c8.resolve(H, "test", 1008);
  {
    const before = files;
    files = [...files, resolveFile];
    await post(resolveFile);
    await checkAudience(watcher, resolveFile, before, files, "julian", H, "resolve mints no turn: no frames");
  }

  // --- B-G7 (half 1, continued): a branch turn on a RESOLVED thread names mentionedSeats only --
  // branch membership does not reach julian, even though the branch (rooted at R) still holds
  // him as a live member; a resolved thread has no standing addresses (spec §3.5).
  const c9 = new Client("cc/codex", SEED_BASE_JSON, files);
  const resolvedReplyFile = c9.replyMarkdown(H, "Still following up. @nik", "test", 1009, ["nik"], R);
  let resolvedFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, resolvedReplyFile];
    await post(resolvedReplyFile);
    resolvedFrames = await checkAudience(watcher, resolvedReplyFile, before, files, "cc/codex", H, "resolved thread: mentionedSeats only");
  }
  assert.deepEqual(resolvedFrames.map((f) => f.to), ["nik"]);
  assert.equal(resolvedFrames[0]!.via, "mention");
  assert.ok(!resolvedFrames.some((f) => f.to === "julian"), "B-G7: a resolved thread reaches no branch members");

  // --- B-G7 (half 2): reopen mints no turn. ---------------------------------------------------
  const c10 = new Client("julian", SEED_BASE_JSON, files);
  const reopenFile = c10.reopen(H, "test", 1010);
  {
    const before = files;
    files = [...files, reopenFile];
    await post(reopenFile);
    await checkAudience(watcher, reopenFile, before, files, "julian", H, "reopen mints no turn: no frames");
  }

  // --- B-G7 (half 2, continued): membership frames return once the thread is reopened. --------
  const c11 = new Client("cc/codex", SEED_BASE_JSON, files);
  const reopenedReplyFile = c11.replyMarkdown(H, "Reopened, following up again.", "test", 1011, [], R);
  let reopenedFrames: MentionFrame[];
  {
    const before = files;
    files = [...files, reopenedReplyFile];
    await post(reopenedReplyFile);
    reopenedFrames = await checkAudience(watcher, reopenedReplyFile, before, files, "cc/codex", H, "post-reopen: branch membership returns");
  }
  assert.deepEqual(reopenedFrames.map((f) => f.to).sort(), ["julian", "nik"]);
  assert.ok(reopenedFrames.every((f) => f.via === "branch"), "B-G7: membership frames are via=\"branch\" again after reopen");
});

test("startup replay folds branch membership from the record, not from live traffic seen this process", async (t) => {
  t.after(cleanup);

  // Build a branch-shaped record as FILES ON DISK, before any butler exists to see them live:
  // a thread, a referenceless root, two referenced branch turns from distinct seats, and a third
  // branch turn that gets retracted (liveness folding, not just membership, must survive
  // restart). None of these are ever POSTed -- there is no server yet.
  let preFiles: TxnFile[] = [];
  const cComment = new Client("julian", SEED_BASE_JSON, preFiles);
  const { file: commentFile, handle: H } = cComment.comment(0, 5, "test", 2000);
  preFiles = [...preFiles, commentFile];

  const cRoot = new Client("julian", SEED_BASE_JSON, preFiles);
  const rootFile = cRoot.replyMarkdown(H, "Pre-existing root, written to disk before startup.", "test", 2001, []);
  const R = latestReplyHandle(cRoot, H);
  preFiles = [...preFiles, rootFile];

  const cCodex = new Client("cc/codex", SEED_BASE_JSON, preFiles);
  const codexFile = cCodex.replyMarkdown(H, "Pre-existing branch reply.", "test", 2002, [], R);
  preFiles = [...preFiles, codexFile];

  const cNik = new Client("nik", SEED_BASE_JSON, preFiles);
  const nikFile = cNik.replyMarkdown(H, "Also pre-existing.", "test", 2003, [], R);
  preFiles = [...preFiles, nikFile];

  const cScribe = new Client("cc/scribe", SEED_BASE_JSON, preFiles);
  const scribeFile = cScribe.replyMarkdown(H, "Pre-existing, soon retracted.", "test", 2004, [], R);
  const scribeReply = latestReplyHandle(cScribe, H);
  preFiles = [...preFiles, scribeFile];

  const cRetract = new Client("julian", SEED_BASE_JSON, preFiles);
  const retractFile = cRetract.retractReply(H, scribeReply, "test", 2005);
  preFiles = [...preFiles, retractFile];

  // NOW start the butler against the populated directory -- this is the moment the startup
  // replay loop (server.ts, beside `mkdirSync(txnsDir, ...)`) has to fold every one of the six
  // files above through `turnOf` for membership to exist when the live txn below arrives.
  await startWithFiles(preFiles);
  const watcher = await openObserver();
  t.after(watcher.close);

  // ONE more branch turn, live, from a seat that authored none of the pre-existing traffic --
  // if membership were only ever accumulated from txns this process watched arrive, `cc/late`
  // would see nobody (no live-path event ever recorded R/B1/B2/B3's authors or cc/scribe's
  // retraction), and Pin A's differential would still expect the real branch.
  const cLate = new Client("cc/late", SEED_BASE_JSON, preFiles);
  const liveFile = cLate.replyMarkdown(H, "Arriving after restart.", "test", 2006, [], R);
  const before = preFiles;
  const after = [...preFiles, liveFile];
  await post(liveFile);
  const frames = await checkAudience(
    watcher, liveFile, before, after, "cc/late", H,
    "startup replay: membership derived from the pre-existing record, not accumulated live",
  );
  assert.deepEqual(frames.map((f) => f.to).sort(), ["cc/codex", "julian", "nik"]);
  assert.ok(frames.every((f) => f.via === "branch"), "membership frames are via=\"branch\"");
  assert.ok(!frames.some((f) => f.to === "cc/scribe"), "the retracted pre-existing turn's author stays excluded (liveness also survives restart)");
});

// THE SCENE THE ORIGINAL B-G6 FIXTURE HAD NO ARM FOR (final whole-branch review, Finding 1):
// a reply whose target is ITSELF RETRACTED. Spec §4 blesses it in so many words ("answering a
// turn that was (or is being concurrently) retracted is a legitimate state"), `isReplyBoundaryEver`
// accepts a tombstoned boundary by design, and `answer` defaults `replyTo` to the summoning turn --
// so this is plain builder traffic, not a hostile shape. Every other scene in this file replies to
// a LIVE target, which is exactly why the two folds' divergence on this one traffic pattern was
// invisible: the butler keeps a retracted turn's parent link (`live: false`, entry survives) and
// walks THROUGH it to the true root, while marginalia's per-reply reference read was offset-based
// and went blind on a tombstoned marker -- the retracted turn's own reference vanished from the
// reading, so the fold rooted the new turn AT the retracted target and derived a branch of one.
//
// This scene is the differential that says so, in the file that is allowed to say it (Pin A: the
// expected side is marginalia's own reading, never a hand-written seat list).
test("B-G6: a reply targeting a RETRACTED turn routes to the true branch -- both folds agree", async (t) => {
  t.after(cleanup);
  await startWith();
  const watcher = await openObserver();
  t.after(watcher.close);

  let files: TxnFile[] = [];
  const c0 = new Client("julian", SEED_BASE_JSON, files);
  const { file: commentFile, handle: H } = c0.comment(0, 5, "test", 3000);
  files = [...files, commentFile];
  await post(commentFile);

  // The branch: julian roots it, cc/codex answers into it, nik answers into it.
  const c1 = new Client("julian", SEED_BASE_JSON, files);
  const rootFile = c1.replyMarkdown(H, "Rooting the branch.", "test", 3001, []);
  const R = latestReplyHandle(c1, H);
  files = [...files, rootFile];
  await post(rootFile);

  const c2 = new Client("cc/codex", SEED_BASE_JSON, files);
  const codexFile = c2.replyMarkdown(H, "Branch turn from codex.", "test", 3002, [], R);
  files = [...files, codexFile];
  await post(codexFile);

  const c3 = new Client("nik", SEED_BASE_JSON, files);
  const nikFile = c3.replyMarkdown(H, "Branch turn from nik -- this one gets retracted.", "test", 3003, [], R);
  const N = latestReplyHandle(c3, H);
  files = [...files, nikFile];
  await post(nikFile);

  // nik retracts his own turn. The turn is now a tombstone with a live reference to R.
  const c4 = new Client("nik", SEED_BASE_JSON, files);
  const retractFile = c4.retractReply(H, N, "test", 3004);
  files = [...files, retractFile];
  await post(retractFile);
  await until(() => watcher.txns.includes(retractFile.name));
  await settle();

  // THE TURN UNDER TEST: cc/late answers the RETRACTED turn (`answer`'s own default shape when
  // the summoning turn has since been retracted). Its chain is late -> N -> R, so its branch is
  // R's, whose LIVE members are julian and cc/codex (nik's only turn in the branch is dead --
  // Q3's live-turns-only rule), minus cc/late itself.
  const c5 = new Client("cc/late", SEED_BASE_JSON, files);
  const lateFile = c5.replyMarkdown(H, "Answering the retracted turn.", "test", 3005, [], N);
  const before = files;
  files = [...files, lateFile];
  await post(lateFile);
  const frames = await checkAudience(
    watcher, lateFile, before, files, "cc/late", H,
    "reply to a retracted target: reference survives the tombstone, branch roots at R",
  );
  assert.deepEqual(frames.map((f) => f.to).sort(), ["cc/codex", "julian"]);
  assert.ok(frames.every((f) => f.via === "branch"), "a referenced turn routes via=\"branch\"");
  assert.ok(!frames.some((f) => f.to === "nik"), "the retracted turn's author is not a standing address");
});

// FINDING 2 (final whole-branch review): a turn whose MINTING SEAT is unrecoverable must leave no
// membership trace. `turnOf` used to store `author: mintingSeat ?? ""`, so such a turn became a
// member named by the empty string and the next turn in its branch published a mention frame
// addressed `to: ""` -- a wake for nobody, reported as a delivery. No builder can produce this
// (every `tx()` envelope carries `agent`), but `/txn` accepts any bytes by design -- that is what
// a dumb relay is -- so the shape is one hand-edit away, which is exactly why the fold refuses it
// rather than trusting its input. NOT differential-gated: the two folds attribute authorship from
// different places by design (the butler reads the txn ENVELOPE's seat, marginalia reads the
// POSITION IDS in the doc), so an envelope stripped of its agent is precisely where they are
// supposed to disagree. The assertion is therefore the direct one: no frame is ever addressed to
// the empty string.
test("a turn with no recoverable minting seat is not recorded -- no wake is ever addressed to \"\"", async (t) => {
  t.after(cleanup);
  await startWith();
  const watcher = await openObserver();
  t.after(watcher.close);

  let files: TxnFile[] = [];
  const c0 = new Client("julian", SEED_BASE_JSON, files);
  const { file: commentFile, handle: H } = c0.comment(0, 5, "test", 4000);
  files = [...files, commentFile];
  await post(commentFile);

  const c1 = new Client("julian", SEED_BASE_JSON, files);
  const rootFile = c1.replyMarkdown(H, "Rooting the branch.", "test", 4001, []);
  const R = latestReplyHandle(c1, H);
  files = [...files, rootFile];
  await post(rootFile);

  // A REAL branch turn, then its envelope's `agent` removed: turn-shaped in every way the fold
  // reads (a splice minting a reply marker, an in-reply-to mark op naming R, under this thread's
  // path), with nothing left to attribute it to.
  const cGhost = new Client("cc/ghost", SEED_BASE_JSON, files);
  const ghostFile = cGhost.replyMarkdown(H, "A turn nobody signed.", "test", 4002, [], R);
  const stripped = JSON.parse(ghostFile.json) as Record<string, unknown>;
  assert.equal(typeof stripped["agent"], "string", "the builder's envelope really does carry a seat to strip");
  delete stripped["agent"];
  const ghostAnon: TxnFile = { name: ghostFile.name, json: JSON.stringify(stripped) };
  await post(ghostAnon);
  await until(() => watcher.txns.includes(ghostAnon.name));
  await settle();

  // A later turn in the SAME branch is where the empty seat used to surface, as a member. Built
  // from the history WITHOUT the stripped file on purpose: `Client`'s own replay refuses an
  // envelope missing `agent` outright (txn-io: "envelope missing string `agent`"), which is a
  // second, independent reason no builder can ever mint this shape -- and a reason the scene has
  // to route around, since the butler's fold is deliberately more permissive than the client's.
  const c2 = new Client("cc/codex", SEED_BASE_JSON, files);
  const codexFile = c2.replyMarkdown(H, "Following the unsigned turn.", "test", 4003, [], R);
  await post(codexFile);
  await until(() => watcher.txns.includes(codexFile.name));
  await settle();

  const frames = watcher.frames.filter((f) => f.file === codexFile.name);
  assert.ok(!frames.some((f) => f.to === ""), "no frame is addressed to the empty string");
  assert.deepEqual(frames.map((f) => f.to).sort(), ["julian"], "membership names only turns the fold could attribute");
  assert.ok(!watcher.frames.some((f) => f.to === ""), "and none was published for any earlier file either");
});

// Task 10 (reply-branches slice): `/working`'s `branch` field is advisory placement for the
// pane's spinner, never something the butler routes on -- so this pair only has to prove the
// broadcast carries whatever the CLI sent, verbatim, in both directions: present and (the
// compat arm an older CLI still exercises) entirely absent.
test("POST /working with branch: the broadcast claim carries it verbatim", async (t) => {
  t.after(cleanup);
  await startWith();
  const watcher = await openObserver();
  t.after(watcher.close);

  const claim = await fetch(`${base}/working`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "cc/codex", thread: "julian.0", file: "cc/codex.0.json", branch: "julian.1" }),
  });
  assert.equal(claim.status, 200);

  await until(() => watcher.working.some((w) => w.length === 1));
  const latest = watcher.working.at(-1) as { seat: string; thread: string; file: string; branch?: string }[];
  assert.equal(latest.length, 1);
  assert.equal(latest[0]!.seat, "cc/codex");
  assert.equal(latest[0]!.thread, "julian.0");
  assert.equal(latest[0]!.file, "cc/codex.0.json");
  assert.equal(latest[0]!.branch, "julian.1", "branch travels through the broadcast unchanged");
});

test("POST /working without branch: the claim still roundtrips (older-CLI compat)", async (t) => {
  t.after(cleanup);
  await startWith();
  const watcher = await openObserver();
  t.after(watcher.close);

  const claim = await fetch(`${base}/working`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat: "cc/codex", thread: "julian.0", file: "cc/codex.0.json" }),
  });
  assert.equal(claim.status, 200);

  await until(() => watcher.working.some((w) => w.length === 1));
  const latest = watcher.working.at(-1) as { seat: string; thread: string; file: string; branch?: string }[];
  assert.equal(latest.length, 1);
  assert.equal(latest[0]!.seat, "cc/codex");
  assert.equal("branch" in latest[0]!, false, "an omitted branch stays omitted -- never a null or empty-string stand-in");
});
