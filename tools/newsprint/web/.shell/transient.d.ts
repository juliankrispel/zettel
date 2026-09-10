// Hand-written declaration for transient.js. Kept in sync by hand: transient.js has no other
// consumer of type information (it is plain JS on purpose -- see its own header comment), and
// this file exists solely so `import ... from "./transient.js"` resolves to a real signature
// instead of an implicit `any` (TS7016) under NodeNext module resolution.

/**
 * Consume one Escape at this layer, close it, then return focus to its opener.
 * Content and presentation state remain the caller's responsibility.
 */
export declare function bindDismissible(
  surface: HTMLElement,
  close: () => void,
  focusOpener: () => void,
): { dismiss: () => void; destroy: () => void };
