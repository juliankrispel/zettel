import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { mountShelf } from "./shelf.ts";
import { withShellToolbar } from "./toolbar.ts";
import { mountMinimap } from "./minimap.ts";

mountShelf();
void bootShell(withShellToolbar(createEditorMount)).then(mountMinimap);
