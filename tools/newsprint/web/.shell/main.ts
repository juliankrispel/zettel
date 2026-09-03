import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { withShellToolbar } from "./toolbar.ts";

void bootShell(withShellToolbar(createEditorMount));
