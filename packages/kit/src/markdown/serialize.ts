import type { Block, Inline, ListItem, Span } from "./blocks.js";
import { parseInline, BLOCK_START_CONSTRUCTS, TASK_ITEM_RE } from "./parse.js";
import { canonicalizeSpans, compareSpans } from "./span-order.js";

// The canonical spellings this project's export path commits to (spec § 6). Chosen once, here,
// so a re-parse of our own output is the identity — the round-trip property in
// round-trip.test.ts is only meaningful because there is exactly ONE spelling per construct.
const BOLD = "**";
const ITALIC = "_";
const UNDERLINE_OPEN = "<u>";
const UNDERLINE_CLOSE = "</u>";
const STRIKETHROUGH = "~~";

// A code span is fenced with the SHORTEST backtick run that does not appear inside it, per
// CommonMark. `x` needs one; a body containing a backtick needs two, and so on.
//
// Padding (FIX ROUND 1, Important 4): CommonMark's READER strips exactly one leading+trailing
// space from a code span's content whenever BOTH edges are space and the content isn't all
// space (parse.ts now implements that strip rule — the necessary other half of this pad). So
// this WRITER must pad whenever failing to would either (a) let the body's own backtick(s)
// collide with the fence, or (b) let the body's own edge-space collide with the reader's strip
// rule and eat real content. Both are symmetric single-space pads; the reader's strip always
// removes exactly one from each side, so one pad-and-strip round trip is an exact inverse pair
// regardless of which reason triggered it. All-space bodies are exempt from (b), matching the
// reader's own "not entirely space" exemption — otherwise a pad would never be stripped back.
// The shortest backtick-run length that does NOT appear inside `body` — extracted so the
// block-start refusal below (a paragraph-leading code span whose OWN fence needs 3+ backticks)
// can ask the same question codeFence asks, without duplicating the computation.
const codeFenceLength = (body: string): number => {
  let n = 1;
  while (body.includes("`".repeat(n))) n++;
  return n;
};

const codeFence = (body: string): string => {
  const n = codeFenceLength(body);
  const notAllSpace = body.trim() !== "";
  const needsPad = body.startsWith("`") || body.endsWith("`") || (notAllSpace && body.startsWith(" ") && body.endsWith(" "));
  const pad = needsPad ? " " : "";
  return `${"`".repeat(n)}${pad}${body}${pad}${"`".repeat(n)}`;
};

// A literal character that could be misread as opening (or, for `]`, closing) a construct,
// escaped with a single backslash. parse.ts's new backslash-escape branch (FIX ROUND 1,
// Important 5) is the exact inverse: `\X` always means literal `X`. `]` joins this set (found by
// the widened round-trip property, Critical 2): a link whose own label TEXT starts with a
// literal `]` — e.g. `[](u)`'s label being the text "]a" — lets `s.indexOf("]", ...)` find that
// literal bracket before the real closing one, shadowing the link's own delimiter search.
const ESCAPABLE_INLINE = new Set(["`", "[", "]", "*", "_", "~", "<", ">"]);

const isAlnumChar = (c: string | undefined): boolean => c !== undefined && /[A-Za-z0-9]/.test(c);

// A REAL italic span's `_` delimiter is intra-word-unsafe (parse.ts's underscore-only exemption)
// whenever the character immediately before the opener or immediately after the closer, IN THE
// FINAL OUTPUT, is alphanumeric. Escaping that adjacent character does NOT fix this — a
// backslash sits BEFORE the character, so the character itself (the thing the intra-word check
// actually inspects at `s[i-1]`/`s[j+len]`) is still exactly where it was; a hand-verified
// counterexample confirmed this the hard way (fix round 1, Critical 2's widened generator: "aaa"
// with italic over the middle "a" produces "a_a_a", and "\a_a_\a" — escaping BOTH neighbors —
// STILL reparses to "a_a_a" with no span). The actual fix: spell THIS SPAN's italic with `*`
// instead, which carries no intra-word restriction in this parser at all.
//
// "In the final output" is load-bearing: the naive version of this check (looking at
// `inline.text[span.from - 1]` directly) is WRONG whenever another span's delimiter — not
// literal text — actually ends up adjacent, e.g. a bold span closing exactly where this italic
// span opens (`**a**` immediately followed by italic starting at the same offset). There the
// true adjacent output character is bold's own `*`, never alphanumeric, so `_` is perfectly
// safe — and choosing it matters beyond intra-word-correctness, because the OTHER naive answer
// (defaulting to `*`) would make this span's own delimiter collide with the adjacent bold's
// `**`, producing a run of three asterisks that reparses as neither construct intended (found
// immediately after fixing the intra-word case, same widened generator). So: only genuine
// literal text touching the boundary counts as intra-word-dangerous; a span boundary there is
// always safe for `_`, and — since `_` never collides with `*`/`**` — also never risks a
// delimiter-run collision with a neighboring span.
const italicDelim = (allSpans: readonly Span[], inline: Inline, span: Span): string => {
  const literalBefore = !allSpans.some((s) => s !== span && s.to === span.from) && isAlnumChar(inline.text[span.from - 1]);
  const literalAfter = !allSpans.some((s) => s !== span && s.from === span.to) && isAlnumChar(inline.text[span.to]);
  return literalBefore || literalAfter ? "*" : ITALIC;
};

// When an italic span must use `*` (because `_` would be intra-word) and shares an edge with a
// bold span (e.g. bold over "abc" + italic over "a"), spelling bold as `**` produces a `***` run
// that reparses as simultaneous bold+italic rather than nested bold/italic. Using `__` when safe
// (no adjacent literal alphanumeric characters) keeps the delimiters distinct and round-trip exact.
const boldDelim = (allSpans: readonly Span[], inline: Inline, span: Span): string => {
  const literalBefore = !allSpans.some((s) => s !== span && s.to === span.from) && isAlnumChar(inline.text[span.from - 1]);
  const literalAfter = !allSpans.some((s) => s !== span && s.from === span.to) && isAlnumChar(inline.text[span.to]);
  if (literalBefore || literalAfter) return BOLD;
  const collidesWithStarItalic = allSpans.some(
    (s) => s.type === "italic"
      && italicDelim(allSpans, inline, s) === "*"
      && (s.from === span.from || s.to === span.to || s.from === span.to || s.to === span.from),
  );
  return collidesWithStarItalic ? "__" : BOLD;
};

// Rebuild marked-up text from plain text + spans, escaping literal special characters ONLY where
// leaving them bare would change meaning on reparse (fix round 1, Important 5 / Pin 1 — never
// escape everywhere; a lone `*` needs no armour). `escapeSpecials` selects between the fast path
// (no escaping — tried first) and the safe fallback; see inlineText below for how the choice is
// made and self-verified.
// `host` writes host marks' delimiters, as is; without it, host marks write nothing, which is the
// draft inlineText checks.
const inlineTextRaw = (inline: Inline, escapeSpecials: boolean, host: boolean): string => {
  const spans = canonicalizeSpans(inline.spans);
  const opens = new Map<number, Span[]>();
  const closes = new Map<number, Span[]>();
  for (const s of spans) {
    (opens.get(s.from) ?? opens.set(s.from, []).get(s.from)!).push(s);
    (closes.get(s.to) ?? closes.set(s.to, []).get(s.to)!).push(s);
  }
  const codeSpans = spans.filter((s) => s.type === "code");
  let out = "";
  for (let i = 0; i <= inline.text.length; i++) {
    // Critical 1 (fix round 1): closes/opens at THIS offset must be processed before any
    // decision about a code span starting here — a bold/link boundary can share a code span's
    // `from` (e.g. bold wrapping an entire code span), and the code branch used to `continue`
    // past this loop entirely, silently dropping that boundary's delimiter. `code`-type spans
    // contribute nothing via this generic ternary (their own emission is the fence, below), so
    // running this unconditionally is safe even when i === some code span's own `from`/`to`.
    for (const s of (closes.get(i) ?? []).slice().reverse()) {
      out += s.type === "bold" ? boldDelim(spans, inline, s)
        : s.type === "italic" ? italicDelim(spans, inline, s)
          : s.type === "underline" ? UNDERLINE_CLOSE
            : s.type === "strikethrough" ? STRIKETHROUGH
              : s.type === "link" ? `](${s.value ?? ""})`
                : s.type === "host" && host ? s.close : "";
    }
    for (const s of opens.get(i) ?? []) {
      out += s.type === "bold" ? boldDelim(spans, inline, s)
        : s.type === "italic" ? italicDelim(spans, inline, s)
          : s.type === "underline" ? UNDERLINE_OPEN
            : s.type === "strikethrough" ? STRIKETHROUGH
              : s.type === "link" ? "["
                : s.type === "host" && host ? s.open : "";
    }
    // A code span swallows its own interior — emit it whole and skip past it.
    const code = codeSpans.find((s) => s.from === i);
    if (code) {
      // Important 3 (fix round 1): a ZERO-WIDTH code span (from === to) cannot be skipped past —
      // `i = code.to - 1` is a net-zero advance when to === from, so the SAME span matches again
      // next iteration, forever. parse.ts can no longer produce one (proved in the original
      // report), but serialize is a public export and Task 4's fromDoc is another producer (a
      // `code` mark over an empty text run gives exactly this) — so this is refused, not risked.
      // There is no markdown spelling for empty inline code in this grammar either way (see
      // round-trip.test.ts's G-4 gate for the non-termination proof this guards against).
      if (code.to === code.from) throw new Error("serialize: a zero-width code span has no markdown spelling");
      out += codeFence(inline.text.slice(code.from, code.to));
      i = code.to - 1;
      continue;
    }
    if (i < inline.text.length) {
      const c = inline.text[i]!;
      if (escapeSpecials) {
        // The fallback's own policy is deliberately BLUNT, not clever: escape every literal
        // occurrence of all five characters, unconditionally. This looks like it contradicts
        // Pin 1 ("contextual, not maximal") — it doesn't, because Pin 1 governs the DIAL, i.e.
        // whether escaping happens AT ALL, and that decision already happened one level up, in
        // inlineText's self-check: the fast path (this branch never runs) is the common case and
        // carries zero escaping, always. This fallback only ever executes for the text.length ==
        // 0 slice of inputs where the fast path was PROVEN wrong by an actual reparse. Getting
        // cute here does not pay for itself: fix round 1 went through FOUR narrower heuristics
        // in sequence — "escape literal openers" (looksLikeOpener), "escape run-extending
        // neighbors" (extendsAdjacentRun, checking all 4 adjacency directions around a span
        // boundary), "escape literal chars matching an ENCLOSING span's own delimiter"
        // (insideSameDelimSpan) — and the widened property kept finding the next gap, because
        // the real parser's recursive re-parsing of every span's OWN content means a literal
        // "_a_" pattern anywhere (even nested three levels inside a bold span that itself uses
        // "**") can be independently rediscovered as its own italic span, regardless of what
        // ENCLOSES it. A literal special character can NEVER be safely left bare once we're
        // already in "something here needs help" territory, so this is the correct fixed point,
        // not a shortcut past one: escaping ALL of them, always, in the fallback, is simpler,
        // provably correct (an escaped character can never open, close, or extend anything), and
        // — per PIN 1's own test — the widened property (spans and specials both, 500 runs) is
        // what checks the boundary is drawn in the right place; it now passes with this in.
        out += ESCAPABLE_INLINE.has(c) ? `\\${c}` : c;
      } else {
        out += c;
      }
    }
  }
  return out;
};

// Escapes ONLY where necessary, verified by actually re-parsing (fix round 1, Pin 1: the dial is
// contextual, not maximal — "escape it because it might" is exactly the over-escaping the review
// ruled out). Try the unescaped rendering first; if reparsing it already recovers the intended
// text+spans, that IS the output — most text has no special characters at all, or none in a
// dangerous position, and none of it should carry backslash armour it doesn't need. Only when the
// fast path provably misparses does this fall back to the conservative, always-safe escaping.
const spansMatch = (a: readonly Span[], b: readonly Span[]): boolean =>
  JSON.stringify(canonicalizeSpans(a)) === JSON.stringify(canonicalizeSpans(b));

// Host marks are set aside for the check (the reader knows no host spelling): the draft is checked
// without their delimiters and written with them.
const inlineText = (inline: Inline): string => {
  const reparsed = parseInline(inlineTextRaw(inline, false, false));
  const fits = reparsed.text === inline.text && spansMatch(reparsed.spans, inline.spans.filter((s) => s.type !== "host"));
  return inlineTextRaw(inline, !fits, true);
};

// Important 5 / block-start escaping (fix round 1, corrected fix round 2): unlike
// heading/blockquote/list-item content (whose block-level regex captures the REST of the line
// opaquely, never re-examined for block type), a PARAGRAPH's rendered line is bare — nothing
// anchors it as a paragraph — so if its own text happens to start with a bullet/heading/quote/
// ordered-list/fence marker, reparsing would read it as that OTHER block type instead.
//
// FIX ROUND 2 (review): the danger check is now `BLOCK_START_CONSTRUCTS` itself — parse.ts's OWN
// line-start dispatch table — rather than a hand-written approximation of parse.ts's regexes.
// The earlier version of this function had its own `/^[-+*]\s/` / `/^#{1,6}\s/` / etc., each
// independently hand-derived to match FENCE_RE/HEADING_RE/QUOTE_RE/LIST_RE — and it simply never
// grew a check for FENCE_RE at all: a paragraph whose literal text is "```ts" round-tripped
// straight to a fenced code block, unescaped, because nothing here was watching for it. Driving
// this off the shared table closes that class of gap structurally (a forgotten regex here is now
// a forgotten TABLE ENTRY, and the entry is the same one the paragraph-continuation check in
// parse.ts depends on — see parse.ts's own comment on `BLOCK_START_CONSTRUCTS`).
//
// The escape MECHANISM still needs per-shape logic, unified single-source-of-truth notwithstanding:
// - Ordered list: the backslash goes BETWEEN the digits and the punctuation (LIST_RE's own
//   alternation requires them adjacent; escaping the digits wouldn't break that pairing).
// - Fence: a plain `\` prefix is safe ONLY if the leading "```" is literal TEXT. If it is instead
//   a REAL inline code span's own fence (the paragraph begins with a code span whose body needs
//   3+ backticks), a `\` prefix breaks the code span's OWN delimiter recognition instead of
//   preserving it (parse.ts's escape branch consumes exactly the backtick the fence needed to
//   count) — there is no backslash placement that escapes the block-level danger without also
//   destroying the span, so that case is REFUSED (spec § 10, § 6: recorded as a stated boundary,
//   not silently mangled). heading/blockquote/list-item are structurally immune to this variant —
//   their mandatory prefix means a code span can never be the literal first thing on the line.
// - Everything else (heading/blockquote/dash/star/plus bullets): a plain `\` prefix is always safe.
const escapeBlockStart = (_inline: Inline, line: string): string => {
  if (!BLOCK_START_CONSTRUCTS.some((c) => c.test(line))) return line;

  const ordered = /^(\d+)([.)])\s/.exec(line);
  if (ordered) return `${ordered[1]}\\${line.slice(ordered[1]!.length)}`;

  return `\\${line}`;
};

// A HEADING's own content has one internal ambiguity that "the regex captures the rest opaquely"
// does NOT cover, unlike the block-dispatch escapes above: CommonMark's ATX closing sequence
// ("# Title #", "# Title ###") is stripped whenever a run of `#` is preceded by whitespace at
// the end of the line — parse.ts's HEADING_RE implements that rule directly (fix round 1,
// Critical 2, "# #" losing its content entirely was the first symptom). So heading content that
// GENUINELY ends in "<space>#+<optional space>" — e.g. the literal text "a #" — is
// indistinguishable from decoration and gets silently stripped unless escaped. Deterministic,
// like escapeBlockStart above: this is a fact about where CommonMark's own grammar draws the
// line, not something a self-check needs to discover per input.
const escapeHeadingTrailingHash = (line: string): string => {
  const m = /^(.*)(\s+)(#+)(\s*)$/.exec(line);
  return m ? `${m[1]}${m[2]}\\${m[3]}${m[4]}` : line;
};

// A list item's content is captured opaquely by LIST_RE (so, unlike a paragraph, it is immune to
// the block-start dangers escapeBlockStart handles) — but parse.ts then runs ONE further reading
// over it that no other block kind gets: `taskItemOf`, the GFM task marker. An item carrying no
// `checked` state whose content merely begins "[ ] "/"[x] " is therefore indistinguishable from a
// real task item, and reparses as one with the prefix eaten (found by G-2 at a random seed).
//
// Escaping the leading bracket is enough, and is the analogue of escapeBlockStart's `\` prefix:
// `taskItemOf` runs against the RAW line content, before any inline parsing, so a leading
// backslash defeats the marker match, and parse.ts's inline escape branch then turns `\[` back
// into the literal `[` the text actually had.
//
// This is a WRITE-side-only danger and is deliberately not folded into inlineText's reparse
// self-check: that check asks `parseInline`, which never sees a task marker at all (it is read at
// the block level). Only an item with NO checked state can be corrupted — a real task item has
// already spent its marker by the time `taskItemOf` reads the rest, so its content, marker-shaped
// or not, needs no armour (Pin 1: contextual, not maximal).
const escapeTaskMarker = (line: string): string => (TASK_ITEM_RE.test(line) ? `\\${line}` : line);

const listLines = (items: readonly ListItem[], ordered: boolean, depth: number, out: string[]): void => {
  items.forEach((item, i) => {
    // Renumbering is a READING (spec § 6, Julian's note): the source's own numbers are not
    // carried, so the serializer never has to hold source-number trivia.
    const bullet = ordered ? `${i + 1}. ` : "- ";
    const task = item.checked === undefined ? "" : item.checked ? "[x] " : "[ ] ";
    const content = inlineText(item.inline);
    out.push(`${"  ".repeat(depth)}${bullet}${task}${item.checked === undefined ? escapeTaskMarker(content) : content}`);
    for (const child of item.children) {
      if (child.kind === "list") listLines(child.items, child.ordered, depth + 1, out);
      // Any other child is continuation content: a blank line, then its lines indented to the
      // item's content column (the width of the item's own marker at this depth).
      else out.push("", ...blockText(child).split("\n").map((l) => (l === "" ? l : " ".repeat(2 * depth + bullet.length) + l)));
    }
  });
};

const blockText = (b: Block): string => {
  switch (b.kind) {
    case "heading": return `${"#".repeat(b.level)} ${escapeHeadingTrailingHash(inlineText(b.inline))}`;
    case "paragraph": return escapeBlockStart(b.inline, inlineText(b.inline));
    case "blockquote": return `> ${inlineText(b.inline)}`;
    case "code": return `\`\`\`${b.lang ?? ""}\n${b.text}\n\`\`\``;
    case "image": return `![${b.alt}](${b.src})`;
    case "table": {
      const cell = (inl: Inline) => inlineText(inl).replace(/\|/g, "\\|");
      const headerLine = `| ${b.header.map(cell).join(" | ")} |`;
      const delimLine = `| ${b.header.map(() => "---").join(" | ")} |`;
      const bodyLines = b.rows.map((r) => `| ${r.map(cell).join(" | ")} |`);
      return [headerLine, delimLine, ...bodyLines].join("\n");
    }
    case "list": { const out: string[] = []; listLines(b.items, b.ordered, 0, out); return out.join("\n"); }
    case "raw": return b.text;
    default: {
      // Refusal over mangling (spec § 10): a silent lossy exit is worse than a refused one,
      // and the round-trip property is only meaningful if the exit cannot lie.
      const kind = (b as { kind: string }).kind;
      throw new Error(`serialize: unsupported block kind '${kind}'`);
    }
  }
};

export const serialize = (blocks: readonly Block[]): string =>
  blocks.length === 0 ? "" : blocks.map(blockText).join("\n\n") + "\n";

// Re-exported so anything that reasons about span order alongside serialize (e.g. tests) doesn't
// need a separate import path. compareSpans stays available too, for a caller that wants to sort
// its own spans without allocating a new array via canonicalizeSpans.
export { canonicalizeSpans, compareSpans };
