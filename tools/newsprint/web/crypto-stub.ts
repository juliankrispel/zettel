// Browser-platform stand-in for `node:crypto` (SDD ledger Ruling 7, kasten-identity slice, task-3
// fix round 1). The collaboration barrel now re-exports `identity.ts` (tv:1 signing/verification),
// which imports `createPrivateKey`, `createPublicKey`, `generateKeyPairSync`, `sign`, `verify` from
// `node:crypto` — a Node built-in esbuild cannot resolve when bundling for the browser (`web/main.ts`
// pulls in `@zettel/collaboration`, hence `identity.ts`, transitively). Signing and verifying a
// `tv:1` transaction is Kasten's job, not Newsprint's: verification happens at Kasten's door (spec
// §4), and the browser surface only ever talks to Kasten over loopback, which it already trusts —
// there is no scenario where the bundled page itself needs to mint or check a signature. Every
// export here therefore throws loudly rather than silently no-op, so a future code path that
// accidentally reaches this module in the browser fails fast and named, instead of behaving as if
// signing quietly succeeded or verification quietly passed.
//
// kasten-sync slice, task-2 fix round: the same barrel now also re-exports `sync-manifest.ts`,
// which imports `createHash` from `node:crypto` for `recordIdOf`/`manifestOf`'s content hashes
// (spec §2, §4) — a THIRD site pulling this stub in transitively, same mechanism as the two
// above. Sync manifests are the host's job, not Newsprint's: the sync engine and relay both run
// on the Kasten side, and the browser never reconciles a manifest itself, so `createHash` gets
// the identical loud-throw treatment as its five siblings below, not a silent no-op.

const unreachable = (name: string): never => {
  throw new Error(
    `identity is the host's job; the browser never signs or verifies — node:crypto is stubbed in the newsprint bundle (called: ${name})`,
  );
};

export const createPrivateKey = (..._args: unknown[]): never => unreachable("createPrivateKey");
export const createPublicKey = (..._args: unknown[]): never => unreachable("createPublicKey");
export const generateKeyPairSync = (..._args: unknown[]): never => unreachable("generateKeyPairSync");
export const sign = (..._args: unknown[]): never => unreachable("sign");
export const verify = (..._args: unknown[]): never => unreachable("verify");

export const createHash = (..._args: unknown[]): never => {
  throw new Error(
    "sync manifests are the host's job; the browser never hashes them — node:crypto is stubbed in the newsprint bundle (called: createHash)",
  );
};

// E2EE (spec §3.4): sealing is the host's job too. These names exist so the bundle RESOLVES;
// every one of them throws, because the browser never holds a key.
export const randomBytes = (..._args: unknown[]): never => unreachable("randomBytes");
export const hkdfSync = (..._args: unknown[]): never => unreachable("hkdfSync");
export const createCipheriv = (..._args: unknown[]): never => unreachable("createCipheriv");
export const createDecipheriv = (..._args: unknown[]): never => unreachable("createDecipheriv");
export const diffieHellman = (..._args: unknown[]): never => unreachable("diffieHellman");
