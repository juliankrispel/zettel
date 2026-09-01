// tools/newsprint/web/shelf-state-reason-parity.test.ts
//
// A COMPILE-TIME GATE FOR A DELIBERATE DUPLICATION. `tools/zettel-cli/src/shelf-state-kernel.ts`
// and `tools/newsprint/web/shelf-state.ts` each declare their OWN `ShelfStateReason` -- on
// purpose, mirroring how `documents.ts` redeclares the butler's `ShelfEntry` rather than
// importing it: the browser bundle must never pull the CLI's workspace-package-laden tree in at
// runtime (see `shelf-state-kernel.ts`'s own header, and the zero-dependency gate that made it
// exist). The two declarations are byte-for-byte identical today.
//
// BUT NOTHING CHECKED THAT. `shelf-state-agreement.test.ts` sounds like the covering test -- it
// even lives beside this file, under the same "the shelf and the page agree" banner -- but it
// imports `conversationOf` and `unansweredFor`, never the TYPE, and `tsc` never sees both
// declarations inside one compilation unit anywhere else. The failure mode this leaves open is
// TOTAL, not partial: add a variant to the kernel, have the route emit it for one record, and the
// browser's `isReason` (which switches on `rule` with no `default` case reaching a new tag)
// returns false for every entry of that variant -- which fails `isState`, which fails
// `envelope.states.every(isState)` for the WHOLE array, which makes `fetchShelfState` refuse
// every record on the shelf, not just the one that changed. One new server-side variant loses
// every row's second line and the whole band, silently, with no error a reader would connect to
// the cause.
//
// THE GATE: assignability in BOTH directions. `{} as X` casts a value's STATIC type without
// running anything -- nothing here executes, and nothing needs to: a mismatched assignment is a
// compile error, full stop, and this file sits inside `web/**/*.ts`, which
// `tsc -p tools/newsprint/tsconfig.json` type-checks whole. One direction alone would only prove
// one side accepts everything the other produces; it takes both to claim the two types describe
// the same wire shape.
//
// PROVEN BY INJECTION (2026-09-01, whole-branch review finding F2): a `{ rule: "urgent" }` variant
// added to the kernel's `ShelfStateReason` alone turned this file red under
// `npx tsc --noEmit -p tools/newsprint/tsconfig.json` --
//   tools/newsprint/web/shelf-state-reason-parity.test.ts:41:7 - error TS2322: Type
//   '.../shelf-state-kernel".ShelfStateReason' is not assignable to type
//   '.../shelf-state".ShelfStateReason'. Type '{ readonly rule: "urgent"; }' is not assignable to
//   type 'ShelfStateReason'. Property 'detail' is missing in type '{ readonly rule: "urgent"; }'
//   but required in type '{ readonly rule: "unknown"; readonly detail: string; }'.
// -- confirming the gate fires on exactly the drift it exists to catch. The probe variant was
// then removed; this file is what stays behind.
import { describe, expect, it } from "vitest";
import type { ShelfStateReason as KernelReason } from "../../zettel-cli/src/shelf-state-kernel.ts";
import type { ShelfStateReason as WebReason } from "./shelf-state.ts";

// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the assignment IS the assertion.
const _kernelReasonIsAWebReason: WebReason = {} as KernelReason;
// eslint-disable-next-line @typescript-eslint/no-unused-vars -- the assignment IS the assertion.
const _webReasonIsAKernelReason: KernelReason = {} as WebReason;

describe("the kernel's ShelfStateReason and the browser's redeclaration agree", () => {
  it("is a compile-time claim -- see the two assignments above this describe block", () => {
    // The real gate already ran, at `tsc` time, before this line was ever reached. This
    // assertion exists only so a typecheck-blind runner (plain `vitest run`, which transpiles
    // via esbuild and does not verify types) still reports a suite here rather than zero tests.
    expect(_kernelReasonIsAWebReason).toBeDefined();
    expect(_webReasonIsAKernelReason).toBeDefined();
  });
});
