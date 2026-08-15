// Ambient shim for `jsdom` (Task 6b fix round 1, Finding 2). `jsdom` ships no bundled types and
// `@types/jsdom` is not a workspace dependency, so `import { JSDOM } from "jsdom"`
// (seam-demo-doors.test.ts) resolves as `any` under `skipLibCheck` -- fine at runtime, but a bare
// TS7016 under `--noEmit`. Declares only the surface this package's tests actually use
// (construct + `.window`); anything wider belongs to a real `@types/jsdom` dependency, not a
// hand-rolled shim guessing at the rest of jsdom's API.
declare module "jsdom" {
  export class JSDOM {
    constructor(html?: string, options?: { readonly url?: string; readonly pretendToBeVisual?: boolean });
    // `any`, not a tighter type: the call sites already cast through `as any` to reach into a
    // live DOM window (`Object.getOwnPropertyNames`, `in`, property access), so a narrower
    // declared type here would only relocate the same casts, not remove any of them.
    readonly window: any;
  }
}
