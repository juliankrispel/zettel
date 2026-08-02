# Brief: `zettel revise` — a diff-minimal in-place edit verb for the CLI

*Date: 2026-08-02. Origin: the replying-to-alex session — Julian asked seat
`cc/alex-reply` to apply three surgical edits to a draft block, and the only
sanctioned write was `append`, so the revision landed as a full "Draft v2"
copy at the end of the record. This brief captures the gap and the design
sketch agreed in that conversation. Status: brief only — no spec, no plan,
not scheduled.*

## The gap

The original collab brief (docs/sneakernet-collab.md § 3) planned
"`apply <dir> <txn.json>` / small verbs for common edits and comment
replies." What shipped is `append` plus the thread verbs (`comment`,
`reply`, `answer`, `react`, `resolve`, `retract`); raw-txn `apply` was
retired by the don't-hand-write-JSON rule. The "small verbs for common
edits" half was never built, and no task-board row tracks it.

This is **not** a covenant problem. Append-only governs transaction files,
not content: an in-place revision is an ordinary appended splice
transaction — the browser editor writes them on every keystroke. The model
layer fully supports it; only the CLI surface doesn't expose it.

## Why append-a-copy is actively bad (not just awkward)

1. **Attribution corruption.** The v2 copy is written entirely under the
   editing agent's seat, though most of its words are the original
   author's. Surgical splices leave untouched prose attributed to whoever
   wrote it and charge only changed spans to the editor. For a system whose
   story is a faithful authorship ledger, append-a-copy degrades the
   ledger.
2. **Anchor stranding.** Comments anchored to the original blocks don't
   follow to the copy — conversation and current text end up on different
   blocks.

## Interface

```
zettel revise <dir> <block-handle> <new-markdown>
```

The handle picks the block (`zettel read <dir> --handles`); the text is the
desired end state of that block. No offsets, no ranges, no character
counting anywhere in the caller's world — `append`'s ergonomics pointed at
an existing block.

## Mechanics

1. Load the record, project, resolve the handle to the block's run of
   position ids, extract its current text. The CLI now holds the string and
   the id list in parallel — one permanent name per character, already
   allocated.
2. Diff old text against new text (Myers-style; solved-library territory)
   → runs of keep / delete / insert.
3. Walk diff and id list in lockstep. Keeps consume ids, emit nothing.
   Deletes emit splices naming the removed ids. Inserts emit splices
   anchored after the last kept id, with fresh names from the agent's
   counter range (range-token derivation, never a doc walk).
4. Write the splices as one ordinary transaction file under `txns/`.

Offsets exist for microseconds as loop indices while aligning the diff to
the id list; nothing written or stored addresses by offset. The transaction
speaks entirely in names. Kept characters keep their names, so authorship
and comment anchors in keep runs survive untouched — the desired properties
fall out of the keep runs rather than being separately engineered.

## Requirements (from the session)

- Append-only at the txn layer: one new file under `txns/`, never a
  mutation of existing files.
- Diff-minimal: splice only changed spans, so unchanged position names,
  anchors, and authorship survive.
- Block addressing via existing handles.
- Seat/identity resolution like every other verb.
- An executed `--help` Example line (help examples are run by tests).
- ADR 019 mark semantics are final and apply to all new writes.
- Never test against the live homepage record; fixtures or a copy.

## Known wrinkles (design decisions for the spec, not blockers)

- **Diffs aren't unique.** Insert `"a "` before `"a b"` and the diff can't
  know which `a` is new. Convergence doesn't care — any minimal diff is
  correct — but the choice decides which names survive at the margins, so
  it nudges attribution and anchor survival. Word-level diffing tends to
  make the human-sensible choice; whatever granularity is chosen must be
  deterministic so the same revise on two machines emits the same txn.
- **Marks are the real slice-2 problem.** New text arrives as markdown;
  `**bold**` must be parsed to text-plus-marks, the *text* diffed, and
  formatting changes reconciled as mark ops rather than delete-and-retype
  (which churns names pointlessly). A first slice may scope to "text
  changes only, marks preserved on kept spans" and still cover the
  motivating case.
- **Anchor-deleting diffs deserve a write-time warning.** When a diff hunk
  deletes a comment-anchored range, the anchor orphans visibly — correct
  behavior, but the verb saying so at write time is kinder than the reader
  discovering it. Refuse-or-warn is a spec decision.

## Suggested slicing

- **r1** — plain-text revise: handle → diff → splices; marks on kept spans
  untouched; determinism property (same inputs → identical txn bytes).
- **r2** — markdown-aware: parse new text's marks, reconcile formatting as
  mark ops.
- **r3** — anchor-awareness: warn (or refuse without `--force`) when a
  delete hunk covers a comment anchor.
