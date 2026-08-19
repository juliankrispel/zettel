import { boundaryAfterBlock, type Editor } from "@zettel/editor";
import {
  addMark,
  applyOp,
  docAtPath,
  marker,
  offsetOf,
  positionCount,
  serializePositionId,
  spliceAt,
  text,
  type Allocator,
  type PositionId,
} from "@zettel/model";

export interface InsertedQuestion {
  readonly question: PositionId;
  readonly questionKey: string;
  readonly optionsList: PositionId;
  readonly options: readonly PositionId[];
}

export interface QuestionStructureCommands {
  insertQuestion(afterBlock?: string): InsertedQuestion;
}

/** Build the ruled nested-list shape through the editor so creation is one undoable gesture. */
export const createQuestionStructureCommands = (deps: {
  editor(): Editor | null;
  readonly alloc: Allocator;
}): QuestionStructureCommands => ({
  insertQuestion(afterBlock) {
    const editor = deps.editor();
    if (editor === null) throw new Error("question: the editor is not mounted");
    const selection = editor.activeSelection();
    if (selection === null) throw new Error("question: place the caret before inserting a question");
    const activeDoc = docAtPath(editor.doc, selection.path);
    const at = afterBlock === undefined
      ? positionCount(activeDoc)
      : boundaryAfterBlock(activeDoc, afterBlock) ?? positionCount(activeDoc);

    const prompt = "What should we decide?";
    const option1 = "Option 1";
    const option2 = "Option 2";
    const listId = deps.alloc.alloc(1)[0]!;
    const questionId = deps.alloc.alloc(1)[0]!;
    const promptTextId = deps.alloc.alloc(prompt.length)[0]!;
    const optionsListId = deps.alloc.alloc(1)[0]!;
    const option1Id = deps.alloc.alloc(1)[0]!;
    const option1TextId = deps.alloc.alloc(option1.length)[0]!;
    const option2Id = deps.alloc.alloc(1)[0]!;
    const option2TextId = deps.alloc.alloc(option2.length)[0]!;
    const kindId = deps.alloc.alloc(1)[0]!;
    const insert = spliceAt(activeDoc, at, 0, [
      marker(listId, "list"),
      marker(questionId, "list-item", {}, listId),
      text(promptTextId, prompt),
      marker(optionsListId, "list", {}, questionId),
      marker(option1Id, "list-item", {}, optionsListId),
      text(option1TextId, option1),
      marker(option2Id, "list-item", {}, optionsListId),
      text(option2TextId, option2),
    ]);
    const postInsert = applyOp(activeDoc, insert);
    const questionOffset = offsetOf(postInsert, questionId);
    if (questionOffset === null) throw new Error("question: inserted prompt could not be resolved");
    const kind = addMark(postInsert, questionOffset, questionOffset + 1, "kind", kindId, "question");
    editor.dispatch([insert, kind], {
      select: { lo: questionOffset + 1, hi: questionOffset + 1 + prompt.length },
    });
    return {
      question: questionId,
      questionKey: serializePositionId(questionId),
      optionsList: optionsListId,
      options: [option1Id, option2Id],
    };
  },
});
