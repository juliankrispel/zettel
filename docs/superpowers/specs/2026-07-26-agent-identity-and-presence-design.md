# Agent identity and presence — the collaborator row

*Spec, 2026-07-26, from a design session with Julian. Scope: a session's identity becomes
derived rather than remembered, and the butler learns who is connected so the page can show
a row of collaborators — Julian among them. Companion to `docs/agent-presence.md` (§ 3
AMENDED, § 5 presence) and `docs/marginalia-ux-brief.md` (Finding 6, the masthead). The
design authority for the row's appearance is `docs/marginalia-mockups.html` § 4.*

## Why these two together

Julian's ask: *"agents should appear like another collaborator, as an avatar at the top of
the page"*, and — because he runs several Claude Code sessions at once — *"naming is
important here."* Those are one slice, not two, because **an avatar labelled `advisor/cli`
for three different sessions is worse than no avatar at all.** Presence is the first feature
that makes a wrong name *visible*; identity is the thing that makes the row true.

Identity is load-bearing twice over. A mention (rung 6) names a seat; an avatar labels one.
Both are downstream of getting the seat right, which is why this lands before either.

## Decisions taken in the session (not open)

- **Wake signal for `watch` is a real mention object**, not a literal name match — so mentions
  come before the doorbell. That reorders the ladder but does not change this spec; it is
  recorded here because it is why identity is now first.
- **Priority is active users** — who is connected *now*. "Who has been working here lately"
  (a projection of recent authorship) is wanted eventually, and is explicitly **not** this
  slice. See *Known gap* below, which is the same thing seen from the other side.
- **`writing as <NAME>` comes out of the masthead.** It was correct while there was one seat;
  the moment there is a row, self is simply a member of it. This revises the masthead that
  landed yesterday in `8bb8f66` (brief Finding 6).
- **v0 presence is binary** — connected or not. No "composing…" state: it would require the
  watcher to report state the butler would then have to model, and there is no watcher yet.
- **The presence veto lifts per-signal, not wholesale.** This slice makes *page-level*
  presence truthful, because a held connection is a fact the butler already owns. The
  thread-level "reading this thread" line vetoed at conversation-pane spec time (`b17c083`)
  **stays vetoed**: the roster carries no thread scope and confers no permission to infer one.
  A later pane slice wanting that signal needs its own verdict from Julian.

## Part A · Identity — derived, and unfakeable by accident

`readAgent` (`tools/zettel-cli/src/args.ts`) already calls itself "this one choke point
governs attribution for every verb". It gains a step and a refusal:

```
--agent <id>  →  ZETTEL_AGENT  →  derived  →  refuse (write verbs only)
```

**Derivation**: the git toplevel's basename, prefixed `cc/`, **verbatim — nothing is
stripped**. This worktree (`confident-pasteur-d734d6`) yields `cc/confident-pasteur-d734d6`.

> **AMENDED at merge (2026-07-26), and this supersedes the paragraph below.** This section
> originally specified stripping a trailing `-[0-9a-f]{6,}` hex discriminator, to yield the
> shorter `cc/confident-pasteur` that the board's claim column already used. That pattern was
> wrong twice in one afternoon — first eating `team-decade` → `cc/team` (any word spelled from
> `a`–`f`), then, after being narrowed to require a digit, still eating `team-facade2` and
> `release-202401`. Each fix was another guess about what a human meant by a directory name,
> and the output is the permanent `meta.agent` on every transaction the session writes, which
> an append-only record cannot repair — only annotate. Julian's call at the final review:
> **strip nothing.** Six characters of hex in a name and a hover title is the whole cost. An
> explicit `--agent` or `ZETTEL_AGENT` still gives the short form, and that is strictly
> better, because an explicit name is a decision a person made and a stripped name is a
> decision a regex made. Do not re-add stripping; `args.ts` carries this reasoning in code.

The original derivation, for the record — this worktree would have yielded `cc/confident-pasteur`, which is
already the name in board row 8, because the convention is live, it is simply enforced by
prose in CLAUDE.md today. Deriving it makes the prose structural.

**Refusal**: a write verb that reaches the end of the chain exits non-zero with a message
naming the two ways to fix it. This is the point of the slice: `advisor/cli` stops being a
real writable seat that a session which never read CLAUDE.md silently lands in. Read verbs
(`read`, `stat`) stay anonymous — they attribute nothing.

**The primary checkout refuses.** There is no session name to derive from
`/Users/juliankrispel/projects/zettel`; only `cc/zettel`, which names nothing. An agent
working there must pass `--agent` explicitly. Julian is unaffected — he writes from the
browser as `julian`.

Two fixes ride along, both one-liners in the same file:

- `writeTxn` becomes `writeFileSync(target, file.json, { flag: "wx" })`, dropping the
  `existsSync`-then-write TOCTOU for the atomic form the butler already uses
  (`tools/butler/src/server.ts:93`).
- `ZETTEL_AGENT`'s fallback stops being a writable identity (see Refusal).

**Sessions that reuse a worktree share a seat and continue its counter space.** That is
correct, not a collision: counters derive from the txn range tokens (board row 1), so
continuing is exactly right, and restarting at 0 would be the bug. CLAUDE.md's "fresh counter
space starting at 0" should be read as *fresh per agent id*, not per wall-clock session.

## Part B · Presence — the butler learns who is connected, and nothing else

`GET /events?as=<agent>`. The butler holds `{ agent, since }` for each open response, drops
the entry when the request closes, and writes an `event: presence` frame carrying the roster
to every open connection whenever it changes.

This does not violate the butler's one design rule. The rule is that it never reads an
*edit*; a roster is connection metadata about sockets it already owns, and no document byte
is parsed to build it. The roster lives in memory, dies with the process, and never reaches
the record — which is what `agent-presence.md` § 5 requires on both privacy and
tombstone-budget grounds.

Everyone publishes the same way: Julian's browser tab connects `?as=julian`; a future
`zettel watch` connects `?as=cc/<session>`. **That is the whole mechanism by which an agent
appears as a collaborator — it holds a connection, not a heartbeat.** No new endpoint, no
polling, no timeout sweeper.

`as` is optional. A connection without it is anonymous, receives `txn` and `presence` frames
as before, and contributes nothing to the roster — so every existing client keeps working
unchanged.

**Known gap, deliberate.** An operator session writing through the CLI holds no connection,
so it does not appear in the roster — it is invisible until its txn lands. The doorbell's
spawned `claude -p` sessions have the same property, which is *why* presence belongs to the
long-lived `zettel watch` process rather than to the model session: the watcher holds the
seat, the spawn is merely how it thinks for thirty seconds. Closing the gap for CLI-only
sessions is the "who has been working here" view, deferred by the priority decision above.

## Part C · The masthead roster

`writing as CLAUDE-COWORK` is replaced by the roster; the reading apparatus
(`Show deleted`, `↶`, `↷`) stays right. Colour remains identity, per the brief's rule that
colour is the agent everywhere on this surface — the row reuses `agentColor`
(`tools/homepage/web/attribution.ts:16`) with no new palette. That function already hashes
any unknown id to a stable hue at fixed saturation and lightness, so an arbitrary
`cc/<session>` gets a distinct, parchment-legible colour for free — no palette work is in
this slice at all.

Two collisions are possible and neither is worth machinery at this scale: two sessions can
share an initial (`cc/confident-…` and `cc/chatterjee` both show **C**), and two ids can hash
to neighbouring hues. The square carries colour *and* a hover name precisely so neither is
load-bearing alone. Revisit only if a real session ever shows four agents at once.

**Form: a monogram in a hairline square**, the agent's initial in the agent's colour, full
name on hover (`title`). Rejected: filled circles — this page has no photographs and no
bevels, and a row of discs would be the loudest thing on it; and full small-caps names,
which are the most house-native but grow past the masthead at four seats. The mockup is
`docs/marginalia-mockups.html` § 4b.

### Self's square answers a different question — the borrowed pen

Removing `writing as X` would delete the only surface answering **"whose pen is this tab
holding?"**, which is not the question a roster answers. The two are independent, and the
incident that proves it is recent: Julian typed into a tab parked on another agent's URL, and
the record faithfully attributed his words to that agent. The masthead label was the sole
thing that could have caught it. A roster of two squares with self unmarked makes the
regression *complete* — in a borrowed tab, nothing on the page tells you which seat your
keystrokes commit under.

So **self's square carries a quiet distinguishing mark**: a hairline double-border (an inner
1px rule inside the square's own), never a fill, never a badge — the page has no filled
anything. Its `title` reads `writing as JULIAN — you`, so the old label's exact answer
survives as hover text on the element that is now claiming it. Presence answers who is here;
self's mark answers whose pen. Both questions answered, no text label spent.

Ordering is stable — self first, then others by connection time — so an arrival never
reshuffles the squares already there, and self's position is itself a weak second signal.

*(This incident is not written down anywhere in `docs/`. It should be a `war-stories.md`
entry, since it has now cost us twice — once live, once as a near-miss in this spec. Out of
this slice's scope; flagged for Julian.)*

Arrivals and departures use the house fade (~160 ms, `c16a6f0`), reduced-motion respected.

## Error handling

- **Butler restart**: the roster is empty and rebuilds as clients reconnect. `EventSource`
  reconnects on its own; no client code is needed for this.
- **Same agent connected twice** (two tabs, or a watcher plus a tab): the roster dedupes by
  agent id and shows one square, carrying the *earliest* `since`. It is one *seat*, not one
  socket — and the seat survives closing one of the two tabs.
- **Connection dies without a clean close**: `req.on("close")` fires on socket teardown, so
  the entry is dropped by the same path as a clean close. No heartbeat, no sweeper.
- **A hostile or malformed `as` value**: the butler stores it opaquely and the page renders
  it through `textContent`/`title` only — never `innerHTML`, and never as part of a path or
  filename. Gate 9 proves the render path; `TXN_NAME` already governs writes and is untouched
  by this slice.
- **Identity refusal** (Part A) is a non-zero exit with the fix in the message — the failure
  a forgetful session should get, instead of a successful write under a shared name.

## Gates

1. `readAgent` derivation table: worktree path → `cc/<basename>` **verbatim, nothing stripped**
   (see the amendment above); `--agent` and `ZETTEL_AGENT` still win in that order; and a
   blank or whitespace-only value at any step is treated as absent, never as an identity.
2. A write verb with no derivable identity exits non-zero and writes nothing. Proven by
   running it in a directory that yields no session name.
3. Two concurrent sessions in different worktrees write under distinct seats, and both files
   land — the case that motivated the slice.
4. `writeTxn` refuses an existing name atomically (`wx`), and the CLI still reports it as the
   append-only violation it is.
5. Butler: roster gains an entry on `?as=` connect, loses it on close, dedupes by agent, and
   emits `presence` only on change. A connection without `as` is unaffected.
6. Butler: **no record write occurs on any presence path** — the standing § 5 fence, asserted,
   not assumed.
7. Web: the row renders one square per connected seat in `agentColor`, self included, with no
   `writing as` text remaining in the masthead.
8. Web: **self's square is distinguishable without reading text** — it carries the
   double-border mark and a `title` of `writing as <NAME> — you`, and no other square does.
   This is the borrowed-pen gate: it fails if self is rendered identically to a peer.
9. Web: **a hostile `as` value cannot escape the row.** An id containing markup renders
   through `textContent` and `title` only, with no `innerHTML` path anywhere in the roster
   render — asserted as an equality on `textContent` plus the absence of any injected element,
   the same standard the panel's escaping gate holds.
10. Golden gate stays green — this is overlay chrome and the published projection must not
    move.

## Out of scope

Mentions (rung 6, now ahead of the doorbell); `zettel watch` itself (rung 4); the
"composing…" state; the "who has been working here" authorship view; and any change to how
the record stores authorship — this slice reads `agentColor` and writes nothing new to the
model.

## Corrections this spec makes to prior docs

`docs/agent-presence.md` § 3's AMENDED note and board row 4 both claim the CLI's
`writeFileSync` **collides silently** where the butler returns `409`. That is wrong:
`writeTxn` does check `existsSync` first and throws "already exists (append-only)". The true
and weaker statement is that the check is TOCTOU rather than atomic. The concern that
motivated it — serializing spawns — survives, because concurrent writers under one seat still
lose work; they lose it loudly. Both documents are corrected in the same commit as this spec.
