import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { mountShelf } from "./shelf.ts";
import { withShellToolbar } from "./toolbar.ts";
import { mountMinimap } from "./minimap.ts";
import { marginCommentCallback, withShellMargin } from "./margin.ts";

mountShelf();
void bootShell(withShellToolbar(withShellMargin(createEditorMount), marginCommentCallback)).then(mountMinimap);
