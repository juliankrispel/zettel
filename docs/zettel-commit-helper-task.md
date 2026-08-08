# Micro-task: `zettel commit` — records commit themselves cleanly

**Filed:** 2026-08-08, by advisor/claude on the owner's ask.
**Size:** small — one verb, no record-format changes.

## The problem

Agents keep treating uncommitted `*.zettel` txn files on main as unfinished work: worrying,
blocking, or (once, 2026-08-03) sweeping them into an unrelated commit with `git add -A`.
The category error is now named in AGENTS.md ("Records In Git"): txn files are append-only,
immutable once written, unique by filename, and safe to commit at any moment. This verb makes
the safe action the easy one so the dirty state stops accumulating.

## The verb

`zettel commit [<dir>...]` — with no args, finds every `*.zettel` directory in the repo with
untracked or unstaged txn files; with args, only those records.

1. Stages **exactly** those txn files (and `base.json` for newborn records). Explicit paths,
   never `-A`. Nothing else in the tree is touched, staged, or unstaged — a concurrently
   staged code file must survive untouched (this is the 2026-08-03 incident's gate).
2. One commit **per invocation**, records only, message generated:
   `records: docs/margin.zettel (+6 txns: julian-krispel, advisor/claude)`.
   Multiple records in one invocation list each on its own line in the body.
3. Refuses politely if staging area already holds non-record files ("your code is staged;
   commit or unstage it first — records never ride along"). Nothing is written on refusal.
4. Never pushes. Pushing remains the owner's act, always.
5. Once the txn envelope carries `meta.message` (structured-writes slice), the commit body
   quotes the writes' declared intents. Not a blocker for v1 of this verb.

## Gates (red-first, per house rules)

- Staging isolation: with a code file pre-staged, `zettel commit` refuses and the index is
  byte-identical before/after. Mutation: drop the refusal, watch the code file ride along.
- Explicit paths: a stray untracked non-record file (e.g. `scratch.txt`) is never staged.
- Message truth: the txn count and seat list in the message match `git show --stat` reality.
- Idempotence: a second immediate invocation finds nothing and says so, exit 0.

## Out of scope

Auto-commit daemons (`watch --autocommit` can be a follow-up once the verb exists and its
staging isolation is proven), push, and any opinion about *when* to commit — the verb makes
committing safe; policy stays human.
