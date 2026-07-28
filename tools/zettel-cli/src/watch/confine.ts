import { realpathSync, mkdirSync, mkdtempSync, writeFileSync, readFileSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { tmpdir, homedir } from "node:os";
import { execPath } from "node:process";

// Board row 21: confine the session `zettel watch` spawns, from the OUTSIDE.
//
// The flag layer was measured not to confine (spec § Security note): `--allowedTools` never bites,
// an empty allowlist means NO RESTRICTION, and tools are opt-out so a deny-list rots between
// releases. With the direct-API vehicle ruled out ("definitely no api key", 2026-07-27), the only
// tool-agnostic route left is an OS sandbox this repo controls — `sandbox-exec` with a
// deny-by-default profile that a spawned session cannot renegotiate, because it is applied by the
// PARENT before the child ever gets a say.

const HERE = dirname(fileURLToPath(import.meta.url));
export const PROFILE_TEMPLATE = join(HERE, "confine.sb");

/**
 * Thrown instead of spawning. There is no unconfined fallback ANYWHERE in this module, and that
 * is the single most important property in it: every historical version of this feature failed by
 * *appearing* to confine, so a missing sandbox must stop the spawn rather than quietly widen it.
 */
export class ConfinementUnavailable extends Error {}

// Seatbelt matches REAL paths — `/tmp` is a symlink to `/private/tmp` on macOS, and a profile
// written against the symlink silently grants nothing. That cost a full debugging round (`mkdir`
// denied inside a directory the profile plainly allowed), so resolution happens here, once, for
// every path that reaches the template.
const realOf = (p: string): string => realpathSync(resolve(p));

export interface Confinement {
  /** argv prefix that wraps the real command. */
  readonly argv: readonly string[];
  /** Env the child needs: TMPDIR must point inside the one writable scratch subpath. */
  readonly env: Record<string, string>;
  /** Where the materialised profile was written (kept for the operator to read). */
  readonly profilePath: string;
  readonly scratch: string;
}

export interface ConfineOpts {
  /** Repo root whose `tools`/`packages`/`node_modules` the CLI needs. */
  readonly repo?: string;
  /** Overridable so tests need neither a real HOME nor a real node install. */
  readonly home?: string;
  readonly nodePrefix?: string;
  readonly scratchRoot?: string;
  /** Injected so a test can assert the refusal without uninstalling anything. */
  readonly hasSandbox?: (path: string) => boolean;
  readonly readTemplate?: () => string;
}

const SANDBOX_EXEC = "/usr/bin/sandbox-exec";

// The repo root as seen from THIS file: …/tools/zettel-cli/src/watch → up four.
const defaultRepo = (): string => resolve(HERE, "..", "..", "..", "..");
// `execPath` is …/bin/node, so the prefix is two levels up. Derived rather than configured: a
// hard-coded path would be wrong on every machine but the one it was written on.
const defaultNodePrefix = (): string => resolve(dirname(execPath), "..");

/**
 * The child's `PATH`, built ONLY from directories the profile already grants.
 *
 * Inherited `PATH` is not neutral, and the live arm is what showed it: `claude -p` spawns a shell
 * at startup and resolves it through `PATH`, which on this machine lands on
 * `/opt/homebrew/bin/bash` — a binary the profile does not grant, so it dies in dyld before main()
 * ("Library not loaded: …/libreadline.8.dylib … file system sandbox blocked open()"). The session
 * never reached a prompt. Note what that means: the box was working exactly as written; what was
 * wrong was handing the child a `PATH` pointing at things it may not read.
 *
 * So the fix narrows rather than widens. Granting `/opt/homebrew` would also have worked and is
 * the tempting one-liner, but it hands a confined session an entire package prefix to read, and it
 * hard-codes a path that is wrong on an Intel mac (`/usr/local`) — the mistake `defaultNodePrefix`
 * exists to avoid. Deriving the PATH from what is already permitted keeps the profile the single
 * source of truth about reachability: nothing here can grant anything the profile denies.
 *
 * Contents, and why each is needed: `/bin` carries `/bin/bash` (the shell the child will now
 * resolve) and `/usr/bin` the ordinary unix tools; the node prefix carries the `node` that runs the
 * CLI the pointer tells the session to use; `~/.local/bin` carries `claude` itself, which is how
 * `spawnArgv`'s bare `claude` resolves at all.
 *
 * `/usr/sbin` and `/sbin` are deliberately ABSENT. The first draft included them out of habit and
 * the composition gate caught it on its first run — the profile grants neither, so listing them
 * would have put directories on the child's PATH that it cannot read, reintroducing in miniature
 * the exact failure this function fixes. Nothing the pointer asks for lives there.
 */
export const pathFor = (nodePrefix: string, home: string): string =>
  ["/usr/bin", "/bin", join(nodePrefix, "bin"), join(home, ".local", "bin")].join(":");

/**
 * Materialise the profile for one record directory and return how to launch inside it.
 *
 * REFUSES rather than degrades when `sandbox-exec` is absent (a non-macOS host, a stripped image).
 * `zettel watch --spawn` on such a host does not spawn at all — which is the correct answer, since
 * the alternative is an unconfined session on a machine whose operator believes it is confined.
 */
export const confine = (recordDir: string, opts: ConfineOpts = {}): Confinement => {
  const hasSandbox = opts.hasSandbox ?? existsSync;
  if (!hasSandbox(SANDBOX_EXEC)) {
    throw new ConfinementUnavailable(
      `${SANDBOX_EXEC} not found — refusing to spawn. Confinement is not optional: a spawned ` +
      `session is remote code execution triggered by anyone who can write a txn (including a ` +
      `git pull). Run without --spawn and answer the pointer yourself.`,
    );
  }

  const scratchRoot = opts.scratchRoot ?? tmpdir();
  mkdirSync(scratchRoot, { recursive: true });
  // One scratch dir PER SPAWN. Two concurrent sessions must not share a writable directory: the
  // profile's whole claim is about what a session can reach, and a shared scratch is a channel.
  const scratch = realOf(mkdtempSync(join(realOf(scratchRoot), "zettel-confine-")));

  const subs: Record<string, string> = {
    "@REPO@": realOf(opts.repo ?? defaultRepo()),
    "@HOME@": realOf(opts.home ?? homedir()),
    "@NODE_PREFIX@": realOf(opts.nodePrefix ?? defaultNodePrefix()),
    "@RECORD@": realOf(recordDir),
    "@SCRATCH@": scratch,
  };

  const read = opts.readTemplate ?? (() => readFileSync(PROFILE_TEMPLATE, "utf8"));
  let profile = read();
  for (const [token, value] of Object.entries(subs)) profile = profile.split(token).join(value);

  // A surviving `@TOKEN@` means a placeholder was added to the template and not to `subs`.
  // `sandbox-exec` would reject it anyway, but it would do so at spawn time with a parse error
  // about a line number; failing here names the actual mistake.
  const leftover = profile.match(/@[A-Z_]+@/);
  if (leftover) throw new Error(`confine: unsubstituted placeholder ${leftover[0]} in ${PROFILE_TEMPLATE}`);

  const profilePath = join(scratch, "confine.sb");
  writeFileSync(profilePath, profile);

  return {
    argv: [SANDBOX_EXEC, "-f", profilePath],
    // TMPDIR is not a nicety: tsx builds a disk cache under it and dies with EPERM in
    // `getDiskCacheIndex` if it points anywhere the profile does not grant.
    env: { TMPDIR: scratch, PATH: pathFor(subs["@NODE_PREFIX@"]!, subs["@HOME@"]!) },
    profilePath,
    scratch,
  };
};
