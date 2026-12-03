// bound.ts reaches the real functions through package specifiers resolved from this package; a
// test imports them by relative path. Both must be ONE module instance, or a test and the bound
// call would each hold their own copy of a package: asserted by reference, a function of each
// package bound.ts imports, the deep segment import and markdown's `.ts` spelling included.
import { expect, test } from "vitest";
import * as M from "@zettel/model";
import * as P from "@zettel/projection";
import { segment } from "@zettel/projection/src/segment.js";
import * as C from "@zettel/editor-core";
import * as V from "@zettel/view-dom";
import * as D from "@zettel/markdown";
import { addMark } from "../../model/src/marks.js";
import { project } from "../../projection/src/project.js";
import { segment as segmentByPath } from "../../projection/src/segment.js";
import { createTxnLoop } from "../../editor-core/src/txn-loop.js";
import { mount } from "../../view-dom/src/mount.js";
import { fromDoc } from "../../markdown/src/from-doc.js";
import { toMarkdown } from "../../markdown/src/from-doc.ts";

test("a function bound.ts calls is the one a test imports by path", () => {
  expect(M.addMark).toBe(addMark);
  expect(P.project).toBe(project);
  expect(segment).toBe(segmentByPath);
  expect(C.createTxnLoop).toBe(createTxnLoop);
  expect(V.mount).toBe(mount);
  expect(D.fromDoc).toBe(fromDoc);
  expect(D.toMarkdown).toBe(toMarkdown);
});
