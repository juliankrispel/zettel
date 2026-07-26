# Mentions — the summons object and the composer's `@`

*Spec, 2026-07-26, from a design session with Julian. Board row 6. Scope: a mention becomes a
real object in the record, and the reply composer learns how to insert one. Companion to
`docs/agent-presence.md` § 4 (attention routing), the identity spec
`docs/superpowers/specs/2026-07-26-agent-identity-and-presence-design.md` (a mention names a
seat; that spec made the seat true), and `docs/comments-v2-design.md` (the reply pipeline this
extends). The consumer is board row 4, `zettel watch` — the doorbell.*

## Why now

Row 14 landed: a session's seat is derived from its worktree and a write without a seat
refuses. A mention names a seat, so it could not honestly land before that. And Julian's call
of 2026-07-26 put mentions *ahead* of the doorbell: **`watch` wakes on a real mention object,
not a literal name match**, so the object has to exist before the verb that listens for it.

The whole point is the manners in § 4: an agent that answers every keystroke is noise; one
that answers its name is a colleague. A mention is how you hand an agent its name.

## Decisions taken in the session (not open)

- **Comment replies only.** Not gloss bodies, not prose. The wake signal lives in conversation,
  and this is the smallest thing that unblocks row 4.
- **`props` carries the seat and nothing else.** The label a reader sees is resolved at render
  time from `agentColor`/the roster, so it can never go stale. `props` is an open Record, so
  § 4's *external identity claim* can be added later without a format change or a migration —
  and it earns its keep only when strangers can write, which is deferred behind the bar.
- **`@`-autocomplete, object minted at submit.** Literal while typing, structural in the
  record — exactly how bold and links already work here.
- **The wake test is a structural scan of the transaction's ops.** No `meta.mentions` hint:
  `meta` is claimed and never verified (CLAUDE.md), the record is append-only, and a hint that
  disagrees with its own ops would be a permanent lie. One source of truth.
- **Mentionable = the presence roster ∪ seats that have written into the record.** An `@token`
  matching neither stays plain text.
- **A sentinel character plus an `objects` field**, not a node list and not a mark. A mark over
  `@seat` text would not be void — the text could drift from the seat it claims.
- **`agentColor` moves down into the package; the reading seat arrives as a parameter.**
  Julian's call on review Finding 1: the first draft had a package emitting a colour it could
  only get by importing from `tools/`. See Part E.

## Part A · The object

A mention is an `InlineObjectRun` — already in the model's run vocabulary
([`runs.ts:13`](../../../packages/model/src/runs.ts)) and already round-tripped by `serialize`
([`serialize.ts:18`](../../../packages/model/src/serialize.ts)):

```
{ kind: "inline-object", id, objectType: "mention", props: { seat: AgentId } }
```

Zero slots, **one position**. It lives inside a comment thread's `body` slot, in a reply block.

No `defineIsland*` facets and no registry entry: islands are the seams in the address space
because they hold slots, and a mention holds none. The panel renders replies through
`@zettel/marginalia`'s `blockToHtml`, not through projection or view-dom, so nothing in the
island seam is touched by this slice.

## Part B · The sentinel convention

The single rule, applied identically on both sides of the pipeline:

> **One mention = one position = one `U+FFFC` (OBJECT REPLACEMENT CHARACTER) in the block's
> text = one entry in the block's `objects`.**

Reading (`readReplies`, [`comments.ts:297`](../../../packages/marginalia/src/comments.ts)) grows
an `inline-object` branch: append `U+FFFC` to `block.text`, push `{offset, seat}` onto
`block.objects`, advance the live-offset cursor by 1. Building (`buildReplyRich`) does the
inverse: split the text runs at each object offset and insert the object run between them.

The convention is chosen precisely so that **`blockMarks` needs no change at all**. Block-local
mark offsets are position offsets; a one-char sentinel for a one-position object keeps text
space and position space aligned, so a mark that starts after a mention still resolves to the
same characters it did before. `ReplyBlock` and `InlinePara` each gain one optional field:

```ts
readonly objects?: readonly { readonly offset: number; readonly seat: AgentId }[]
```

Two edges the convention creates and closes:

- **User-typed `U+FFFC`.** Stripped from the composer's text at parse time, before anything is
  assembled. It is a non-input character; after stripping, the only sentinels in the pipeline
  are ours, so "sentinel without an `objects` entry" is unrepresentable rather than merely
  unlikely.
- **The joined `Reply.text`.** Nothing aligns against it (it is the human-readable form the CLI
  prints and `text` search would read), so it gets `@seat`, not the sentinel.

## Part C · Minting — `Client.reply` is the one seam

Both surfaces already reply through one function:
[`client-core.ts:263`](../../../tools/collab-proto/src/client-core.ts) —
`Client.reply(handle, markdown, time)` → `parseMarkdownToParas` → `buildReplyRich`. The browser
panel calls it ([`main.ts:288`](../../../tools/homepage/web/main.ts)) and so does
`zettel reply` ([`index.ts:145`](../../../tools/zettel-cli/src/index.ts)). Mention minting goes
there, which means **the CLI gets mentions in the same landing** — the path by which row 4's
spawned session will mention someone back.

The parse itself is a DOM-free, tools-free helper in `@zettel/marginalia`, run *after*
`parseInline` has produced text plus mark spans:

1. Find `@` at a **word boundary** — start of the paragraph, or preceded by whitespace or
   punctuation. `julian@jkrsp.com` therefore never triggers: its `@` follows `n`.
2. At each trigger, take the **longest match against the known-seat set**. Not a regex: seats
   carry `/` and `-` (`cc/confident-pasteur-d734d6`, `advisor/claude`, `import/html`), so any
   token grammar we invented would be a second, weaker definition of a seat. Longest-match also
   settles `@cc/foo` vs `@cc/foo-bar` deterministically in favour of the longer real seat.
3. Replace the matched token with the sentinel and **shift every mark span after it** by
   `1 - token.length`. A span that *covers* the token shrinks by the same amount; a span that
   starts inside it clamps to the sentinel. This arithmetic is the riskiest code in the slice
   and gets the decisive pin (Part G).
4. No match → leave the text exactly as typed.

**The known-seat set arrives as a parameter** — `Client.reply(handle, markdown, time, seats?)`.
The browser passes roster ∪ record-authors; the CLI passes record-authors. The dependency
direction matters: the package and client layers never reach *up* for the roster, so
`@zettel/marginalia` stays DOM-free and the butler stays optional.

## Part D · The composer

Typing `@` in `textarea.reply-input` opens a small seat menu: filters as you type, `↑`/`↓` to
move, `Enter` to pick, `Escape` to dismiss. Picking inserts the literal text `@seat `. Nothing
is structural until submit.

The menu is seeded from the presence roster (row 14's `event: presence` over the butler's SSE)
unioned with every seat that has written into the record, so both kinds of collaborator are
reachable: the session connected right now, and the CLI-only session that holds no connection
and would otherwise be invisible until its next txn lands (the known gap row 14 named).

**The unknown-seat boundary, stated plainly.** A hand-typed `@some-agent` that is neither
connected nor a record author **stays plain text, and nothing tells you so**. That is deliberate
for v1: a typo minting a mention would put a permanent, unanswerable summons into an
append-only record, and a wake that never comes is a worse failure than a word that stayed a
word. The honest path is the menu — **anything picked from it is a valid seat by construction**.
This paragraph exists so the silence is a documented boundary rather than a bug report; the
first person who wants to summon a seat that has never appeared should read it as the place to
push back, not as an oversight.

## Part E · Rendering

`blockToHtml` ([`reply-render.ts`](../../../packages/marginalia/src/reply-render.ts)) already
splits a block at every mark boundary and wraps each segment in its active marks. The sentinel
segment renders as a chip instead of escaped text:

```html
<span class="mention" data-seat="cc/…" style="color: …">@cc/…</span>
```

- The seat is escaped on the way in, like every other value in that renderer.
- A mark spanning a mention (bold across it) still nests correctly, because the chip is just
  another segment inside `wrap()`.

### The dependency direction (Finding 1, resolved)

Colour *is* the agent, everywhere — but `agentColor` lives in
[`tools/homepage/web/attribution.ts`](../../../tools/homepage/web/attribution.ts) and
`blockToHtml` lives in a package. **A package cannot import from `tools/`.** This is the
`parseInline`/`buildReplyRich` fight from the marginalia extraction, one seam over, and the
first draft of this spec smuggled it back in as an implicit import.

**Resolution: `agentColor` moves down into `@zettel/marginalia`** (`src/agent-color.ts`,
exported from the index), and `tools/homepage/web/attribution.ts` becomes a **re-export**. It is
a pure hash-to-hue function with no DOM in it, and it is already load-bearing for four
consumers — reply attribution ([`panel.ts:148`](../../../tools/homepage/web/panel.ts)), the
roster ([`presence.ts:26`](../../../tools/homepage/web/presence.ts)), `showDeleted`, and now
chips — with a fifth (the doorbell's future output) arriving in row 4. One colour function, one
home, and the tools keep their import path.

The move is **output-preserving, and gated as such**: `attribution.test.ts` moves with no edits
to its assertions (`julian` → `#7a5a2e`, `claude-cowork` → `#4a6a5a`, unknown seats
deterministic and `Object.prototype`-safe), so a changed hex is a red test rather than a
silently redecorated page. A characterization run over the seats currently in the record must
produce byte-identical colours before and after.

**`data-self` reaches the renderer as a parameter, never by reaching up.**
`blockToHtml(block, opts?: { selfSeat?: AgentId })` — the chip carries `data-self` only when its
seat equals `opts.selfSeat`, reusing the quiet self-emphasis vocabulary the roster's self square
established (a hairline register, never a fill). The panel already threads the reading seat
through the options bag it passes to `buildPanelBody` (`{ agent: AGENT, replyTimes, … }`,
[`main.ts:330`](../../../tools/homepage/web/main.ts)), so this is an existing channel widened by
one hop, not a new one. `opts` absent → no `data-self` on any chip, which is the correct
rendering for a surface that has no reading seat (the CLI, a gate, a future static export).

## Part F · The wake contract (what row 4 imports)

```ts
mentionedSeats(txn): readonly AgentId[]
```

Exported from `@zettel/marginalia`. Walks a transaction's ops — including path-scoped splices
into island slots, which is where every reply mention lives — collects the `props.seat` of each
**inserted** `objectType: "mention"` run, and returns them.

Three properties, each gated rather than assumed:

1. **Unique.** One reply that mentions `@julian` three times wakes him **once**. The doorbell's
   idempotence is a property of this contract, not an accident of how the walker happens to
   iterate. Returned in first-appearance order, de-duplicated.
2. **Inverse transactions never wake.** Undo of a mention-bearing reply is a splice carrying
   `deleteIds` and **no insert content**; redo/revive carries `reviveIds` and, again, no
   content — creation is not a liveness assertion, so a revived mention is never re-inserted
   ([`transaction.ts:65`](../../../packages/model/src/transaction.ts),
   [`ops.ts:124`](../../../packages/model/src/ops.ts)). Both therefore yield `[]`. This is
   structural, but it is the doorbell's worst failure mode — a summons that re-fires every time
   somebody undoes near it — so both directions are asserted explicitly. **A wake can only ever
   come from a genuinely new utterance.**
3. **Quarantine posture, not throw.** The doorbell reads transaction files off disk, some of
   which may be malformed or hostile. Unknown shapes, missing props, a non-string seat, a
   truncated file: all yield `[]` or skip the run, never an exception. Row 2's loader lesson —
   a bad file must not take the reader down — applies with more force to a process whose whole
   job is to keep listening.

## Part G · Gates

Every pin below must be seen **red before the fix** (house rule: a gate nobody has watched fail
is not yet a gate).

**`@zettel/marginalia`**

- Round-trip: build a reply with a mention → read it back → sentinel at the right offset, seat
  in `objects`, `Reply.text` carries `@seat`.
- **The decisive pin: a mark keeps its characters across a replaced token — all three arms of
  the same arithmetic.** (i) a bold span *after* a mention shifts by `1 - token.length`; (ii) a
  bold span *covering* one shrinks by the same amount; (iii) a bold span that **starts inside**
  the token clamps to the sentinel — the arm most likely to be wrong silently, because a
  half-covered mention still renders as a plausible-looking chip and only the marks around it
  give the error away. Proven red by dropping the shift, and separately by removing the clamp.
- A mention alone in a paragraph; two mentions in one paragraph; a mention in a continuation
  paragraph of a multi-paragraph reply.
- User-typed `U+FFFC` is stripped and mints nothing.
- `@` inside an email address does not trigger; unmatched `@token` survives byte-for-byte.
- Longest-match: with both `cc/foo` and `cc/foo-bar` known, `@cc/foo-bar` mints the longer.
- `mentionedSeats`: uniqueness (three mentions of one seat → one entry); nested path-scoped
  splice; **inverse of a mention-bearing reply → `[]`, and inverse-of-inverse (revive) → `[]`**;
  garbage input (`{}`, `null`, a truncated op, a non-string seat) → `[]`, no throw.

**`reply-render`**

- Chip HTML shape and `data-seat`; the seat escaped; `data-self` only when `opts.selfSeat`
  matches, and **no** `data-self` on any chip when `opts` is absent.
- Mark × mention nesting: `<strong>` wrapping a chip, not interleaved with it.

**The `agentColor` move (Finding 1)**

- `attribution.test.ts`'s assertions move unchanged and stay green — the known palette hexes and
  the deterministic, `Object.prototype`-safe unknown-seat hash.
- Characterization over the seats present in the record: colours byte-identical before and
  after the move. The tools-side re-export keeps every existing import path working
  ([`panel.ts:4`](../../../tools/homepage/web/panel.ts),
  [`presence.ts:1`](../../../tools/homepage/web/presence.ts)) — no callsite churn in this slice.

**`tools/homepage/web`**

- The `@` menu opens, filters, inserts on `Enter`, closes on `Escape`, and restores the caret.
- The seat list is roster ∪ record-authors (a record-only seat appears; a roster-only seat
  appears).
- A submitted reply with a picked mention produces exactly one txn whose ops carry one mention
  object.

**Standing gates** (agent-presence.md § 7): golden byte-identical, projection gate green, full
suites (cli · butler · web · packages). Browser verification happens **against a copy of the
record** — the live record is never written by this work, and the replica identity is quoted
with any claim about record state.

## Out of scope

- **Prose mentions and gloss-body mentions.** Separate rows; both need a mention to be
  insertable outside a textarea.
- **View-dom inline-object rendering** — not merely out of scope but **queued**: this is
  Project D's, the continuous-surface work, which will render reply bodies (and eventually
  prose mentions) through view-dom rather than through `blockToHtml`. **The sentinel/`objects`
  convention in Part B is the contract that work inherits** — one position, one `U+FFFC`, one
  `objects` entry — so a view-dom renderer has a defined thing to map onto an inline atom, and
  a defined offset space in which the existing mark spans already line up. `render.ts` still
  emits a placeholder text node for inline objects
  ([`render.ts:199`](../../../packages/view-dom/src/render.ts)); that is the line Project D
  replaces, and it should not need an archaeology dig to find out why the sentinel exists.
- **External identity claims** (§ 4's second half) — deferred to the public rung with OAuth.
- **Notifications, unread state, or thread subscription.** A mention is a summons, not a
  subscription; "respond in your own threads" is the doorbell's manners, not this object's.
- **`watch` itself** — row 4, which imports `mentionedSeats` rather than writing its own matcher.

## Known gaps (named, not fixed)

- The unknown-seat silence of Part D.
- The mentionable set differs by surface: the CLI cannot see the roster, so an agent replying
  from the CLI can only mention seats that have written. Acceptable while the roster is
  ephemeral and browser-carried; it becomes a real gap only if agents start conversing with
  each other more than with Julian.
- A mention names a seat, not a person or a session instance. Two Claude Code sessions under
  one seat are one addressee — which is the same fact row 14 made visible, and the reason a
  seat is derived per worktree.
