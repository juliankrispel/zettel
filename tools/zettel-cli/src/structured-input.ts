import { readFileSync } from "node:fs";

// THE ONE reader for every `- | PATH` flag. Two flags each hand-rolling "does this look like
// JSON on argv" would rebuild, at the flag layer, the duplication this slice exists to end.
// A value that starts `[` or `{` is a caller who pasted JSON where a path goes: refusing by
// NAME beats letting it become a not-found error about a filename nobody typed.
const looksLikeJson = (value: string): boolean => /^\s*[[{]/.test(value);

export const readStructuredInput = (value: string, flag: string): string => {
  if (looksLikeJson(value)) {
    throw new Error(
      `zettel: --${flag} takes '-' (stdin) or a file path, not JSON on the command line. ` +
      `Pipe it — '--${flag} -' — or write it to a file. Nothing was written.`,
    );
  }
  if (value === "-") {
    try {
      return readFileSync(0, "utf8");
    } catch {
      throw new Error(`zettel: --${flag} - could not read stdin. Nothing was written.`);
    }
  }
  try {
    return readFileSync(value, "utf8");
  } catch {
    throw new Error(`zettel: --${flag} could not read ${value}. Nothing was written.`);
  }
};
