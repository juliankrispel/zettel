// The single source of truth for WHO may publish this repo's packages, WHERE to, and
// WHICH packages are releasable at all. Imported by both the prepublishOnly preflight
// (scripts/preflight-publish.mjs) and the class gate (scripts/publish-fences.test.ts),
// so the check a human runs and the check CI runs cannot drift apart.
//
// Why this exists, in one sentence: npm does NOT walk up the tree for .npmrc, and
// ~/.npmrc on the operator's machine defaults to an employer's CodeArtifact registry,
// so `npm publish` from tools/zettel-cli targeted the wrong company's registry until
// publishConfig pinned it. Full account:
// docs/superpowers/specs/2026-07-31-publish-identity-pin-design.md

export const REGISTRY = "https://registry.npmjs.org/";
export const NPM_USER = "juliankrispel";
export const PUBLISHABLE = new Set(["zettel"]);

/**
 * Pure — no I/O, no network. The caller reads the manifest and runs `npm whoami`; this
 * function only decides. That split is what lets every refusal below be tested without
 * a registry, a login, or a network.
 *
 * @param {{name?: string, version?: string, publishConfig?: {registry?: string}}} manifest
 *        a parsed package.json
 * @param {string|null} whoami the handle `npm whoami` reported, or null if it failed
 * @returns {{ok: true} | {ok: false, reasons: string[]}}
 */
export function checkPublish(manifest, whoami) {
  const reasons = [];
  const name = manifest?.name;
  const version = manifest?.version;
  const registry = manifest?.publishConfig?.registry;

  if (!PUBLISHABLE.has(name)) {
    reasons.push(
      `"${name}" is not a publishable package. Publishable: ${[...PUBLISHABLE].join(", ")}. ` +
        `If it is genuinely ready to release, add it to PUBLISHABLE in scripts/publish-identity.mjs ` +
        `and give it a publishConfig — deliberately, in a reviewable commit.`,
    );
  }

  if (!version || version === "0.0.0") {
    reasons.push(
      `version is ${version ? `"${version}"` : "missing"} — 0.0.0 is the workspace placeholder, not a release.`,
    );
  }

  if (registry !== REGISTRY) {
    reasons.push(
      `publishConfig.registry is ${registry === undefined ? "absent" : `"${registry}"`}, expected "${REGISTRY}". ` +
        `Without it npm resolves the registry from .npmrc — which on this machine defaults to a private ` +
        `CodeArtifact registry, and npm does NOT walk up the tree to find the repo root's .npmrc.`,
    );
  }

  if (whoami !== NPM_USER) {
    reasons.push(
      `npm whoami is ${whoami === null ? "not logged in (or the registry was unreachable)" : `"${whoami}"`}, ` +
        `expected "${NPM_USER}". Run: npm login --registry=${REGISTRY}`,
    );
  }

  return reasons.length === 0 ? { ok: true } : { ok: false, reasons };
}
