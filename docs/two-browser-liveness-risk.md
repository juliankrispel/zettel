# Risk note — two humans in one record, and whose deletes take

**Read this before a two-browser demo or a shared live session.** One paragraph if you are in a
hurry: *deletes are decided by seat NAME, so in a two-human session the human whose seat sorts lower
can silently fail to delete the other's text. The browser now tells you when that happens. It does
not stop it.*

## The mechanism, in one pass

Liveness — whether a position is live or deleted — is a last-writer-wins register compared by
`pidCompare`: **agent name first**, counter only as a tiebreak (ADR 012 §d). A delete therefore only
takes effect if your seat name sorts at or above whoever last *wrote that position's liveness*.
Losing is not a race you retry; it is permanent, at every counter, for the life of the record.

The stamp is invisible and needs no concurrency. Any **undo of a delete** writes it, including an
undo that changed no text at all — that is how the 2026-08-18 field corruption happened
(`docs/mark-lww-atemporality-finding.md` § "Field corruption 1"), from a delete-then-undo pair laid
eleven minutes before the write it broke.

Deletes lose; **inserts always land**. So the failure is not "my edit did nothing" — it is *both
texts at once*, interleaved at the edit's own boundaries. It reads as damaged prose, not as a failed
write, which is exactly why nobody caught it for the length of a whole document.

In the browser you will notice *something* even without the banner — the doc keeps the text, so a
deletion appears not to stick, or the text is back after a reload. What you cannot tell without the
banner is that it is **permanent** and that **you are not the one who can fix it**. Pressing
backspace again will not help, however many times.

## Who is exposed in a two-human session

Plain string comparison on the seat name. Worked, not assumed:

| | | |
|---|---|---|
| `julian` | `<` | `nik` |
| `julian` | `<` | `julian/claude-advisor` |
| `nik` | `<` | `nik/claude` |
| `nik` | `>` | `julian/claude-advisor` |

Read off that table:

- **`julian` cannot delete text `nik` has stamped.** `nik` can delete `julian`'s freely. In a
  two-browser session the exposure is one-directional and it is not the person you would guess — it
  is whoever's name sorts earlier.
- **Under a person-first seat grammar every human sorts below their own agents.** `julian` loses to
  `julian/claude-advisor`; `nik` loses to `nik/claude`. A human can be barred from deleting text
  their *own* agent stamped. Do not carry "humans outrank agents" here — that is this repo's bare-vs-
  namespaced accident, not a rule.

## What the software does about it

- **Shared browser seat:** tabs opt into a shared claim with `shared=1`; the butler refuses a stale counter range with HTTP **412**, and the tab freezes writing and asks for a reload. This protects counter identity; it does not change the liveness ordering below.

- **CLI (`revise`, `remove`, every write door):** refuses whole-write before minting anything,
  naming the holder and the remedy. You cannot create this damage from the CLI.
- **Browser editor:** does **not** refuse — a throw on the keystroke path would abort a keypress and
  lose typing. It **announces**: a `not removed` banner in the page chrome saying how many
  characters survived, who holds them, and that the text on screen may now mix both versions.
  Reload to see what the record actually holds.
- **Neither prevents the underlying loss.** The ordering rule is unchanged. The named fix is
  supersession by name (a delete that names the `livenessId` it supersedes), which is Julian-gated
  and not built.

## If you see the banner mid-demo

1. **Stop deleting in that region.** Inserts are landing; deletes are not. Continuing widens the weave.
2. **Reload** — the screen may be showing something the record does not hold.
3. **The holder repairs it.** The seat named in the banner can always clear its own stamp, because
   same-agent comparison falls through to the counter. Nobody else below it can.
4. Do **not** mint a higher-sorting seat to force it through. ADR 012 rejected synthetic dominating
   identities on attribution grounds — it files the repair under a fabricated author.

## Pre-session checklist

- [ ] Both seats known, and their sort order worked out — who can delete whose text?
- [ ] If either human sorts below an agent that has already written to this record, expect refusals
      (CLI) or banners (browser) in the regions that agent touched.
- [ ] `#alarm` visible in the layout you are demoing (the banner is useless off-screen).
- [ ] Agreed in advance who repairs, since only the highest-sorting seat can.
