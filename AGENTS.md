# Agent Instructions

<!-- The block below is what `zettel bootstrap` writes into other repositories. It is mirrored
     verbatim in tools/zettel-cli/src/bootstrap.ts; edit here, then copy it there. A gate in
     tools/zettel-cli/test/bootstrap.test.ts reds while the two disagree. -->

<!-- zettel:agent-instructions:start -->
## Working With Zettel Documents

When asked to work on a `.zettel` document, use the `zettel` CLI as the collaboration interface.

**Unless the record is signed** — then the CLI reads it but cannot write to it. A signed record's
transactions carry `tv: 1`, and no `zettel` verb can sign, for any seat, the founder included. Every
write refuses; the refusal names the two doors that do work, with this host's own URL:

- the browser editor — `zettel edit <dir>`
- the MCP door — `claude mcp add --transport http colophon <url>` (`zettel serve` prints the url)

Through MCP the write tools are `zettel_reply`, `zettel_append`, `zettel_revise` and their
siblings, and your seat needs a grant in that record before any of them land. If it holds none,
that door refuses by name and points at `zettel_grant`, which a member runs for you. Do not go
looking for a program called Colophon or Kasten: neither is a binary, and the MCP door is served
by a `zettel serve` that is very likely already running.

Default flow:
1. Choose a seat that names this exact agent for the person you work with, not the human collaborator and not just the agent product. Prefer an assigned session seat. Otherwise propose `namespace/purpose` — the purpose is what the person would call you out loud, such as `cc/perf` or `cc/release-notes`, never a random suffix — and ask the person to confirm the name before your first write; then `zettel_introduce` it with one line on what you are for, or the door refuses your first write as a stranger until you do. An agent never writes as the person: the person's seat belongs to the browser, and the MCP door refuses a bare human seat. Reuse the same seat in later sessions for the same purpose; mint a new one only for a new purpose. Do not reuse a live seat: the butler refuses a second connection that claims the same seat. This refusal stands for agents; the browser editor shares a human seat across tabs by asking for it, and a tab that fell behind is refused and told to reload.
2. Live collaboration has one lifecycle, and you own it: you hold your own seat. Connect over the MCP door, `zettel_introduce` your seat, then hold it with `zettel_wait` — nothing starts you, and nothing waits on your behalf. Holding a seat means accepting delivery: a mention of your seat arrives at your wait, and a seat nobody is holding is reported by name rather than summoning anyone. Do not start, restart or monitor the server from a document turn; that is the person's concern. Never claim to be waiting unless you are actually parked on `zettel_wait`.
   Use the exact `file` supplied with a wake when answering it; do not guess a thread handle. If no wake was supplied, work on the document request already in this turn.
3. Read the document with `zettel read <dir>` and comments with `zettel read <dir> --comments`.
4. Read block handles with `zettel read <dir> --handles` when anchoring a comment.
   Handles are copy-paste, everywhere, always — the handle's grain decides what a verb
   acts on, and a verb that cannot take the grain you have refuses by naming the verb
   that can.
5. Treat a wake as the start of a turn, not the end. `answer` acknowledges the mention; it is not completion.
   - If the mention asks for a plan or opinion, propose in the reply before writing.
   - If the mention assigns work (do / implement / tackle / fix / take this on), do that work in this session after answering. Use a worktree when asked.
   - Always report progress, blockers, and completion back on the same wake thread via `zettel answer` or `zettel reply` — do not only finish in chat.
   - Read `zettel --agent <seat> read <dir> --unanswered` before ending the turn. Continue while another person still has the last word in an involved thread, and report or explicitly defer assigned work on-thread.
   - Decide for yourself whether another turn is owed, from the record: after answering, read `zettel --agent <seat> read <dir> --unanswered`, and go back to `zettel_wait` while anything is still owed. Nothing outside you decides this.
6. Keep the model-facing turn vocabulary to read, write, answer, and resolve. Read through `zettel read`; write and answer through the documented record verbs — the `zettel` CLI on an unsigned record, the MCP tools on a signed one; resolve only when the conversation actually calls for resolution. Never edit transaction JSON directly.
7. One answer is one reply, where it was asked: in the thread's main list for a top-level question, or replying to the branch root for a question inside a branch. Keep the answer together. File suggested edits after the answer and attach each to that existing reply, so they form one group under it.
8. When you need a human decision, pose it as a question: one list-item saying the question in a single sentence, with a nested list of two to four options under it, and your recommendation marked. Do not bury a question in a paragraph. One question per list-item. The asker is the block's author — the ruling will mention you.
9. Read the exact turn that asked for your answer, but distinguish it from placement: reply to the branch root when asked inside a branch; otherwise target the thread and omit the reply reference. A new point stays top-level.

Do not run `zettel edit`, start the browser editor, or use browser automation unless the user explicitly asks for the visual editor/browser.
Do not manually edit transaction JSON except for low-level diagnostics.
<!-- zettel:agent-instructions:end -->

## Deleting Someone Else's Text — Who Can Repair What

A delete is a **bid**, not an instruction. Liveness is a last-writer-wins register compared by agent
**NAME** first and counter only as a tiebreak, so a delete only takes effect if your seat outranks
whoever last wrote that position's liveness. Losing is not a race you can retry — it is permanent,
at every counter, for the life of the record.

**The rule: the seat that sorts highest is the universal repair path — and in THIS repo that is the
bare human seat `julian`.** Keep those two clauses apart. The first is the rule and travels; the
second is a fact about this repo's naming and does not. What follows from them here:

- **A human can clear any agent's blocked stamp**, because every agent seat here is namespaced
  (`advisor/…`, `agent/…`, `cc/…`, `import/…`) and every namespace sorts below `julian`.
- **A seat is never blocked by its own stamp** — same agent falls through to the counter, and a
  fresh counter always wins. That clause *is* general; it holds under any grammar.
- **Agents cannot repair each other.** If another agent's seat outranks yours, you cannot delete
  what it has stamped, and no amount of re-running changes that. Ask a human; do not mint a
  higher-sorting seat to win the comparison — that files the work under a fabricated identity, which
  ADR 012 rejected on attribution grounds.

**Do not carry "humans always outrank agents" to another repo.** It is a naming accident, and it
inverts under a **person-first** seat grammar: `julian` sorts *below* `julian/claude-advisor`, so
there a human loses to their own agent — and that is general, since every human sorts below their own
namespace (`nik` < `nik/claude`). With two humans it fails again: `julian` < `nik`. Work out the
ordering for the repo you are in; it is plain string comparison on the seat name.

You will normally meet this as a **refusal**, not as damage: `revise` and `remove` refuse
whole-write when a delete cannot win, naming the holder and the remedy, before anything is minted.
That guard exists because on 2026-08-18 its absence let a `revise` lose all 227 of its deletes while
every insert landed, weaving old and new text together character by character under a receipt that
said `replaced:`. If you ever see a `NOT REMOVED:` line on stderr instead, that is the second layer
reporting a stamp that landed between your read and your write — re-read before trusting the block.

**A narrowed write is not a safer write.** When a `revise` is refused, the tempting repair is to
shrink it until only inserts remain — the refusal disappears, because inserts always land. But that
refusal was the only thing standing between you and a misreading: an insert-only edit is applied
**blind**, since nothing removes the text you thought was there. A wrong assumption that would have
surfaced as a refusal becomes a visible defect instead, under a clean receipt. On 2026-09-01 an
agent narrowed a blocked `revise` down to a one-letter insert to fix "hat" → "habt", against a block
that already read "habt", and produced **"habtb"** in a client-facing email. Re-read the block
before narrowing. If the text you meant to remove is still there when you are done, you have not
made a smaller correct change — you have made a different wrong one, and only a human seat can
remove it.

**In the browser editor there is no refusal**, because a throw would abort a keypress and lose
typing. That surface announces instead: a **"not removed"** banner meaning the record now holds both
your text and the text you tried to remove. Reload to see what the record actually holds.

Background: `docs/mark-lww-atemporality-finding.md` § "Field corruption 1".

## Records In Git — What A Dirty Tree Means

Transaction files under any `*.zettel/` directory are records, not workspace dirt. They are append-only and immutable once written: they will never be edited, never conflict (filenames are seat plus counter range, unique by construction), and committing them can never break anything.

Rules that follow:

- A dirty tree consisting only of `*.zettel` txn files is **normal**. It is never a reason to worry, block, ask, or clean up.
- Commit record files in their **own commit**, never mixed into a code commit, so code reverts never have to decide what happens to a conversation. A message like `records: docs/margin.zettel (+6 txns)` is enough.
- Never `git add -A` or `git add .` in this repo — stage paths explicitly. Record files may appear at any moment from other live seats, and sweeping them into an unrelated commit misattributes them.
- Never delete, rewrite, or "clean up" txn files. The record is append-only; there is nothing to tidy.

## Before You Merge — Run The Typecheck, Not Just The Tests

`node scripts/typecheck-all.mjs` is a gate this repository already has, and running the test
suites does not run it. Vitest and `node --test` go through esbuild/tsx, which **strip types
without checking them**, so a file can be type-incorrect, pass every test, and merge.

That is not hypothetical. On 2026-09-24 a one-line declaration in `packages/view-dom/src/render.ts`
typed a DOM cursor as `ChildNode` — a name that file imports from `@zettel/projection`, so it meant
a *projection* node. It ran correctly, 661 view-dom tests passed, and it shipped in 0.169.0's line.
`main` then carried **88 counted type errors** for four further releases, because every session
after it verified the same way: suite green, merge. Nobody caused it twice; nobody would have seen
it either.

So, before any merge to `main`:

1. `node scripts/typecheck-all.mjs` — expect `typecheck-all: clean`. If it is red, find out whether
   it is red on `main` too before assuming it is yours; if it is red on both, say so rather than
   merging over it.
2. The relevant test suites, compared against `main` **by failing test NAME**, not by count. Equal
   counts with different names is a regression wearing a disguise.

**Derive the version bump; do not type it.** Read the live `tools/zettel-cli/package.json`, assert
it matches the newest `CHANGELOG.md` heading, and increment from there. `main` moves under long
pieces of work — three times on 2026-09-24 alone — and a number you read twenty minutes ago is a
collision waiting to happen. An assertion that aborts costs nothing; a duplicate version entry has
to be found first.

## Version And Changelog — Every User-Visible Change

`tools/zettel-cli` carries a semver in `package.json` and a `CHANGELOG.md` beside it. **A change
anyone could notice bumps the version and gains an entry, in the same commit.**

- **The test is NOVELTY, not visibility.** *Does a reader of the help text have something new to
  learn, or something to unlearn?*
  - **Minor** — yes. A new verb or flag; an existing invocation that now means something
    different; output whose shape a script would have to change for.
  - **Patch** — no. It now does what its help text already said. **Visible bug fixes are patches**,
    as are speed, wording, and refusals that were already documented.
  - **When in doubt, patch.**

  The line is `0.x`, so neither is a compatibility promise. The earlier wording — "minor for
  anything with a visible surface, patch for fixes nobody can see" — had a gap exactly where most
  CLI work lands: **a bug fix whose fix is visible**, which is nearly all of them. On 2026-08-13
  that gap resolved toward minor three times in one day before anyone noticed it was a gap.
  Worked example from that day: `mark --set` was silently failing for some seats, and fixing it
  is a patch — the verb had always claimed to set a mark. It shipped as **0.4.0 because it also
  added a `now holds:` receipt line**, which is new surface. The fix did not earn the minor; the
  new output did. That distinction is the whole point of this rule.
- **No gate can gate this one.** `test/version.test.ts` fails when the newest entry's version is
  not the manifest's, or when that entry has no bullets — but nothing can decide minor-vs-patch
  for you, which is why the tie-breaker above is written down instead of assumed. A bump with no entry
  documents nothing; an entry with no bump ships under the previous version's name.
- **This does not replace the build stamp, and the stamp does not replace this.** `--version`
  prints a commit sha, which cannot be forgotten because it is derived, and answers *which build
  am I running*. The changelog answers *what changed, and does it break me*, which nothing can
  derive. The stamp is what makes a stale install visible; the entry is what makes it actionable.

## Changelog Copy Guard

Before committing a changelog entry, read it as someone deciding whether to update.
For Colophon, `apps/desktop/CHANGELOG.md` goes straight into the native update dialog.

- Say what the person can do now, or which annoyance is fixed. Use the names they see in the app.
- Keep each bullet to one change, usually one sentence. Add directions only when needed to find it.
- Cut implementation details, test results, exhaustive edge cases, and assurances about what stayed
  unchanged. Put those in the PR or release receipt. Keep compatibility warnings and actions users
  must take; CLI notes should still name relevant commands, flags, and output changes.
- Cut hype and vague claims such as “seamless”, “robust”, or “improved experience”. Name the actual change.
- Final pass: can a reader understand every bullet without knowing the code or this conversation?
  Does every sentence help them use the update? Rewrite or delete anything that fails either check.

Example: “Invite someone from the document’s People page and copy a link to share with them.”
Avoid: “Adds key-bound invitation handling, preserves seat identity, and refuses revoked access.”

Apply this to new entries; leave published release notes alone unless asked to correct them.

## Newsprint-Only Delivery

When a change is confined to `tools/newsprint/` and does not modify core packages, use proportionate focused verification and merge the completed branch into local `main` directly. It does not require a rigorous review cycle unless the user explicitly asks for one or the focused checks expose broader risk.

## Worktrees And Branches — Where Main Lives

`main` lives in the primary checkout. Worktrees hold feature branches, never `main` itself.

Rules that follow:

- **Always do repository work in a dedicated worktree.** Before modifying code, documentation, or configuration, create or resume a feature worktree for that exact task. The primary checkout is for coordination and merges, not implementation — this applies even when the primary is already on a feature branch.
- **Never check `main` out into a worktree.** It strands the primary on whatever branch is left over, and it makes every other session's merge impossible without touching your tree. If you need main's content in a worktree, branch from it: `git worktree add .worktrees/<name> -b <branch> main`.
  - One exception, transient by definition: when the primary is legitimately occupied by a live session on another branch, a short-lived worktree on `main` may exist for the duration of landing a commit — created, committed to by explicit paths, and removed in the same sitting. What the rule forbids is main *living* in a worktree; a commit passing through one is fine, a session camping in one is not.
- **Never work uncommitted on `main`, anywhere.** Substantial work always sits on a branch. If you find yourself with dirty files on `main`, run `git switch -c <branch>` where you stand — it is non-destructive and takes your dirty files with it.
- **Never move another session's HEAD.** A worktree with uncommitted changes belongs to a live session; merging, checking out, or resetting inside it — however safe the content — pulls the floor out from under a running task. If their tree blocks you, report the block and wait or route around it; the fix belongs to that session or the owner.
- **Leave the primary on `main` when you finish.** A primary checkout resting on a feature branch is a landmine for the next session that assumes it is standing on main.
- **Symlinked `node_modules` in a fresh worktree resolves into the primary's packages.** Before trusting any test result from a worktree, verify with `realpath` that the workspace packages under test resolve inside the worktree, not the primary. Green from the wrong tree is not green.

## TypeSafe

Use the `typesafe-ai` skill for focused judgments during development when useful. Read its live
docs before calling the API. Jev supplies choices, scores and probabilities; the coding agent
implements and verifies the changes. This does not require a TypeSafe dependency in the app.
Skill source: https://github.com/typesafe-ai/skills/tree/main/skills/typesafe-ai
