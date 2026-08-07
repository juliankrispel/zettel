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

## Corollary

Instruments are not ranked; they are non-overlapping. The gates found what the gates could
observe, and the whole-branch pass found what none of them could. A slice that runs only its
strongest instrument is covered exactly once.

See also: [ADR 021](../../decisions/021-silence-at-a-boundary.md) (a silent boundary is a
defect), [ADR 024](../../decisions/024-names-at-the-boundaries.md) (enforce by signature, so
the wrong call is unconstructible rather than merely guarded).
