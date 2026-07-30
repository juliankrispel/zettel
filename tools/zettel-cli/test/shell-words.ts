// A minimal shell-ish splitter, enough for the quoting the help examples actually use.
//
// NOT a test file (no `.test.ts` suffix), so `node --test test/*.test.ts` does not collect it.
// It lives here because TWO gates split the same strings — help.test.ts parses every example to
// check it invokes the verb it documents, and help-examples.test.ts EXECUTES it — and two copies
// of a splitter is two chances for the gates to disagree about what an example says.
export const shellWords = (line: string): string[] => {
  const out: string[] = [];
  let cur = "";
  let quote: string | null = null;
  let started = false;
  for (const ch of line) {
    if (quote) {
      if (ch === quote) { quote = null; continue; }
      cur += ch; continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; started = true; continue; }
    if (/\s/.test(ch)) { if (started || cur) { out.push(cur); cur = ""; started = false; } continue; }
    cur += ch;
  }
  if (started || cur) out.push(cur);
  return out;
};
