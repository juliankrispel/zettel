// tools/newsprint/web/read-set-is-unwritable.papertest.ts
//
// COMPILE-ONLY. Never run -- vitest excludes `*.papertest.ts` explicitly; `tsc -b` is what
// executes this file, and a failure here is a BUILD failure.
//
// WHAT IT GATES, and why a runtime test cannot.
//
// The reader's read set is ONE live object shared by every consumer: the bell, the Changes pane,
// the lane's lit set, the arrival hook. A single `.add` from any one of them acknowledges an
// arrival for ALL of them -- the row darkens, the lane goes out, the bell's count drops -- and no
// gate that watches `markAttentionRead` sees anything, because the ledger's writer was never
// called. A reviewer built exactly that inside `paintChanges`'s `onSelect`; the whole suite,
// including this feature's own structural gate, stayed green (17/17).
//
// The fix is a TYPE, not a bigger regex: every reader holds the set as `ReadonlySet<string>`, so
// the mutation is unconstructible rather than merely undetected. That claim can only be checked
// by a compiler, which is what this file is.
//
// `@ts-expect-error` is the gate in both directions, and that is the point: it fails if the line
// DOES compile. Widen any of these back to a mutable `Set` and the directive becomes unused --
// TS2578 -- and `tsc -b` reds. A comment saying "keep this readonly" cannot do that.
//
// SCOPE, stated honestly: this gates the two MODULE BOUNDARIES the set crosses. `main.ts`'s own
// declaration cannot be reached from here at all (it runs fetch/EventSource/location.search at
// module top level and is importable by nothing), so it is pinned separately, structurally, in
// changes-wiring.test.ts -- "the reader's read set is handed out as a ReadonlySet".
import { createChangesView } from "./changes.ts";
import type { ChangesPaneState } from "./changes-pane.tsx";

// The set as the derivation takes it -- the lane's lit set and the pane's ledger, one call.
//
// Through `createChangesView`'s RETURN TYPE rather than `changesView` directly, because the memoized
// form is the one `main.ts` actually calls, and a papertest that gates an unused overload of the
// boundary gates nothing. (`changesView` remains the pure kernel underneath it; widening either
// signature reds this file, since the return type is derived from the parameter list.)
declare const modelReadFiles: Parameters<ReturnType<typeof createChangesView>>[1];

// The set as the pane's own render state takes it.
declare const paneReadFiles: ChangesPaneState["readFiles"];

// POSITIVE CONTROLS FIRST. Without these the two refusals below could pass for the wrong reason
// -- a parameter that stopped being a set at all would also refuse `.add`, and the gate would go
// green while gating nothing.
export const modelCanBeRead: boolean = modelReadFiles.has("julian.0.json");
export const paneCanBeRead: boolean = paneReadFiles.has("julian.0.json");
export const modelCanBeCounted: number = modelReadFiles.size;

// THE REVIEWER'S EXACT PROBE, at each boundary. Acknowledging an arrival from a read path must
// not be expressible.
// @ts-expect-error a reader cannot acknowledge: ReadonlySet has no `add`
modelReadFiles.add("julian.0.json");
// @ts-expect-error a reader cannot acknowledge: ReadonlySet has no `add`
paneReadFiles.add("julian.0.json");

// The other two mutators, because "no add" is not the property -- "no writes" is.
// @ts-expect-error a reader cannot un-acknowledge either
modelReadFiles.delete("julian.0.json");
// @ts-expect-error and it cannot drop the whole ledger
paneReadFiles.clear();
