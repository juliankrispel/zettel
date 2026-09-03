import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { mountShelf } from "./shelf.ts";

mountShelf();
void bootShell(createEditorMount);
