import { displayRoot } from "../../zettel-cli/src/roots.ts";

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

const STYLE = `
  :root { color-scheme: light dark; --ink: #1a1a1a; --dim: #6b6b6b; --rule: #e0ddd6; --paper: #fdfcf9; --link: #1a4f8a; }
  @media (prefers-color-scheme: dark) {
    :root { --ink: #e8e6e1; --dim: #96938c; --rule: #33312c; --paper: #16150f; --link: #8ab4e8; }
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; padding: 3rem 1.5rem 4rem; background: var(--paper); color: var(--ink);
    font: 16px/1.55 ui-serif, Georgia, "Times New Roman", serif;
  }
  main { max-width: 42rem; margin: 0 auto; }
  h1 { font-size: 1.35rem; font-weight: 600; margin: 0 0 0.25rem; letter-spacing: 0.01em; }
  .count { color: var(--dim); font-size: 0.9rem; margin: 0 0 2rem; }
  h2 {
    font: 500 0.78rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace;
    color: var(--dim); margin: 2rem 0 0.6rem; text-transform: none; letter-spacing: 0.02em;
  }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid var(--rule); }
  li { border-bottom: 1px solid var(--rule); }
  a.doc {
    display: flex; gap: 1rem; align-items: baseline; justify-content: space-between;
    padding: 0.7rem 0.4rem; text-decoration: none; color: var(--link);
  }
  a.doc:hover, a.doc:focus { background: color-mix(in srgb, var(--link) 8%, transparent); outline: none; }
  a.doc:focus-visible { outline: 2px solid var(--link); outline-offset: -2px; }
  .name { font-weight: 500; }
  .where { color: var(--dim); font: 0.8rem/1.4 ui-monospace, SFMono-Regular, Menlo, monospace; text-align: right; }
  .empty { color: var(--dim); border: 1px dashed var(--rule); padding: 1.25rem; border-radius: 3px; }
  .notice { color: var(--ink); background: color-mix(in srgb, var(--link) 7%, transparent); border-left: 3px solid var(--link); padding: 0.8rem 1rem; margin: 0 0 1.5rem; font-size: 0.92rem; }
  code { font: 0.85em ui-monospace, SFMono-Regular, Menlo, monospace; background: var(--rule); padding: 0.1em 0.35em; border-radius: 3px; }
`;

/**
 * The shelf as a page: every document on this server, grouped by the folder it was found in.
 *
 * An EMPTY shelf is a real state and a confusing one -- configured roots with nothing under them
 * looks identical to a broken server unless the page says otherwise. It says so, and names the verb
 * that changes it, for the same reason `zettel serve`'s banner does.
 */
export const shelfPage = (docs: readonly ShelfDoc[], roots: readonly string[]): string => {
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
<title>your documents</title>
<style>${STYLE}</style>
</head>
<body>
  <main>
    <h1>your documents</h1>
    <p class="count">${docs.length === 0 ? "nothing on this shelf yet" : `${count} on this server`}</p>
${notice}
${body}
  </main>
</body>
</html>
`;
};
