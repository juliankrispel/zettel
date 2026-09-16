// THE FRONT DOOR, FOR A PERSON.
//
// `GET /` has always answered with JSON: the list every machine client reads to turn a name into a
// path. It is also the only address a person can be given that is guaranteed not to be a document
// -- every other root path (`/shelf/`, `/documents/`) competes with the document namespace, because
// a folder named `shelf.zettel` legitimately answers to `/shelf/`. So the page and the JSON share
// one URL and are told apart by what the caller asked for.
//
// The page is a STRING BUILT HERE, with its styles inline, and depends on nothing else being built.
// The editor's chrome is served per-document (`/<name>/newsprint.css`), so a stylesheet link would
// have made the door depend on a document existing -- and on the surface bundle having been built
// at all. A door that cannot be reached when the surface is broken is a door that is missing exactly
// when it is needed most.
//
// Unlike the shelf it replaces, this page does not render root groupings: the documents pane inside
// the editor is the shelf now (spec § 3). This is a FRONT DOOR, not a browse view — its job is to
// get a returning reader back into the record they last held, and to hand a first-time reader one
// clear verb when there is nothing here yet.

/**
 * Whether this caller wants the page rather than the list.
 *
 * A browser address bar sends `text/html,application/xhtml+xml,...`; `fetch()` and `curl` send the
 * bare wildcard. So the test is an EXPLICIT mention of `text/html`, never a wildcard match: a
 * wildcard means "anything", and answering "anything" with HTML would break every existing client
 * of `GET /` — the editor page here included, which reads the shelf to find its own directory.
 *
 * `q=0` is honoured because it is the one thing a caller can say that explicitly REFUSES html, and
 * a refusal that gets html anyway is worse than no negotiation at all.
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

/** Must equal newsprint's web/last-record.ts LAST_RECORD_KEY — a test pins them together.
 *  The key says newsprint, not Colophon: the surface owns its storage prefix (spec § 1). */
export const LAST_RECORD_KEY = "newsprint:last-record";

export interface FrontDoorEntry {
  readonly name: string;
  readonly seat: string | null;
  readonly active: string | null;
}

// Must equal the editor bundle's BIRTH_RECEIPT_PREFIX (main.ts). Butler cannot import the browser
// package at runtime; the front-door gate pins the two strings together, like LAST_RECORD_KEY.
export const BIRTH_RECEIPT_PREFIX = "newsprint:birth-receipt:";
const RECORDS_ROUTE = "/.well-known/zettel/records";

const escapeHtml = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

// THE DOOR OPENS THE READING PAGE. Every way in from here -- a listed record, the jump to the
// last record read, and the landing after a birth -- goes to `/<record>/zoom/`, the quiet shell.
// The margin shell still answers at `/<record>/`; nothing here links to it any more.
const READING_PAGE = "/zoom/";

/** `/a/b/zoom/` for a possibly-nested record name, each segment URI-encoded. */
const recordHref = (name: string, seat: string | null): string => {
  const path = "/" + name.split("/").map(encodeURIComponent).join("/") + READING_PAGE;
  return seat === null ? path : `${path}?as=${encodeURIComponent(seat)}`;
};

// NEWSPRINT'S PALETTE, BY VALUE — a copy rather than a `<link>` because the editor's chrome is
// served per document (`/<name>/newsprint.css`): linking it would make the door depend on a
// document existing and on the surface having been built, and the door is most needed exactly when
// the surface is broken.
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
  main { max-width: 34rem; margin: 0 auto; padding: 4rem max(1rem, 2vw) 4rem; }
  .brand { display: flex; align-items: center; gap: 0.7rem; margin-bottom: 2.5rem; }
  .brand-mark { width: 3.4rem; height: 3.4rem; flex: none; fill: currentColor; }
  h1 { font-size: 2rem; font-weight: 400; margin: 0; letter-spacing: -0.04em; }
  .documents-label {
    font: 0.75rem/1.5 system-ui, sans-serif; font-weight: 400;
    color: rgb(var(--ink-soft-rgb)); margin: 0 0 0.65rem;
  }
  /* Reveal the existing silhouette once; animation never gates navigation or input. */
  @media (prefers-reduced-motion: no-preference) {
    :root[data-launch] .mark-curve { animation: draw-curve 650ms ease-out both; }
    :root[data-launch] .mark-line { animation: draw-line 350ms 450ms ease-out both; }
  }
  @keyframes draw-curve {
    from { clip-path: inset(0 0 100% 0); }
    to { clip-path: inset(0); }
  }
  @keyframes draw-line {
    from { clip-path: inset(0 100% 0 0); }
    to { clip-path: inset(0); }
  }
  #door-status {
    color: rgb(var(--ink-soft-rgb));
    background: rgb(var(--paper-raised-rgb));
    border-left: 2px solid rgb(var(--accent-rgb) / 0.55);
    padding: 1rem 1.15rem;
    font-size: 0.92rem;
    margin: 0 0 1.75rem;
  }
  #door-status:empty { display: none; }
  .empty {
    color: rgb(var(--ink-soft-rgb));
    background: rgb(var(--paper-raised-rgb));
    border-left: 2px solid rgb(var(--accent-rgb) / 0.55);
    padding: 1rem 1.15rem;
    font-size: 0.92rem;
    margin: 0;
  }
  .new-document-form { display: flex; flex-wrap: wrap; align-items: center; gap: 0.55rem; }
  .new-document-form label { width: 100%; color: rgb(var(--ink-rgb)); font-size: 1rem; }
  .new-document-form input {
    flex: 1 1 14rem; min-width: 0; padding: 0.45rem 0.55rem;
    border: 1px solid rgb(var(--accent-rgb) / 0.35); border-radius: 2px;
    background: rgb(var(--paper-rgb)); color: rgb(var(--ink-rgb)); font: inherit;
  }
  .new-document-form button {
    padding: 0.45rem 0.7rem; border: 1px solid rgb(var(--accent-rgb) / 0.45); border-radius: 2px;
    background: none; color: rgb(var(--accent-strong-rgb)); font: inherit; cursor: pointer;
  }
  .new-document-form button:disabled { cursor: default; opacity: 0.5; }
  .new-document-form input:focus-visible,
  .new-document-form button:focus-visible { outline: 2px solid rgb(var(--accent-rgb) / 0.7); outline-offset: 2px; }
  .new-document-status { width: 100%; min-height: 1.5em; margin: 0; color: rgb(var(--ink-soft-rgb)); }
  .empty-terminal { margin: 0.8rem 0 0; }
  ul { list-style: none; margin: 0; padding: 0; border-top: 1px solid rgb(var(--accent-rgb) / 0.14); }
  li { border-bottom: 1px solid rgb(var(--accent-rgb) / 0.14); }
  a.record {
    display: block;
    padding: 0.65rem 0.5rem;
    text-decoration: none;
    color: rgb(var(--ink-rgb));
    font-size: 1.05rem;
    transition: background 90ms ease-out;
  }
  a.record:hover { background: rgb(var(--paper-raised-rgb)); color: rgb(var(--accent-strong-rgb)); }
  a.record:focus-visible { outline: 2px solid rgb(var(--accent-rgb) / 0.7); outline-offset: -2px; }
  code {
    font-family: "SF Mono", "IBM Plex Mono", Menlo, Consolas, monospace;
    font-size: 0.85em;
    background: rgb(var(--accent-rgb) / 0.1);
    padding: 0.1em 0.35em; border-radius: 2px;
  }
`;

// Resolved BEFORE the page paints, from the same key and onto the same attributes the editor's own
// preflight uses (see newsprint/web/index.html). localStorage is per ORIGIN and every document on
// this server shares one, so a reader who chose dark inside a document gets a dark door — without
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
  // The webview's session ends with the window. Returning to Library does not replay the mark.
  try {
    if (sessionStorage.getItem("colophon:launched") === null) {
      sessionStorage.setItem("colophon:launched", "1");
      document.documentElement.dataset.launch = "";
    }
  } catch {} // Storage unavailable: leave a complete, still mark.
})();
`;

/**
 * The front door as a page: a redirect to whichever record you were last in, and a fallback list of
 * every record on this server for everyone else.
 *
 * Sorted by `active` descending, nulls last, ties by name — NOT alphabetically. The-shelf record's
 * lesson: an escape hatch that presents the pile alphabetically preserves the disease in the escape
 * hatch, because the reason you are looking at the fallback list at all is that the redirect above
 * did not know which record you wanted, and the record you actually want is almost always the one
 * that changed most recently.
 */
export const frontDoorPage = (entries: readonly FrontDoorEntry[], birthSeat: string | null = null): string => {
  const sorted = [...entries].sort((a, b) =>
    String(b.active ?? "").localeCompare(String(a.active ?? "")) || a.name.localeCompare(b.name));

  const body = sorted.length === 0
    ? `    <section class="empty">
      <form id="new-document-form" class="new-document-form">
        <label for="new-document-title">New record</label>
        <input id="new-document-title" name="title" type="text" placeholder="Type a headline" autocomplete="off" required>
        <button type="submit">Create</button>
        <p id="new-document-status" class="new-document-status" role="status" aria-live="polite"></p>
      </form>
      <p class="empty-terminal"><code>zettel init &lt;dir&gt;</code> still births a record from the terminal.</p>
    </section>`
    : '    <h2 class="documents-label">Your records</h2>\n    <ul>\n' + sorted.map((e) =>
        `      <li><a class="record" href="${recordHref(e.name, e.seat)}">${escapeHtml(e.name)}</a></li>`,
      ).join("\n") + "\n    </ul>";

  // Choosing a record needs only this fresh name/seat/activity snapshot. The JSON index also
  // computes titles by replaying records; never put that library-wide work before opening one.
  const script = entries.length === 0 ? `<script>
(() => {
  window.dispatchEvent(new Event("colophon:ready"));
  const seat = ${JSON.stringify(birthSeat).replace(/</g, "\\u003c")};
  const form = document.getElementById("new-document-form");
  const title = document.getElementById("new-document-title");
  const status = document.getElementById("new-document-status");
  const submit = form.querySelector("button[type=submit]");
  if (seat === null) {
    submit.disabled = true;
    status.textContent = "choose a seat first — run: zettel seat --global <name>, then reload";
    return;
  }
  window.addEventListener("colophon:prepare-rename", (event) => {
    if (!event.detail) return;
    event.detail.ready = title.value.trim() === "" && !submit.disabled;
    if (event.detail.ready) document.body.inert = true;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const name = title.value.trim();
    if (name === "") return;
    submit.disabled = true;
    status.textContent = "birthing " + name + "…";
    try {
      const res = await fetch(${JSON.stringify(RECORDS_ROUTE)}, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name, seat }),
      });
      const receipt = await res.json();
      if (!res.ok) throw new Error(typeof receipt.error === "string" ? receipt.error : "birth refused (HTTP " + res.status + ")");
      if (typeof receipt.name !== "string" || receipt.name === "") throw new Error("birth returned no record name");
      if (typeof receipt.keyNote === "string" && receipt.keyNote !== "") {
        try { localStorage.setItem(${JSON.stringify(BIRTH_RECEIPT_PREFIX)} + receipt.name, receipt.keyNote); } catch {}
      }
      location.assign("/" + receipt.name.split("/").map(encodeURIComponent).join("/")
        + ${JSON.stringify(READING_PAGE + "?as=")} + encodeURIComponent(seat));
    } catch (error) {
      status.textContent = error instanceof Error ? error.message : String(error);
      submit.disabled = false;
    }
  });
})();
</script>` : `<script>
(async () => {
  window.dispatchEvent(new CustomEvent("colophon:load-progress", { detail: { stage: "library" } }));
  let last = null;
  try { last = localStorage.getItem(${JSON.stringify(LAST_RECORD_KEY)}); } catch {}
  const failed = (message) => {
    document.getElementById("door-status").textContent = message;
    window.dispatchEvent(new CustomEvent("colophon:load-error", { detail: { message } }));
  };
  const entries = ${JSON.stringify(entries).replace(/</g, "\\u003c")};
  const byActive = [...entries].sort((a, b) =>
    String(b.active ?? "").localeCompare(String(a.active ?? "")) || String(a.name).localeCompare(String(b.name)));
  const chosen = entries.find((e) => e.name === last) ?? byActive[0];
  if (chosen.seat == null) {
    failed("no seat is chosen for " + chosen.name + " — run: zettel seat, then reload");
    return;
  }
  window.dispatchEvent(new CustomEvent("colophon:load-progress", { detail: { stage: "selected" } }));
  location.replace("/" + chosen.name.split("/").map(encodeURIComponent).join("/")
    + ${JSON.stringify(READING_PAGE + "?as=")} + encodeURIComponent(chosen.seat));
})();
</script>`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Colophon</title>
<meta name="theme-color" content="#efebe0">
<link rel="manifest" href="/.app/manifest.webmanifest">
<link rel="apple-touch-icon" href="/.app/apple-touch-icon.png">
<link rel="icon" href="/.app/icon-192.png">
<link rel="icon" type="image/svg+xml" href="/.app/colophon.svg">
<script>${PREFLIGHT}</script>
<style>${STYLE}</style>
</head>
<body>
  <main>
    <header class="brand">
      <svg class="brand-mark" viewBox="0 0 512 512" aria-hidden="true" focusable="false">
        <path class="mark-curve" d="M313 75C324 68 334 75 345 89C358 106 365 123 352 136C275 204 203 284 178 351C163 387 169 408 158 411C143 415 125 396 120 377C95 310 155 203 220 140C257 104 294 83 313 75Z"/>
        <path class="mark-line" d="M199 382C229 369 329 344 377 344C393 344 403 356 394 365C351 383 262 403 211 407C191 411 183 392 199 382Z"/>
      </svg>
      <h1>colophon</h1>
    </header>
    <p id="door-status"></p>
${body}
  </main>
  ${script}
</body>
</html>
`;
};

/**
 * WHAT A RELAY SAYS TO A BROWSER.
 *
 * A relay is a store-and-forward mailbox, not a place to read or write records: it holds one
 * append-only mailbox per record id, serves them to whoever knows the id, and can read nothing a
 * record sealed. A person who opens its URL should learn exactly that and leave — so this page
 * offers no field, no button and no instruction, because every one of those would be a lie about
 * what is behind it.
 *
 * Deliberately not the 404 the alternative design suggested: an operator checking their own
 * deployment deserves a plain "yes, this is a relay, and it is up" rather than a page that reads
 * as a broken host.
 */
export const relayPage = (): string => `<!doctype html>
<html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>Colophon relay</title>
<style>
  :root { color-scheme: light dark; }
  body { margin: 0; min-height: 100svh; display: grid; place-items: center;
         font: 16px/1.6 ui-serif, Georgia, serif; padding: 24px; }
  main { max-width: 34rem; }
  h1 { font-size: 1.25rem; margin: 0 0 .75rem; }
  p { margin: 0 0 .75rem; opacity: .8; }
</style></head>
<body><main>
  <h1>Colophon relay</h1>
  <p>This is a mailbox server. It carries signed transactions between hosts that cannot reach each
     other directly, and holds nothing you can read here — a sealed record is ciphertext to it.</p>
  <p>There is nothing to open on this page. Records are read in Colophon, on your own machine.</p>
</main></body></html>
`;

