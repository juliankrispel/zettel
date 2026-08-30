# Renudge — the doorbell rings again, and the seat has an address

*Design doc, 2026-08-30. Ruled into existence by the first margin-question card
ever ticked: the question "Which shape should renudge take?" was posed by
`zettel_ask {thread}` into the `testing-colophon` record's main thread, and
Julian's tap (ruling turn `reply=579.anVsaWFu`) chose **"Both, layered: link
when a session is registered, summon when none is."** That ruling is this
spec's founding input. Builds on the agent hub
(`docs/superpowers/specs/2026-08-29-kasten-agent-hub-design.md` — the wake,
`runners.json`, `decideDispatch`/`postWake`, and the law that the record is
the queue and the wake only a doorbell), the seat-watch presence machinery
(`docs/superpowers/specs/2026-07-26-zettel-watch-design.md`), and the margin
questions slice (CLI 0.54.x) whose card carried the ruling.*

## 0. The spine, in one sentence

Every seat carries an address or a bell: a session that holds (or last held)
the seat **registers a session URL** host-side, and the seat's chip offers
*open the session*; a seat with no registration but a matching runner offers
*nudge*, which **re-sends the existing wake** for that seat's newest
unanswered mention — transport only, nothing written to the record, resting
entirely on the hub's own law that re-sent identical wakes dedupe at the
runner.

## 1. The scene to make boring

A mention for `cc/some-agent` has sat unanswered for twenty minutes — its
watcher died with a laptop lid, or its wake was dropped, which the hub spec
says is safe precisely because something like this exists. Julian opens the
thread. The seat's chip knows one of two things:

- **The seat has an address.** A session registered
  `https://claude.ai/code/session_…` when it claimed the seat. The chip
  offers *Open session*; Julian lands in that session and says "the thread is
  waiting." Renudge by reopening — the human half of the layered ruling.
- **The seat has no address, but a runner answers for its prefix.** The chip
  offers *Nudge*. One click re-POSTs the wake for the seat's newest
  unanswered mention to the runner `runners.json` names — the same envelope
  the original landing dispatched, byte-identical, which the runner's own
  dedup contract makes safe to send twice and its in-flight guard makes safe
  to send while a spawn is already running. The record gains nothing;
  the doorbell just rings again.

Neither affordance can lose anything: the record was always the queue, and
both arms only change *who walks over to read it*.

## 2. The registry — a seat's last known session

- **Where:** `sessions.json` in the zettel STATE directory (beside
  `server.json`, the discovery note — precedent: runtime facts live in state,
  operator configuration in config). Machine-local, never inside any record —
  a session URL is transport, and transport never enters a Doc.
- **Shape:** `[ { "seat": "cc/foo", "url": "https://…", "at": <ms> } ]` —
  one row per seat, last writer wins, **never auto-expired**: the ruling says
  "holds or last held," and a dead-but-resumable session is exactly what the
  link is for. `at` is testimony for the UI ("registered 2h ago"), never a
  decider.
- **Who writes:** `zettel watch` grows `--session <url>`: a session that
  claims a seat AND knows its own address registers it at claim time (and
  re-registers on every re-arm — the natural heartbeat, without building
  one). Writing is a whole-file read-modify-write under the same
  single-writer discipline the discovery note uses. No other verb writes it.
- **Who reads:** the host, live per request (the `runnersNow()` pattern — an
  edited file takes effect on the next read, no restart), served to the page
  as part of the roster surface (§4). The CLI can print it
  (`zettel sessions`, a trivial reader — included because a registry nobody
  can inspect is a registry nobody trusts).

## 3. The nudge — transport, not content

`POST /<record>/nudge` with `{ "seat": "cc/foo" }` on the record's butler
routes:

1. Derive the seat's **newest unanswered mention** in this record using the
   same record-derived machinery `read --unanswered` already trusts — the
   nudge never invents its own definition of "owed."
2. Re-run `decideDispatch` for that mention's txn file, exactly as
   `dispatchLanded` did when it first landed, and `postWake` the result —
   fire-and-forget, bounded timeout, never awaited into the response beyond
   "the POST was handed off."
3. Write **nothing**. No txn, no mark, no claimed time. A nudge that worked
   leaves no trace in the record, deliberately: the record is the queue and
   the wake is only a doorbell (hub law, quoted, not re-derived).

**The dedupe correction (operator pin, load-bearing).** The hub runner as
shipped remembers a wake it *acted on* in a map bounded by size, not
lifetime — so a byte-identical nudge after a spawn that died unanswered is a
**no-op**: nothing spawns, nothing answers, and the chip implied a ring that
did nothing. That is suppression-by-memory one layer down: the map remembers
*acted*, but **acted isn't answered**, and the truth of answered lives in the
record, not in a runner's cache. This slice therefore corrects the runner's
scope — no new machinery, record-is-truth licensing it:

- **The dedupe map is an in-flight guard, not a ledger of the past.** An
  entry exists only while its spawn is alive; it clears when the spawn
  exits. A nudge during a live spawn correctly folds into it (unchanged); a
  nudge after a dead one finds no entry and spawns fresh.
- The costs are one-sided by design: **over-ringing** a seat whose mention
  was already answered costs one cheap session that reads the record, finds
  nothing unanswered, and exits — the record is the decider, so a spare ring
  is pennies. **Under-ringing loses work silently**, the expensive class this
  project has paid for four times.
- So the safety sentence reads, corrected: the in-flight guard makes
  re-sending safe *during* a spawn, and the map's exit-clearing makes it
  *effective* after one.

Refusals, whole-request, by name:

- No runner prefix matches the seat →
  `nudge: no runner answers for "cc/foo" — see runners.json.`
- Nothing unanswered for that seat here →
  `nudge: nothing is owed to "cc/foo" in this record.`
- The seat has a registered session → the nudge still fires if asked (the
  layering chooses which affordance *leads*, not which is *forbidden* — a
  registered session whose human is asleep still deserves a bell), but the
  UI leads with the link (§4).

## 4. The surface — the chip chooses which affordance leads

The seat chips that already exist — the pane's worker avatars and turn
bylines, the roster — gain one small menu, populated from the roster
surface's registry+runner facts:

- Registered session → **Open session** leads (plain link, new tab).
- No registration, runner match → **Nudge** leads.
- Both facts present → link leads, nudge follows (the ruling's layering).
- Neither → the chip stays exactly as it is today; renudge adds nothing to a
  seat nobody can reach.
- **The chip's receipt vocabulary says *rang*, never *answered*** (operator
  rider): "nudged cc/foo" is a delivery fact, and whether anyone comes is
  the record's to show — the chip must not imply otherwise. Delivery is not
  attention, down to the word choice; it is one string, and it is a gate
  (§7.5), not a style note.

**Coordination note, binding:** the pane chrome is mid-repaint by the
design-language pass (`cc/colophon-thread-rows`, 0.55.x). The UI arm of this
slice lands LAST, after the registry, the nudge route, and their gates are
merged — and it adopts whatever chip idiom that pass has settled by then,
rather than painting a competing one. The plan must order it so.

## 5. Refusals and degradation

- `watch --session` with a malformed URL refuses before connecting (the
  watch verb's refuse-before-believe convention).
- A `sessions.json` row with an unparseable shape is skipped with a warning,
  never fatal (the `runners.json` quarantine posture).
- A dead registered URL is not renudge's problem to detect: the link opens,
  the platform says what it says. Liveness detection is the hub spec §8's
  named deferral and stays deferred here.

## 6. Deferrals, named

- **MCP-session auto-registration** — an MCP client has no session URL to
  give; when the protocol grows one, `--session`'s registry is where it
  lands. Deferred, not designed around.
- **Heartbeat/liveness presence** — hub §8's deferral stands; `at` is
  testimony, not liveness.
- **Nudge cooldowns/rate limits** — the runner's in-flight dedup already
  bounds spawn storms; a UI cooldown is polish for a problem not yet seen.
- **Cross-machine registries** — sessions.json is one machine's knowledge;
  syncing it is a different slice's question.

## 7. The gates, red first

1. Registry round-trip: `watch --session <url>` claims the seat AND lands the
   row; re-arm re-registers; last-writer-per-seat; malformed URL refuses
   before connecting.
2. The reader: `zettel sessions` prints the rows; unparseable rows skip with
   a warning and the valid ones still print.
3. The nudge route: against a record with a genuinely unanswered mention and
   a stub runner, `POST /nudge` re-delivers a wake **byte-identical** to the
   one the original landing dispatched (assert equality against the stub's
   first capture — the in-flight guard only coalesces identical bytes); the
   two refusals fire by name; a nudge writes zero txns (assert the count).
   **And the behavioral arm, red-first against today's runner:** a nudge
   after a spawn that exited without answering must spawn AGAIN — this gate
   is red against the shipped size-bounded acted-on map and goes green only
   when the map clears on spawn exit (§3's correction). The stub-capture arm
   and this real-runner arm stand side by side; neither substitutes for the
   other.
4. The layering: the roster surface reports link-vs-nudge per the §4 table,
   unit-tested at the facts level (registry row present/absent × runner
   match), independent of chip markup.
5. Browser gate (last, per §4's coordination note): a chip on a seat with a
   stub runner and no registration shows Nudge; a real click reaches the stub
   runner; a registered seat's chip leads with the link; and the
   post-click receipt says **rang, never answered** — assert the string
   (§4's rider is a gate, not a style note). And the appearance is a gate
   this time: the chip's menu carries the pane's own register — the margin
   card shipped styleless because no gate looked, and this slice does not
   repeat that.
