// Hand-written declaration for staff.js. staff.js is deliberately plain JS (fetched by
// staff.html as a script tag, not bundled) -- see staff.test.ts, which reads it as source text
// as well as importing it. This file describes mountStaff's real, structural contract (what the
// function body actually reads off each option) so `import ... from "./staff.js"` resolves to a
// real signature under NodeNext module resolution instead of an implicit `any` (TS7016).
//
// The option types are intentionally narrow and structural, not the full DOM lib types
// (`Location`, `typeof setInterval`, ...): mountStaff only ever reads `location.href`, calls
// `fetcher` with a fetch-shaped signature, and treats `every`/`cancel` as a single-shot
// interval pair keyed by a plain number id. Matching the real usage, not the ambient global's
// full surface, is what lets tests substitute lightweight fakes for `window`.

export declare function mountStaff(options?: {
  doc?: Document;
  location?: { href: string };
  fetcher?: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;
  every?: (callback: () => Promise<void>, delayMs: number) => number;
  cancel?: (id: number) => void;
  now?: () => number;
}): () => void;
