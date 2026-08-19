/** @jsxImportSource preact */
import { boundaryAfterBlock, type Editor } from "@zettel/editor";
import {
  addMark,
  docAtPath,
  liveClaimsCovering,
  marker,
  offsetOf,
  parsePositionId,
  positionCount,
  retireMark,
  serializePositionId,
  spliceAt,
  text,
  type Allocator,
  type PositionId,
} from "@zettel/model";
import { ListX, Plus, Star, Trash2 } from "lucide-preact";
import { render } from "preact";

interface QuestionAuthorTarget {
  readonly question: PositionId;
  readonly optionsList: PositionId;
  readonly options: readonly PositionId[];
  readonly option?: PositionId;
}

export interface QuestionAuthorCommands {
  addOption(target: QuestionAuthorTarget): void;
  removeOption(target: QuestionAuthorTarget): void;
  recommend(target: QuestionAuthorTarget): void;
  convertToList(target: QuestionAuthorTarget): void;
}

const activeDoc = (editor: Editor) => {
  const selection = editor.activeSelection();
  if (selection === null) throw new Error("question: place the caret in a question first");
  return docAtPath(editor.doc, selection.path);
};

export const createQuestionAuthorCommands = (deps: {
  editor(): Editor | null;
  readonly alloc: Allocator;
}): QuestionAuthorCommands => {
  const need = (): Editor => {
    const editor = deps.editor();
    if (editor === null) throw new Error("question: the editor is not mounted");
    return editor;
  };
  return {
    addOption(target) {
      if (target.options.length >= 4) return;
      const editor = need();
      const doc = activeDoc(editor);
      const tail = target.options[target.options.length - 1];
      const at = tail === undefined
        ? positionCount(doc)
        : boundaryAfterBlock(doc, serializePositionId(tail)) ?? positionCount(doc);
      const label = `Option ${target.options.length + 1}`;
      const optionId = deps.alloc.alloc(1)[0]!;
      const textId = deps.alloc.alloc(label.length)[0]!;
      editor.dispatch(spliceAt(doc, at, 0, [
        marker(optionId, "list-item", {}, target.optionsList),
        text(textId, label),
      ]), { select: { lo: at + 1, hi: at + 1 + label.length } });
    },
    removeOption(target) {
      if (target.option === undefined || target.options.length <= 2) return;
      const editor = need();
      const doc = activeDoc(editor);
      const from = offsetOf(doc, target.option);
      if (from === null) return;
      const to = boundaryAfterBlock(doc, serializePositionId(target.option)) ?? positionCount(doc);
      editor.dispatch(spliceAt(doc, from, Math.max(1, to - from), undefined, undefined, undefined, deps.alloc.alloc(1)[0]!), {
        select: { lo: Math.max(0, from - 1), hi: Math.max(0, from - 1) },
      });
    },
    recommend(target) {
      if (target.option === undefined) return;
      const editor = need();
      const doc = activeDoc(editor);
      const offsets = target.options.map((option) => offsetOf(doc, option)).filter((offset): offset is number => offset !== null);
      const chosen = offsetOf(doc, target.option);
      if (chosen === null) return;
      const incumbents = liveClaimsCovering(doc, "recommended", offsets);
      const ids = deps.alloc.alloc(incumbents.length + 1);
      editor.dispatch([
        ...incumbents.map((claim, index) => retireMark(claim, ids[index]!)),
        addMark(doc, chosen, chosen + 1, "recommended", ids[incumbents.length]!, true),
      ]);
    },
    convertToList(target) {
      const editor = need();
      const doc = activeDoc(editor);
      const at = offsetOf(doc, target.question);
      if (at === null) return;
      const claims = liveClaimsCovering(doc, "kind", [at]);
      if (claims.length === 0) return;
      editor.dispatch(claims.map((claim) => retireMark(claim, deps.alloc.alloc(1)[0]!)));
    },
  };
};

const elementFrom = (node: Node | null): Element | null =>
  node instanceof Element ? node : node?.parentElement ?? null;

const targetFromSelection = (host: HTMLElement, editor: Editor): { target: QuestionAuthorTarget; card: HTMLElement } | null => {
  const selection = host.ownerDocument.defaultView?.getSelection() ?? null;
  if (selection === null || selection.anchorNode === null || !host.contains(selection.anchorNode)) return null;
  const card = elementFrom(selection.anchorNode)?.closest<HTMLElement>("[data-z-question]") ?? null;
  if (card === null || !host.contains(card)) return null;
  const question = parsePositionId(card.id);
  if (question.agent !== editor.agent) return null;
  const list = [...card.children].find((child): child is HTMLElement =>
    child instanceof HTMLElement && (child.tagName === "UL" || child.tagName === "OL") && child.id.length > 0);
  if (list === undefined) return null;
  const optionEls = [...list.children].filter((child): child is HTMLElement =>
    child instanceof HTMLElement && child.getAttribute("data-z-option") === "true");
  const selectedOption = elementFrom(selection.anchorNode)?.closest<HTMLElement>('[data-z-option="true"]') ?? null;
  return {
    card,
    target: {
      question,
      optionsList: parsePositionId(list.id),
      options: optionEls.map((option) => parsePositionId(option.id)),
      ...(selectedOption !== null ? { option: parsePositionId(selectedOption.id) } : {}),
    },
  };
};

const iconProps = { size: 15, strokeWidth: 1.8, "aria-hidden": "true" } as const;
const Controls = (props: {
  readonly target: QuestionAuthorTarget;
  readonly commands: QuestionAuthorCommands;
}) => (
  <div className="question-tools-inner" role="toolbar" aria-label="Edit question">
    <button type="button" title="Add option" aria-label="Add option" disabled={props.target.options.length >= 4}
      onMouseDown={(event) => event.preventDefault()} onClick={() => props.commands.addOption(props.target)}><Plus {...iconProps} /></button>
    <button type="button" title="Recommend selected option" aria-label="Recommend selected option" disabled={props.target.option === undefined}
      onMouseDown={(event) => event.preventDefault()} onClick={() => props.commands.recommend(props.target)}><Star {...iconProps} /></button>
    <button type="button" title="Remove selected option" aria-label="Remove selected option"
      disabled={props.target.option === undefined || props.target.options.length <= 2}
      onMouseDown={(event) => event.preventDefault()} onClick={() => props.commands.removeOption(props.target)}><Trash2 {...iconProps} /></button>
    <button type="button" title="Convert to ordinary list" aria-label="Convert to ordinary list"
      onMouseDown={(event) => event.preventDefault()} onClick={() => props.commands.convertToList(props.target)}><ListX {...iconProps} /></button>
  </div>
);

/** Preact-owned author controls, positioned from the selected card rather than pointer motion. */
export const attachQuestionTools = (opts: {
  readonly host: HTMLElement;
  editor(): Editor | null;
  readonly alloc: Allocator;
  onError?(error: unknown): void;
}): (() => void) => {
  const doc = opts.host.ownerDocument;
  const shell = doc.createElement("div");
  shell.className = "question-tools";
  shell.style.position = "fixed";
  doc.body.append(shell);
  const commands = createQuestionAuthorCommands({ editor: opts.editor, alloc: opts.alloc });
  let scheduled = false;
  const update = (): void => {
    scheduled = false;
    const editor = opts.editor();
    const found = editor === null ? null : targetFromSelection(opts.host, editor);
    if (found === null) {
      shell.classList.remove("is-open");
      render(null, shell);
      return;
    }
    const rect = found.card.getBoundingClientRect();
    shell.style.left = `${Math.max(8, Math.min(rect.right - 142, (window.innerWidth || 1024) - 150))}px`;
    shell.style.top = `${Math.max(8, rect.top - 38)}px`;
    shell.classList.add("is-open");
    render(<Controls target={found.target} commands={commands} />, shell);
  };
  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => {
      try { update(); }
      catch (error) { opts.onError?.(error); }
    });
  };
  doc.addEventListener("selectionchange", schedule);
  opts.host.addEventListener("focusin", schedule);
  opts.host.addEventListener("keyup", schedule);
  opts.host.addEventListener("pointerup", schedule);
  const unsubscribe = opts.editor()?.subscribe(schedule) ?? (() => {});
  return () => {
    unsubscribe();
    doc.removeEventListener("selectionchange", schedule);
    opts.host.removeEventListener("focusin", schedule);
    opts.host.removeEventListener("keyup", schedule);
    opts.host.removeEventListener("pointerup", schedule);
    render(null, shell);
    shell.remove();
  };
};
