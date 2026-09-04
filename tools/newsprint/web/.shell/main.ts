import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { mountShelf } from "./shelf.ts";
import { withShellToolbar } from "./toolbar.ts";
import { mountMinimap } from "./minimap.ts";
import { marginCommentCallback, withShellMargin } from "./margin.ts";
import { mountChanges } from "./changes.ts";

mountShelf();
void bootShell(withShellToolbar(withShellMargin(createEditorMount), marginCommentCallback)).then(async (shell) => mountChanges(shell, await mountMinimap(shell)));
