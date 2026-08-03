// tools/newsprint/web/live-sync.ts
//
// The scheduler+boundary assembly `main.ts`'s `load()` wires -- extracted so it is IMPORTABLE
// and therefore testable (main.ts cannot be: it runs fetch/EventSource/location.search at
// module top level). Task 8 fix round 1, Finding 3: this exact wiring had zero coverage --
// `scheduler.pendingCount()` feeding the boundary's `pendingLocalEdits`, `editor.setDoc(client.
// doc)` as the boundary's `render`, `editor.isComposing()` as its `composing` source, and the
// compositionend drain ordering -- and Task 7's original defect lived precisely in wiring like
// this, which is why a Minor was not enough. Same "extracted so it's importable" move
// `boot.ts` already makes for `mountConversation`.
//
// Deliberately narrow dependency types (not the full `Editor`/`Client`/`CommitScheduler`
// interfaces) -- only the three methods this assembly actually calls -- so a test can fake them
// without mounting a real editor or standing up a real Client/butler.
import type { Doc } from "@zettel/model";
import { createPeerRenderBoundary, type PeerRenderBoundary } from "./boundary-render.ts";

export interface LiveSyncDeps {
  readonly editor: {
    isComposing(): boolean;
    setDoc(doc: Doc): void;
  };
  readonly client: {
    readonly doc: Doc;
  };
  readonly scheduler: {
    pendingCount(): number;
    flush(): void;
  };
}

export interface LiveSync {
  // ADR 023 amendment: the peer-render boundary (boundary-render.ts) this assembly built.
  // `refresh()` calls `boundary.peerArrived()` on every arrival; `writes.ts`'s write door
  // calls `boundary.writeArrived()` (Finding 1) -- both share this ONE instance, so a peer
  // arrival and a local mint racing the same open composition coalesce into a single owed
  // render rather than two independently-tracked ones.
  readonly boundary: PeerRenderBoundary;
  // Call from the host element's own `compositionend` listener, AFTER `scheduler.
  // setComposing(false)` -- order matters: `setComposing(false)` flushes the composed run
  // into the Client's doc FIRST, so by the time this drains any owed render, `pendingCount()`
  // already reads whatever is left (ordinarily 0), and the render it triggers shows a Store
  // that already contains the composed text.
  compositionEnded(): void;
}

export const createLiveSync = (deps: LiveSyncDeps): LiveSync => {
  const boundary = createPeerRenderBoundary({
    pendingLocalEdits: () => deps.scheduler.pendingCount(),
    composing: () => deps.editor.isComposing(),
    flush: () => deps.scheduler.flush(),
    render: () => { deps.editor.setDoc(deps.client.doc); },
  });
  return {
    boundary,
    compositionEnded: () => boundary.compositionEnded(),
  };
};
