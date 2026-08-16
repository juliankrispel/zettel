import { displayRoot } from "../../zettel-cli/src/roots.ts";
import type { RootTrouble } from "../../zettel-cli/src/shelf.ts";

// THE SHELF, FOR A PERSON.
//
// `GET /` has always answered with JSON: the list every machine client reads to turn a name into a
// path. It is also the only address a person can be given that is guaranteed not to be a document
// -- every other root path (`/shelf/`, `/documents/`) competes with the document namespace, because
// a folder named `shelf.zettel` legitimately answers to `/shelf/`. So the page and the JSON share
// one URL and are told apart by what the caller asked for.
//
// The page is a STRING BUILT HERE, with its styles inline, and depends on nothing else being built.
// The editor's chrome is served per-document (`/<name>/newsprint.css`), so a stylesheet link would
// have made the shelf depend on a document existing -- and on the surface bundle having been built
// at all. A shelf that cannot be reached when the surface is broken is a shelf that is missing
// exactly when it is needed most.

export interface ShelfDoc {
  readonly name: string;
  readonly path: string;
  /**
   * The seat to open this document as, when one is known for it.
   *
   * NOT decoration: the editor page REFUSES a URL with no `?as=`, because writing requires a
   * name and guessing one is worse than asking. So a shelf that linked to a bare `/<name>/`
   * would hand every reader an error page, and the loop this shelf exists to close would be
   * open again one click later. Absent, the link is still offered -- the page then explains
   * what is missing, which is better than a document omitted from its own shelf.
   */
  readonly seat?: string | null;
}

/** What is wrong with the shelf's INPUTS, as opposed to what is on it. */
export interface ShelfTrouble {
  readonly unreachable: readonly RootTrouble[];
  readonly rootsProblem: string | null;
}

/**
 * Whether this caller wants the page rather than the list.
 *
 * A browser address bar sends `text/html,application/xhtml+xml,...`; `fetch()` and `curl` send the
 * bare wildcard. So the test is an EXPLICIT mention of `text/html`, never a wildcard match: a
 * wildcard means "anything", and answering "anything" with HTML would break every existing client
 * of `GET /` — the editor page here included, which reads the shelf to find its own directory.
 *
 * `q=0` is honoured because it is the one thing a caller can say that explicitly REFUSES html,
 * and a refusal that gets html anyway is worse than no negotiation at all.
 */
export const prefersHtml = (accept: string | undefined): boolean => {
  if (accept === undefined) return false;
  for (const part of accept.split(",")) {
    const [type, ...params] = part.trim().split(";");
    if (type?.trim().toLowerCase() !== "text/html") continue;
    const q = params.map((p) => p.trim()).find((p) => p.toLowerCase().startsWith("q="));
    return q === undefined || Number(q.slice(2)) > 0;
  }
  return false;
};

/**
 * Escaped for HTML text and attribute contexts alike.
 *
 * Document names and paths come from the FILESYSTEM, so they are not a trusted vocabulary: a
 * directory may legitimately be called `a&b<c.zettel`, and on the page that is text, never markup.
 */
const escape = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

/** The document's own path with its root prefix removed, since the root is the heading above it. */
const under = (path: string, root: string): string =>
  path.startsWith(`${root}/`) ? path.slice(root.length + 1) : path;

/** Which configured root holds this document — the longest one that covers it, so nesting is exact. */
const rootOf = (path: string, roots: readonly string[]): string | null => {
  let best: string | null = null;
  for (const root of roots) {
    if ((path === root || path.startsWith(`${root}/`)) && (best === null || root.length > best.length)) best = root;
  }
  return best;
};

// NEWSPRINT'S PALETTE, BY VALUE — and pinned to it by `the shelf is painted in newsprint's own
// palette, not an approximation of it` in shelf-page.test.ts, which fails if these drift from
// newsprint.css. A copy rather than a `<link>` because the editor's chrome is served per document
// (`/<name>/newsprint.css`): linking it would make the shelf depend on a document existing and on
// the surface having been built, and the shelf is most needed exactly when the surface is broken.
// The gate is what makes the copy safe; without it this would rot into a lookalike.
const STYLE = `
  :root {
    color-scheme: light;
    --paper-rgb: 239 235 224;
    --paper-chrome-rgb: 244 240 230;
    --paper-raised-rgb: 255 253 248;
    --ink-rgb: 26 23 18;
    --ink-soft-rgb: 74 65 55;
    --ink-muted-rgb: 141 134 122;
    --accent-rgb: 122 74 31;
    --accent-strong-rgb: 166 94 34;
  }
  :root[data-color-scheme="dark"] {
    color-scheme: dark;
    --paper-rgb: 24 22 19;
    --paper-chrome-rgb: 31 28 24;
    --paper-raised-rgb: 43 39 33;
    --ink-rgb: 238 232 220;
    --ink-soft-rgb: 207 197 183;
    --ink-muted-rgb: 155 147 136;
    --accent-rgb: 213 160 107;
    --accent-strong-rgb: 229 163 94;
  }
  * { box-sizing: border-box; }
  /* The measure is tied to the window, exactly as newsprint does it: a wide desk gets a larger page. */
  html { font-size: clamp(16px, 0.81vw + 10.2px, 25px); }
  body {
    margin: 0;
    background: rgb(var(--paper-rgb));
    color: rgb(var(--ink-rgb));
    font-family: "Iowan Old Style", "Palatino Linotype", Palatino, Charter, Georgia, serif;
    line-height: 1.72;
    font-variant-numeric: oldstyle-nums;
  }
  /* The same chrome strip the editor wears, so arriving here does not feel like leaving the app. */
  header.masthead {
    display: flex; align-items: baseline; justify-content: space-between; gap: 1rem;
    padding: 0.65rem max(1rem, 2vw);
    background: rgb(var(--paper-chrome-rgb));
    border-bottom: 1px solid rgb(var(--accent-rgb) / 0.14);
    box-shadow: inset 0 -0.3rem 0 rgb(var(--ink-rgb) / 0.05);
    font-size: 0.72rem;
    color: rgb(var(--ink-muted-rgb));
    letter-spacing: 0.08em;
    text-transform: lowercase;
  }
  main { max-width: 44rem; margin: 0 auto; padding: 2.5rem max(1rem, 2vw) 4rem; }
  h1 {
    font-size: 1.5rem; font-weight: 600; margin: 0 0 0.2rem;
    color: rgb(var(--ink-rgb)); letter-spacing: 0.01em;
  }
  .count { color: rgb(var(--ink-muted-rgb)); font-size: 0.85rem; margin: 0 0 2.25rem; }
  h2 {
    font-family: "SF Mono", "IBM Plex Mono", Menlo, Consolas, monospace;
    font-size: 0.7rem; font-weight: 500; line-height: 1.4; letter-spacing: 0.06em;
    color: rgb(var(--ink-muted-rgb));
    margin: 2.25rem 0 0.5rem;
  }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid rgb(var(--accent-rgb) / 0.14); }
  li { border-bottom: 1px solid rgb(var(--accent-rgb) / 0.14); }
  a.doc {
    display: flex; gap: 1rem; align-items: baseline; justify-content: space-between;
    padding: 0.65rem 0.5rem;
    text-decoration: none;
    color: rgb(var(--ink-rgb));
    transition: background 90ms ease-out;
  }
  a.doc:hover { background: rgb(var(--paper-raised-rgb)); }
  a.doc:hover .name { color: rgb(var(--accent-strong-rgb)); }
  a.doc:focus-visible { outline: 2px solid rgb(var(--accent-rgb) / 0.7); outline-offset: -2px; }
  .name { font-size: 1.05rem; }
  .where {
    color: rgb(var(--ink-muted-rgb)); text-align: right; white-space: nowrap;
    overflow: hidden; text-overflow: ellipsis;
    font-family: "SF Mono", "IBM Plex Mono", Menlo, Consolas, monospace;
    font-size: 0.72rem; line-height: 1.4;
  }
  .empty, .notice {
    color: rgb(var(--ink-soft-rgb));
    background: rgb(var(--paper-raised-rgb));
    border-left: 2px solid rgb(var(--accent-rgb) / 0.55);
    padding: 1rem 1.15rem;
    font-size: 0.92rem;
  }
  .empty { margin: 0; }
  .notice { margin: 0 0 1.75rem; }
  code {
    font-family: "SF Mono", "IBM Plex Mono", Menlo, Consolas, monospace;
    font-size: 0.85em;
    background: rgb(var(--accent-rgb) / 0.1);
    padding: 0.1em 0.35em; border-radius: 2px;
  }
  @media (max-width: 34rem) {
    a.doc { flex-direction: column; gap: 0.15rem; }
    .where { text-align: left; }
  }
`;

// Resolved BEFORE the page paints, from the same key and onto the same attributes the editor's own
// preflight uses (see newsprint/web/index.html). localStorage is per ORIGIN and every document on
// this server shares one, so a reader who chose dark inside a document gets a dark shelf — without
// this, the one page with no bundle would be the one page that ignored their choice.
const PREFLIGHT = `
(() => {
  let preference = "system";
  try {
    const saved = localStorage.getItem("newsprint:theme");
    if (saved === "system" || saved === "light" || saved === "dark") preference = saved;
  } catch {}
  const dark = preference === "dark"
    || (preference === "system" && matchMedia("(prefers-color-scheme: dark)").matches);
  document.documentElement.dataset.theme = preference;
  document.documentElement.dataset.colorScheme = dark ? "dark" : "light";
})();
`;

/**
 * The shelf as a page: every document on this server, grouped by the folder it was found in.
 *
 * An EMPTY shelf is a real state and a confusing one -- configured roots with nothing under them
 * looks identical to a broken server unless the page says otherwise. It says so, and names the verb
 * that changes it, for the same reason `zettel serve`'s banner does.
 */
export const shelfPage = (
  docs: readonly ShelfDoc[],
  roots: readonly string[],
  trouble: ShelfTrouble,
): string => {
  const groups = new Map<string, ShelfDoc[]>();
  for (const root of roots) groups.set(root, []);
  for (const doc of docs) {
    const root = rootOf(doc.path, roots);
    // A document whose root cannot be identified is still listed, under its own full path, rather
    // than dropped: a shelf that silently omits something it is serving is worse than an odd heading.
    const key = root ?? doc.path;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(doc);
  }

  const sections = [...groups.entries()]
    .filter(([, entries]) => entries.length > 0)
    .map(([root, entries]) => {
      const items = entries.map((doc) => {
        const seat = doc.seat === undefined || doc.seat === null
          ? ""
          : `?as=${encodeURIComponent(doc.seat)}`;
        return `      <li><a class="doc" href="/${encodeURIComponent(doc.name)}/${seat}">` +
          `<span class="name">${escape(doc.name)}</span>` +
          `<span class="where">${escape(under(doc.path, root))}</span></a></li>`;
      }).join("\n");
      return `    <h2>${escape(displayRoot(root))}</h2>\n    <ul>\n${items}\n    </ul>`;
    })
    .join("\n");

  // AN ABSENCE MUST NEVER BE UNEXPLAINED. A shelf that is short because a volume is gone looks
  // exactly like a shelf that is short because nothing is there, and the second is the hardest
  // thing in this tool to diagnose.
  const troubles: string[] = [];
  if (trouble.rootsProblem !== null) {
    troubles.push(
      `<li><strong>Your roots file could not be read.</strong> ${escape(trouble.rootsProblem)} ` +
      "The documents below are the last ones this server could see.</li>",
    );
  }
  for (const t of trouble.unreachable) {
    troubles.push(
      `<li><strong>${escape(displayRoot(t.root))}</strong> could not be read — ${escape(t.reason)} ` +
      "Anything under it is missing from this list.</li>",
    );
  }
  const troubleBlock = troubles.length === 0
    ? ""
    : `    <ul class="trouble">\n      ${troubles.join("\n      ")}\n    </ul>\n`;

  const body = docs.length === 0
    ? `    <p class="empty">No documents yet under ${escape(roots.map(displayRoot).join(", "))}. ` +
      "A folder named <code>&lt;something&gt;.zettel</code> appears here as soon as it exists — " +
      "or add another folder with <code>zettel roots add &lt;dir&gt;</code>.</p>"
    : sections;

  const count = docs.length === 1 ? "1 document" : `${docs.length} documents`;

  // NO SEAT STORED IS A REAL STATE, and on a fresh machine it is the FIRST state: the interactive
  // `init` prompt does not persist what it asked for, so a person can have used the CLI and still
  // have nothing in `identity.json`. Their links here cannot name who they are writing as, and the
  // editor refuses such a URL — so the page says why here, where the click has not happened yet,
  // rather than letting the refusal arrive as a blank error one click later.
  const unseated = docs.length > 0 && docs.every((doc) => doc.seat === undefined || doc.seat === null);
  const notice = unseated
    ? '    <p class="notice">No seat is stored on this machine, so these links cannot say who you are ' +
      "writing as — and the editor refuses a document it cannot name a writer for. Set one with " +
      "<code>zettel seat --global &lt;your-name&gt;</code>, then reload.</p>"
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>documents — zettel</title>
<script>${PREFLIGHT}</script>
<style>${STYLE}</style>
</head>
<body>
  <header class="masthead"><span>zettel</span><span>${docs.length === 0 ? "empty shelf" : count}</span></header>
  <main>
    <h1>your documents</h1>
    <p class="count">${docs.length === 0 ? "nothing on this shelf yet" : `${count} on this server`}</p>
${notice}
${troubleBlock}${body}
  </main>
</body>
</html>
`;
};
