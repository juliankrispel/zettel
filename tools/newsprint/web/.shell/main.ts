import { createEditorMount } from "../editor-mount.ts";
import { bootShell } from "./boot.ts";
import { mountShelf } from "./shelf.ts";
import { withShellBlockMenu } from "./block-menu.ts";
import { withShellToolbar } from "./toolbar.ts";
import { mountMinimap, type MinimapMount } from "./minimap.ts";
import { bindMarginClaims, marginCommentCallback, openMarginThreads, setMarginWorking, withShellMargin } from "./margin.ts";
import { mountChanges, type ChangesMount } from "./changes.ts";

let minimap: MinimapMount | null = null;
let changes: ChangesMount | null = null;
let minimapRead = 0;
const shelf = new URL(location.href).searchParams.get("as")?.trim() ? mountShelf() : null;
void bootShell(withShellBlockMenu(withShellToolbar(withShellMargin(createEditorMount), marginCommentCallback)), {
  shelf,
  onWorking: setMarginWorking,
  openThread: (handle) => { openMarginThreads([handle]); },
  onRecordClosed: () => {
    minimapRead++;
    changes?.destroy();
    changes = null;
    minimap?.destroy();
    minimap = null;
  },
  onRecordMounted: ({ name, client }) => {
    bindMarginClaims(() => client.files());
    const mine = ++minimapRead;
    void mountMinimap({ client }, { record: name }).then((mounted) => {
      if (mine !== minimapRead) mounted?.destroy();
      else {
        minimap = mounted;
        changes = mountChanges({ client }, mounted);
      }
    });
  },
});
