export interface CodeToken {
  readonly from: number;
  readonly to: number;
  readonly className: string;
}

const KEYWORDS = new Set([
  "as", "async", "await", "break", "case", "catch", "class", "const", "continue",
  "default", "do", "else", "export", "extends", "finally", "for", "from",
  "function", "if", "import", "in", "interface", "let", "new", "of", "return",
  "switch", "throw", "try", "type", "typeof", "var", "while", "yield",
]);

const isIdentStart = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z_$]/.test(ch);

const isIdent = (ch: string | undefined): boolean =>
  ch !== undefined && /[A-Za-z0-9_$]/.test(ch);

const isDigit = (ch: string | undefined): boolean =>
  ch !== undefined && /[0-9]/.test(ch);

export const tokenizeCode = (source: string): readonly CodeToken[] => {
  const out: CodeToken[] = [];
  let i = 0;
  while (i < source.length) {
    const ch = source[i]!;
    const next = source[i + 1];

    if (ch === "/" && next === "/") {
      const from = i;
      i += 2;
      while (i < source.length && source[i] !== "\n") i++;
      out.push({ from, to: i, className: "zcode-comment" });
      continue;
    }

    if (ch === "/" && next === "*") {
      const from = i;
      i += 2;
      while (i + 1 < source.length && !(source[i] === "*" && source[i + 1] === "/")) i++;
      i = Math.min(source.length, i + 2);
      out.push({ from, to: i, className: "zcode-comment" });
      continue;
    }

    if (ch === "\"" || ch === "'" || ch === "`") {
      const quote = ch;
      const from = i;
      i++;
      while (i < source.length) {
        if (source[i] === "\\") { i += 2; continue; }
        if (source[i] === quote) { i++; break; }
        i++;
      }
      out.push({ from, to: i, className: "zcode-string" });
      continue;
    }

    if (isDigit(ch)) {
      const from = i;
      i++;
      while (isIdent(source[i]) || source[i] === ".") i++;
      out.push({ from, to: i, className: "zcode-number" });
      continue;
    }

    if (isIdentStart(ch)) {
      const from = i;
      i++;
      while (isIdent(source[i])) i++;
      if (KEYWORDS.has(source.slice(from, i))) out.push({ from, to: i, className: "zcode-keyword" });
      continue;
    }

    if ("{}[]();,.=>:+-*/".includes(ch)) out.push({ from: i, to: i + 1, className: "zcode-punctuation" });
    i++;
  }
  return out;
};
