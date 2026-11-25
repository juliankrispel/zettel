# Certified offender / non-offender corpus — do not "clean up"

These files exist to be SCANNED, never imported, never run, never compiled. They are the
permanent injection proof for `scripts/whole-record-fence.test.ts`: the offender file must be
caught, the non-offender file must not be. Deleting them turns the fence into a gate that has
never been observed failing.

The non-offender lines are verbatim from `packages/marginalia/src/comments.ts` — they are the
exact `markOps` CONSTRUCTION sites an earlier looser scan wrongly counted as reads (this slice's
15-vs-13 correction). They are writes. If the scanner ever counts them, it is over-reporting, the
allowlist inflates, and a moved write site silently steals migration credit.
