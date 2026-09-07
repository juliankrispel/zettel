import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { BUILD_SHA, PKG_VERSION } from "./paths.ts";

// WHICH BUILD AM I RUNNING, AND IS IT THE ONE I AM READING?
//
// Filed as task-board row 42 on 2026-08-12. The installed CLI predated `main`; `package.json`
// said `0.1.0` in both places, so the field built to tell them apart could not; and
// `zettel --version` did not exist, so the question fell through to the front page and exited
// 0. An agent checking whether a fix had shipped read help text older than the fix and
// reported a closed defect as open. The same stale binary was also missing that fix's
// anchor-damage receipt, so a safety mechanism the repository believed it had was absent
// exactly where people type.
//
// Two pieces, and the second is the one that matters: `--version` answers the question when
// asked, and the warning answers it when NOT asked — because nobody runs `--version`, they run
// `revise --help` and believe it.

const git = (args: readonly string[], cwd: string): string | null => {
  try {
    return execFileSync("git", [...args], {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
  } catch {
    return null;
  }
};


/**
 * Is this checkout the one that BUILDS this binary, rather than one that merely uses it?
 *
 * Row 54. Without this, any enclosing Git checkout was treated as a candidate Zettel source, so
 * a consumer repository holding a record — the intended use — was told on every command that its
 * correct install could not be trusted. The warning is addressed to someone reading Zettel's own
 * `--help` while verifying a fix in Zettel's own source; nowhere else can it be acted on, and a
 * warning nobody can act on is how the one that matters gets ignored.
 *
 * Identity by build manifest rather than by shared history: "does this tree contain the commit"
 * cannot tell an unrelated repository from a source checkout that simply has not fetched the
 * branch the binary was built from — and that second case is exactly when the warning is most
 * worth printing.
 */
const isZettelSource = (root: string): boolean => {
  try {
    const manifest = readFileSync(join(root, "tools", "zettel-cli", "package.json"), "utf8");
    return (JSON.parse(manifest) as { name?: unknown }).name === "zettel";
  } catch {
    return false; // No manifest, or unreadable/!JSON: not something we can claim to be behind.
  }
};

/** `zettel 0.1.0 (a03de9e)` — or `(source)` when there is no build to name. */
export const version = PKG_VERSION;

export const versionLine = (): string => `zettel ${PKG_VERSION} (${BUILD_SHA})`;

/**
 * One line for stderr when this binary is behind the checkout it is being run inside, or null.
 *
 * NEVER stdout: `remove` echoes removed bytes there and the payload owns EOF, so a stray line
 * would turn an exact echo into a near-copy — the quiet corruption that echo exists to expose.
 *
 * Scoped to commits touching `tools/` and `packages/` rather than to HEAD. Editing a record or
 * a document must not nag; only a change that could alter what this binary does should. That
 * scoping is the whole reason this can afford to run unasked — measured at ~30ms against a CLI
 * that spends 8.5s building a reading.
 */
export const stalenessWarning = (
  cwd: string = process.cwd(),
  // The stamp is a PARAMETER rather than a closed-over constant purely so this function is
  // testable: BUILD_SHA is an imported binding fixed at build time, so with it hard-wired the
  // interesting cases — a sha this checkout has never seen, a build several commits behind —
  // could only be "tested" by asserting what git does, which tests git and not this. Defaults
  // to BUILD_SHA, so every real caller is unchanged.
  stamp: string = BUILD_SHA,
): string | null => {
  // Source mode has no build to be stale, and an unknown stamp cannot be compared to anything.
  if (stamp === "source" || stamp === "unknown") return null;
  const sha = stamp.replace(/-dirty$/, "");
  const dirty = stamp.endsWith("-dirty");

  const root = git(["rev-parse", "--show-toplevel"], cwd);
  if (root === null) return null; // Not inside a checkout: nothing to be behind.
  if (!isZettelSource(root)) return null; // Someone else's repository: not ours to grade.

  const say = (body: string): string =>
    `zettel: ${body}\nzettel: running ${stamp}, checkout ${root} is at ` +
    `${git(["rev-parse", "--short", "HEAD"], root) ?? "?"}. ` +
    `Reinstall before trusting --help or verifying a fix.`;

  // A build from a commit this checkout has never seen is not "behind" — it is unrelated, and
  // saying "behind" would be a guess. Distinguish rather than lump.
  if (git(["cat-file", "-e", `${sha}^{commit}`], root) === null) {
    return say(`this binary was built from commit ${sha}, which this checkout does not contain`);
  }

  const behind = git(["log", "--oneline", `${sha}..HEAD`, "--", "tools", "packages"], root);
  if (behind === null || behind === "") {
    // Up to date on the code that matters. A dirty build is still worth one word, because its
    // sha names a commit whose contents are not what was actually built.
    return dirty ? say(`this binary was built from a DIRTY tree at ${sha}`) : null;
  }

  const count = behind.split("\n").filter(Boolean).length;
  return say(
    `this binary is ${count} commit${count === 1 ? "" : "s"} behind on tools/ and packages/`,
  );
};
