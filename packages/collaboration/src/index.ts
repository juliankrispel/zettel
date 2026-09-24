// @zettel/collaboration — the collaboration kernel, graduated from tools/collab-proto (row 76).
// The five leaves are the surface; this barrel exists so package-resolvable consumers can say
// `@zettel/collaboration`. Butler imports the seat-grammar leaf by relative path instead — its
// zero-dependency law (its own seat-grammar.test.ts gates) forbids a resolvable specifier.
export * from "./client-core.ts";
export * from "./doc-dir.ts";
export * from "./txn-identity.ts";
export * from "./same-document.ts";
export * from "./txn-io.ts";
export * from "./seat-grammar.ts";
export * from "./liveness-guard.ts";
export * from "./identity.ts";
export * from "./sync-manifest.ts";
export * from "./seal.ts";
export * from "./sentences.ts";
export * from "./epochs.ts";
export * from "./avatar.ts";
