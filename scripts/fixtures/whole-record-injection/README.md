# Certified offender / non-offender corpus — do not "clean up"

These files exist to be SCANNED, never imported, never run, never compiled. They are the
permanent injection proof for `scripts/whole-record-fence.test.ts`: the offender file must be
caught, the non-offender file must not be. Deleting them turns the fence into a gate that has
never been observed failing.

The non-offender's construction line is verbatim from a comments module's source: the exact
`markOps` CONSTRUCTION site an earlier looser scan wrongly counted as a read. It is a write. If the
scanner ever counts it, it is over-reporting, and the fence refuses code that reads nothing.
