import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { withShellToolbar } from "./toolbar.ts";
import { mountMinimap } from "./minimap.ts";

void bootShell(withShellToolbar(createEditorMount)).then(mountMinimap);
