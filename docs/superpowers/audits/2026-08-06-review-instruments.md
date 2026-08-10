# Review instruments, and what each one can find

- **Date:** 2026-08-06
- **Status:** Doctrine. Not a slice note — the count of bugs decays, the taxonomy compounds.
- **Drawn from:** the margin-editor slice, where five defects beyond the brief were each found
  by a different instrument, and no instrument would have found more than its own.

## The four

1. **A gate finds what it was built to observe — and nothing else.** Its green is only as wide
   as the failure mode it can see. Sixteen pane tests read through `querySelector`, which
   returns the first match, so a reconcile that left a stale node beside every fresh one passed
   all of them. Their green was true and useless at once. Ask of every gate: *what can this API
   structurally not show me?* First-match lookups hide duplicates; normalized matchers hide
   whitespace; an exit code through a pipe hides the real status.

2. **A probe aimed at one rule finds the seam's other defects.** Mutating the pane's
   open-edit precedence — to answer "does staleness outrank the exemption?" — tripped an
   assertion it was not probing: turn *count*. Probing a seam disturbs everything the seam
   holds, so read every failure a probe produces, not only the one you went in for.

3. **A test finds what reasoning defends.** The open-edit exemption was keyed on the reply
   handle alone, which was internally coherent and wrong about a referent: it refused the
   *not-editing → editing* transition too, so the edit host never rendered and Save never
   appeared. Reasoning had already blessed that code twice. The controls test found it in one
   run. Coherent-but-wrong is the house defect class, and it is not reachable by re-reading.

4. **A whole-branch pass occupies an altitude no commit does.** Per-commit review inspects
   *intentions*; whole-branch review inspects *compositions*. `main.ts` substituting `""` for a
   missing editor was invisible in every per-commit reading because neither half was wrong on
   its own — `pane.ts` handing back a handle is correct, and a fallback is correct-looking. The
   defect existed only *between* tasks. Standing practice for any slice over ~10 commits:
   `git diff main...<branch>` as one reading, and report the result either way.

5. **A claim about content is verified at the record.** The record is the only layer with no
   way to look right by accident. Three defects in one window were each invisible because the
   assertion sat at a layer that happened to look correct: the doubled turns (`querySelector`
   returns the first match, so duplicates read as singletons), the toolbar's placement (one
   selection at one scroll offset, generalised), and the composer's block features (the DOM
   held a real `<ul>`; the record held the characters `- hello`). **DOM assertions are for
   claims about pixels; everything else reads back what was stored.** This is an
   instrument-selection rule, not a style preference — pick the layer by what the claim is
   about, not by what is convenient to reach.

## A sixth, added 2026-08-07 (reply-block-types)

6. **Enumerate by SURFACE, not only by gesture.** A sweep asked "which gestures can build
   structure the reply format cannot keep?" and answered it well — Tab, and paste's
   block-context inheritance, both found and both gated. It never asked *which surfaces carry
   the reduced vocabulary*. There were three: the document, the composer, and the in-turn reply
   editor. The task gated the composer, whose guard was **inert** (its vocabulary was still
   empty), and missed the reply editor, where the defect was **live** — a stored list reply
   opened for edit, one Tab, and `editReply` refused with the slice's own error string. The
   guard landed on the surface that could not open the door and skipped the one that could.

   An audit organised along one axis is complete along that axis and silent about every other.
   The gesture list was exhaustive and still missed a live defect, because "door" and "surface"
   are independent dimensions of the same question. When a capability is reduced *somewhere*,
   enumerate the somewheres — by construction (`git grep` the registration call), never from
   memory of which ones you have thought about.

   The fix generalises the lesson: rather than passing the option at the missed site, the
   surfaces were given one birthplace (`reply-editor.ts`), so a reply surface **cannot be born
   unguarded**. Proven a mechanism rather than a convenience by deleting its single
   `capabilities:` line and watching six door tests redden across both surfaces. That is
   ADR 024's shape — make the wrong call unconstructible rather than merely guarded — applied
   to a surface instead of a signature.

## A seventh, added 2026-08-08 (reply-block-types, whole-branch pass)

7. **When two features flow through one data shape, at least one fixture must CROSS them.** A
   suite that tests features only in isolation is covered feature-many times and composed zero.

   The reply slice gated block kinds thoroughly and gated mentions thoroughly. `parseMentions`
   sat between them on both write paths, rebuilt the `InlinePara` from scratch, and silently
   dropped `kind`, `lang` and `checked`. Every gate stayed green for one exact reason: **mention
   fixtures used paragraphs, and block-kind fixtures had no mentions.** Neither suite was wrong;
   the product of the two was simply never observed. The result was the slice's own founding
   defect — a list reply demoted to prose — restored by a function no task in the slice touched.

   This is the sixth member of the blind-suite family and a new species. The others were gates
   that could not see a failure mode *within* one feature (first-match lookups hiding duplicates,
   an unreachable assertion, a fixture that passed without the code under test). This one is
   different: each feature was observable, and the *composition* was not. Ask of any pair of
   features that share a data shape: is there one fixture where both are true at once?

   **And note what made it invisible to the type system: `kind` was optional.** An optional field
   dropped in a rebuild type-checks perfectly — `{ text, spans }` satisfies a type whose fourth
   field is `kind?`. **Where a field is load-bearing, optionality is a decision, not a default.**
   The slice had already reasoned about this correctly in one direction (`kind` is optional on
   `InlinePara` because paragraph is the ground state, required on `ReplyBlock` because a reader
   may not ignore it) — what it missed is that optionality on the *producer* side is exactly what
   lets an intermediary substitute absence for a value, which is the house law's own failure shape.

## Corollary

Instruments are not ranked; they are non-overlapping. The gates found what the gates could
observe, and the whole-branch pass found what none of them could. A slice that runs only its
strongest instrument is covered exactly once.

See also: [ADR 021](../../decisions/021-silence-at-a-boundary.md) (a silent boundary is a
defect), [ADR 024](../../decisions/024-names-at-the-boundaries.md) (enforce by signature, so
the wrong call is unconstructible rather than merely guarded).
