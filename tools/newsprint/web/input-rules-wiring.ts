// M2.5 Task 8, the wiring half: the surface's keyboard entry into the M2.5 vocabulary.
// Everything with a decision in it lives next door in @zettel/editor — `matchInputRule`
// decides what a trigger means, `inputRuleOps` says it in ops — so this file is only the
// seam: read the caret, ask, and either commit or get out of the way.
//
// Kept out of main.ts as a sibling, the same way composer.ts, writes.ts, and
// floating-toolbar.tsx are, and exported as a plain handler so a test can
// call it without booting the butler.
//
// TAB IS NOT HANDLED HERE. Indent/outdent live inside mount()'s own onKeyDown
// (packages/view-dom/src/mount.ts), so the surface has inherited them since M1; a second
// handler here would double-fire the gesture.
import { matchInputRule, type InputRule } from "../../../packages/editor/src/input-rules.ts";
import { inputRuleOps } from "@zettel/editor";
import { matchHeadingBinding } from "../../../packages/editor/src/keybindings.ts";
import { type Editor } from "@zettel/editor";
import { docAtPath, type Allocator, readingOf } from "@zettel/model";
import type { BlockFeature, SurfaceFeatures } from "./surfaces.ts";

// `InputRule.blockType` is a RULE name, not a model block type -- see input-rules.ts's own
// header: the model has ONE `list-item`, and what makes it ordered is its CONTAINER. So the
// map from rule to feature is written out rather than assumed to be the identity.
const RULE_FEATURE: Record<string, BlockFeature> = {
  "list-item": "list",
  "ordered-list-item": "ordered-list",
  "task-list-item": "todo-list",
  blockquote: "blockquote",
  heading: "heading",
  "heading-2": "heading-2",
  "heading-3": "heading-3",
};

const permits = (features: SurfaceFeatures, rule: InputRule): boolean => {
  if (rule.kind === "code") return features.blocks.has("code-block");
  if (rule.kind === "inline-code") return features.marks.has("code");
  const feature = RULE_FEATURE[rule.blockType];
  return feature !== undefined && features.blocks.has(feature);
};

export interface InputRuleDeps {
  // A getter, not the editor itself: the listener is attached during boot and the
  // editor arrives later in the same turn, so binding the value would capture undefined.
  readonly editor: () => Editor | undefined;
  // The seat allocator — the SAME one the editor mints from, so a rule's fresh ids
  // cannot collide with the editor's own (main.ts's `seatAllocator`).
  readonly alloc: Allocator;
  readonly composing: () => boolean;
  // What this surface may do (surfaces.ts). A rule outside it is DECLINED -- returned false
  // with preventDefault uncalled -- never swallowed: taking the author's "- " and giving back
  // nothing is worse than not converting at all.
  readonly features: SurfaceFeatures;
}

export const handleMarkdownKeydown = (e: KeyboardEvent, deps: InputRuleDeps): boolean => {
  const editor = deps.editor();
  if (editor === undefined) return false;
  const heading = matchHeadingBinding(e, deps.features.blocks);
  if (heading !== null) {
    e.preventDefault();
    editor.setBlockType(heading.type);
    return true;
  }
  return handleVocabularyKeydown(e, deps);
};

// Returns whether the keystroke was consumed. The caller attaches this to `keydown` and
// needs no other logic; `preventDefault` is called HERE and only on the paths that
// actually commit something, so a keystroke this handler declines still reaches the
// document as ordinary typing.
export const handleVocabularyKeydown = (e: KeyboardEvent, deps: InputRuleDeps): boolean => {
  const editor = deps.editor();
  if (editor === undefined) return false; // boot order: no surface yet, nothing to convert

  // Cmd/Ctrl+E — the inline code mark. Alt is excluded so the heading chords
  // (Cmd/Ctrl+Alt+0/1/2, matchHeadingBinding) keep their own space.
  if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "e") {
    if (!deps.features.marks.has("code")) return false; // declined: the chord is not ours
    e.preventDefault();
    editor.code();
    return true;
  }

  const typed = e.key === "Enter" ? "Enter" : e.key === " " ? " " : null;
  if (typed === null) return false;

  // A rule fires at a caret, never over a selection: with a range selected, the space
  // or Enter is a replace, and the author is editing text rather than opening a block.
  const sel = editor.activeSelection();
  if (sel === null || sel.from !== sel.to) return false;

  const activeDoc = docAtPath(editor.doc, sel.path);
  const span = readingOf(activeDoc).blockSpanAt(sel.from);
  if (span === null) return false;
  const textBeforeCaret = span.text.slice(0, sel.from - span.contentStart);

  const rule = matchInputRule(textBeforeCaret, span.effectiveType, typed, deps.composing());
  if (rule === null) return false;
  // Checked BEFORE building and before preventDefault, for the same reason the build failure
  // below is: a rule this surface does not have must leave the keystroke completely alone.
  if (!permits(deps.features, rule)) return false;

  // Build BEFORE preventing: a refusal here must leave the keystroke alone rather than
  // swallow a character in exchange for nothing.
  const built = inputRuleOps(activeDoc, deps.alloc, rule, sel.from);
  if (built === null) return false;

  e.preventDefault();
  // ONE dispatch, so the whole conversion is ONE undo unit (ADR 017) and one Cmd+Z
  // hands the author back the literal characters they typed. Nothing needs to poke
  // the commit scheduler on the way past: a "dispatch"-origin commit already makes it
  // flush whatever typing burst preceded it before posting this one, so wire order
  // matches document order (commit-scheduler.ts onCommit, gated by its Gate 5).
  editor.dispatch(built.ops, { select: built.select });
  return true;
};

/** The numbered-list command shares the Markdown rule's structural builder. */
export const orderedList = (editor: Editor, alloc: Allocator): void => {
  const selection = editor.activeSelection();
  if (selection === null) return;
  const built = inputRuleOps(docAtPath(editor.doc, selection.path), alloc, {
    kind: "block", blockType: "ordered-list-item", consume: 0, start: 1,
  }, selection.from);
  if (built !== null) editor.dispatch(built.ops, { select: built.select });
};
