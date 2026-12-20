// A path is silent when its outcome is indistinguishable from success.
//
// This module is the vocabulary for the alternative. A `Skip` is what a reader says instead of going quiet:
// it names WHAT was not done and WHY, in a form a caller can count, aggregate, surface, or
// assert on. It is deliberately NOT an error — the paths that emit it are ones where continuing
// is correct (a replay must tolerate what it finds; validity is interpretation at read time).
// What is not correct is continuing WITHOUT SAYING SO.
//
// `SkipCode` is a closed union rather than a free string on purpose: a gate asserts on a code,
// so rewording a `detail` cannot silently un-guard a test, and a new member of the family cannot
// be added without the type system asking where it belongs.
export type SkipCode =
  // An op of a kind this version does not know (a peer on another version sent it). The op is
  // dropped (the doc is unchanged); the transaction's other ops still apply.
  | "unknown-op"
  // A step of an op's path names an island that is not in the doc.
  | "island-absent"
  // An offset that the view cannot address, because a view filter renders a subset of the model.
  | "unaddressable-offset"
  // A presentation hook threw. The doc mutation it accompanied stands; the hook's effect does not.
  | "hook-threw"
  // An editing gesture arrived as an inputType this surface does not model, so it was CANCELLED
  // rather than allowed to proceed. The alternative — letting the browser's default run — is not
  // a lesser degradation but a worse one: the browser writes into the DOM, the model never hears
  // about it, and the two diverge until the next reconcile silently discards the difference.
  // Refusing keeps the invariant (the DOM is a projection of the model, never a second source of
  // truth) and makes the gap a visible no-op. `detail` names the inputType, which is what a
  // consumer needs to decide whether to implement it. An edit whose range the surface cannot
  // place in the document (no range, or one on a node no block holds) is refused the same way.
  | "unsupported-input"
  // A mark or block type the markdown vocabulary cannot express. The prose is
  // exported; the formatting is not, and saying so is what stops the export being
  // lossy in silence.
  | "no-markdown-spelling"
  // An island run met while exporting prose — an island is not prose. It stays
  // in the document; it does not appear in the file.
  | "island-not-exportable"
  // A splice whose inserted ids do not ascend by `rankCompare`. A concurrent insert at the same
  // anchor could land inside it, so the whole op is refused.
  | "insert-ids-not-ascending"
  // A splice inserting after an id the doc does not hold. Nothing is inserted; its deletes and
  // revives still apply.
  | "anchor-absent"
  // A splice deleting or reviving ids the doc does not hold. The ids it does hold still apply.
  | "target-absent"
  // A change the doc already holds: a splice inserting ids the doc has seen (live or deleted),
  // or a mark change whose id is in the doc's mark log, whatever clock it carries. Applying it
  // again would add a second copy, so it is not applied; a splice's deletes and revives still
  // apply. An insert only some of whose ids the doc holds is refused whole. `detail` names the
  // first id found.
  | "already-applied";

/** Something the editor or a reader did not do, and why, told to `onSkip` instead of being
 *  dropped in silence. A host logs it, counts it, or tests on its code. */
export interface Skip {
  /** What kind of thing was not done; one of a fixed list. */
  readonly code: SkipCode;
  /** Which one, in words (an op kind, an input type, a type name), for a person to read. */
  readonly detail: string;
}

/** Where skips go: a function a host passes as `onSkip` to hear what was left out, and why,
 *  instead of having it dropped in silence. */
export type SkipSink = (skip: Skip) => void;
