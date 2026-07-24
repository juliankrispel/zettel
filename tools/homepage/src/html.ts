// Zero-dep HTML utilities for the homepage record loop: entity decode/encode and the
// golden-gate normalizer. No parser dependency -- the page is hand-authored and regular; a
// small tokenizer (in extract.ts) reads it. Everything here is pure string work.

// ---- entities --------------------------------------------------------------

const NAMED: Record<string, string> = {
  amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  mdash: "—", ndash: "–", hellip: "…", times: "×",
  rarr: "→", equiv: "≡", sect: "§", copy: "©",
};

// Decode HTML entities: named (&amp;), decimal (&#39;), hex (&#x2014;).
export const decodeEntities = (s: string): string =>
  s.replace(/&(#x?[0-9a-fA-F]+|[a-zA-Z]+);/g, (m, body: string) => {
    if (body[0] === "#") {
      const code = body[1] === "x" || body[1] === "X" ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return NAMED[body] ?? m;
  });

// Encode text for HTML body content (minimal, matching the page's own conventions).
export const encodeText = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

// Encode a double-quoted attribute value. The page uses &#39; for apostrophes inside data-g;
// the normalizer decodes symmetrically, so this need only be VALID, not identical.
export const encodeAttr = (s: string): string =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/'/g, "&#39;");

// ---- the golden normalizer -------------------------------------------------

const OPEN = "", CLOSE = ""; // private-use sentinel delimiters (never in content)

// Compare two HTML strings for SEMANTIC equality: identical tag structure, attributes
// (entity-decoded), and text (whitespace-collapsed) -- tolerant of the accidental structure
// the page's source formatting carries (indentation between tags) and of entity spelling.
// <pre> interiors are EXEMPT: whitespace is content inside a listing, compared byte-for-byte.
//
// Each rule is a documented finding about accidental vs. essential structure (Phase-3 report):
//   1. <pre> interiors are protected verbatim (listing whitespace + markup is content).
//   2. inter-tag whitespace (>\s+<) is accidental source indentation -> removed.
//   3. remaining ASCII-whitespace runs collapse to a single space (word spaces survive;
//      the source has no double spaces in text). U+00A0 (&nbsp;) is NOT collapsed.
//   4. entities are decoded on both sides so spelling is accidental, the character essential.
export const normalizeHtml = (html: string): string => {
  const pres: string[] = [];
  let s = html.replace(/<pre>([\s\S]*?)<\/pre>/g, (_m, inner: string) => {
    pres.push(inner);
    return `<pre>${OPEN}${pres.length - 1}${CLOSE}</pre>`;
  });
  s = s.replace(/>[ \t\r\n]+</g, "><");       // 2
  s = s.replace(/[ \t\r\n]+/g, " ");           // 3 (ASCII whitespace only; keeps U+00A0)
  s = decodeEntities(s).trim();                // 4
  s = s.replace(new RegExp(`${OPEN}(\\d+)${CLOSE}`, "g"), (_m, i: string) => pres[Number(i)]!);
  return s;
};

// Convenience for the gate: are two HTML documents golden-equal?
export const goldenEqual = (a: string, b: string): boolean => normalizeHtml(a) === normalizeHtml(b);
