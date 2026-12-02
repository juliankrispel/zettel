import { materialize } from "@zettel/model";
import { createEditor } from "../../editor/src/index.js";

// The markdown typing rules in a real browser: `createEditor`'s default keys on one empty
// paragraph. A separate page so it cannot perturb the other pages' suites. See ../e2e/typing.e2e.ts.
const editor = createEditor({ peer: "user" }).mount(document.getElementById("editor")!);

(window as unknown as { __editor: typeof editor }).__editor = editor; // for the e2e
(window as unknown as { __materialize: () => string }).__materialize = () => materialize(editor.doc);
