// Markdown input rules for the newsprint surface (M2.5 spec § 7). PURE, exactly like
// matchHeadingBinding next door: it takes what was typed and returns a rule or null; the
// surface owns the preventDefault + dispatch. That shape is what makes these cheap to gate.
//
// NAMING, so nobody hunts for a block type that does not exist: `ordered-list-item` is a
// RULE name, not a model block type. The model has one `list-item`, and what makes it
// ordered is its CONTAINER (`ordered-list` vs `list`) — see CONTAINMENT in
// packages/projection/src/corrections.ts. The rule reports which container the caller must
// build; applying it (container marker + indent + turnInto, as one dispatch) is the
// surface's job.
export type InputRule =
  | { readonly kind: "block"; readonly blockType: "list-item" | "ordered-list-item" | "task-list-item" | "blockquote" | "heading" | "heading-2" | "heading-3"; readonly consume: number; readonly checked?: boolean; readonly start?: number }
  | { readonly kind: "code"; readonly lang: string | undefined; readonly consume: number }
  | { readonly kind: "inline-code"; readonly open: number; readonly close: number };

// An ordered list has one semantic start, distinct from the spelling of every later marker.
// Preserve that first typed number so `2. ` creates a real list beginning at two; subsequent
// items still follow the browser's ordinary consecutive numbering.
const ORDERED = /^(\d+)\.$/;

const FENCE = "```";

const inlineCodeRule = (textBeforeCaret: string): InputRule | null => {
  const close = textBeforeCaret.length - 1;
  if (close < 2 || textBeforeCaret[close] !== "`") return null;
  if (textBeforeCaret[close - 1] === "`") return null;
  const open = textBeforeCaret.lastIndexOf("`", close - 1);
  if (open < 0 || close === open + 1) return null;
  if (textBeforeCaret[open + 1] === "`") return null;
  if (textBeforeCaret[open - 1] === "\\" || textBeforeCaret[close - 1] === "\\") return null;
  if (textBeforeCaret.slice(open + 1, close).includes("\n")) return null;
  return { kind: "inline-code", open, close };
};

/**
 * @param textBeforeCaret the block's text up to the caret, BEFORE the typed character is
 *   applied. A rule fires only when this text IS the whole trigger — that is condition 1.
 * @param blockType the block's effective type.
 * @param typed " " or "Enter" (anything else never fires a rule).
 * @param composing true while an IME composition is in flight.
 * @returns the rule to apply, or null. `consume` is the number of characters to delete
 *   from the block's start when applying it.
 */
export const matchInputRule = (
  textBeforeCaret: string,
  blockType: string,
  typed: string,
  composing: boolean,
): InputRule | null => {
  // Condition 3: an IME composition is in flight. A rule that fired mid-composition would
  // rewrite the block under a half-formed character.
  if (composing) return null;
  // Condition 2: inside a code block NOTHING converts. This is how a literal "- " is typed
  // in code, and it is the rule that keeps the fence honest.
  if (blockType === "code") return null;
  if (typed === "Enter") {
    // Condition 1 for the fence: the trigger is the opening run plus its lang, so this is
    // a prefix test rather than equality. Lang extraction MIRRORS THE PARSER — see
    // packages/markdown/src/parse.ts:211 (`FENCE_RE = /^```(.*)$/`) and :292 (trim, empty
    // => undefined). Everything after the third backtick is lang, including a fourth
    // backtick; agreeing with the parser on a quirk beats diverging on one, because the
    // same document is written through this rule and read back through that regex.
    if (!textBeforeCaret.startsWith(FENCE)) return null;
    const lang = textBeforeCaret.slice(FENCE.length).trim();
    return { kind: "code", lang: lang === "" ? undefined : lang, consume: textBeforeCaret.length };
  }
  if (typed !== " ") return null;
  if (textBeforeCaret.startsWith(FENCE)) {
    const lang = textBeforeCaret.slice(FENCE.length).trim();
    return { kind: "code", lang: lang === "" ? undefined : lang, consume: textBeforeCaret.length };
  }
  const inline = inlineCodeRule(textBeforeCaret);
  if (inline !== null) return inline;
  // Condition 1 for the rest: the trigger text IS everything typed so far in this block.
  // Longest first: `###`, then `##`, then `#`.
  if (textBeforeCaret === "###") return { kind: "block", blockType: "heading-3", consume: 3 };
  if (textBeforeCaret === "##") return { kind: "block", blockType: "heading-2", consume: 2 };
  if (textBeforeCaret === "#") return { kind: "block", blockType: "heading", consume: 1 };
  if (textBeforeCaret === "-" || textBeforeCaret === "*" || textBeforeCaret === "+") {
    return { kind: "block", blockType: "list-item", consume: 1 };
  }
  if (textBeforeCaret === "[ ]") return { kind: "block", blockType: "task-list-item", consume: 3, checked: false };
  if (textBeforeCaret === "[x]" || textBeforeCaret === "[X]") return { kind: "block", blockType: "task-list-item", consume: 3, checked: true };
  if (textBeforeCaret === ">") return { kind: "block", blockType: "blockquote", consume: 1 };
  const ordered = ORDERED.exec(textBeforeCaret);
  if (ordered !== null) {
    const start = Number(ordered[1]);
    // Refuse an integer JavaScript cannot persist exactly. Leaving the trigger literal is
    // preferable to silently starting a list at a different number.
    if (!Number.isSafeInteger(start)) return null;
    return { kind: "block", blockType: "ordered-list-item", consume: textBeforeCaret.length, start };
  }
  return null;
};
