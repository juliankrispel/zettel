import { resolve } from "node:path";
import { candidatesFor } from "./shelf.ts";

// WHERE IS THE SERVER, AND WHICH DOCUMENT AM I ASKING IT ABOUT — one module, because the answer
// is the same for every verb and five copies of it would be five chances to disagree.
//
// The flag names an ORIGIN and nothing else. It never carries the document, because the verb
// already has the document: it takes a `<dir>`. Letting the caller supply the name too would give
// one place two addresses, and two addresses can disagree — `--server .../thesis` beside a dir of
// `margin.zettel` is a defect you can make unconstructible instead of validating at runtime.
// The name is DERIVED, through the same `shelf.ts` call the server names itself through.

/** How the server's address was found. The banner says this out loud. */
export type ServerSource = "flag" | "env";

export interface ServerAddress {
  /** Scheme, host and port. Never a path. */
  readonly origin: string;
  readonly source: ServerSource;
  /** The base URL for one document: origin + its name. Callers append `/doc`, `/events`, … */
  readonly baseFor: (dir: string) => string;
}

/** Human words for how it was found, for the banner and for refusals. */
export const sourceLabel = (source: ServerSource): string =>
  source === "flag" ? "--server" : "ZETTEL_SERVER";

// NO `zettel: ` PREFIX HERE. The top-level handler adds one, and adding a second produced
// `zettel: zettel: --server "…" is not a URL.` — visible in help-examples' output the first time
// this refusal fired for real.
const refuse = (message: string): never => {
  throw new Error(message);
};

/**
 * An origin, or a refusal naming what was wrong with it.
 *
 * A path is refused rather than trimmed. Trimming would accept `--server http://host/thesis` while
 * watching `margin.zettel` and silently talk about the wrong document — the exact disagreement
 * this signature exists to prevent. Refusing says which half to delete.
 */
export const originOf = (raw: string, source: ServerSource): string => {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return refuse(`${sourceLabel(source)} ${JSON.stringify(raw)} is not a URL. Give an origin, like http://127.0.0.1:PORT.`);
  }
  if (url.pathname !== "/" && url.pathname !== "") {
    return refuse(
      `${sourceLabel(source)} ${JSON.stringify(raw)} names a document as well as a server. ` +
      "Give the origin only — the document comes from the directory you passed. " +
      `Try ${JSON.stringify(url.origin)}.`,
    );
  }
  if (url.search !== "" || url.hash !== "") {
    return refuse(`${sourceLabel(source)} ${JSON.stringify(raw)} carries a query or fragment. Give the origin only.`);
  }
  return url.origin;
};

/**
 * `--server <origin>` → `ZETTEL_SERVER` → *(the discovery file, then starting one — neither built
 * yet; see docs/superpowers/plans/2026-08-13-one-window-test-translation.md)*.
 *
 * **Each step falls through only on ABSENCE.** A step that is present but unusable REFUSES: a
 * typo'd `--server` must never quietly fall through and start talking to a different server than
 * the caller named. Absence refuses; it never substitutes.
 */
export const resolveServer = (
  flag: string | null,
  env: NodeJS.ProcessEnv = process.env,
): ServerAddress | null => {
  const fromEnv = (env["ZETTEL_SERVER"] ?? "").trim();
  const found: { raw: string; source: ServerSource } | null =
    flag !== null && flag.trim() !== "" ? { raw: flag.trim(), source: "flag" }
    : fromEnv !== "" ? { raw: fromEnv, source: "env" }
    : null;
  if (found === null) return null;
  const origin = originOf(found.raw, found.source);
  return {
    origin,
    source: found.source,
    baseFor: (dir: string) => `${origin}/${candidatesFor(resolve(dir))[0]!}`,
  };
};

/** The one-document base, or null when no server was named at all. */
export const serverBaseFor = (flag: string | null, dir: string, env?: NodeJS.ProcessEnv): string | null =>
  resolveServer(flag, env)?.baseFor(dir) ?? null;
