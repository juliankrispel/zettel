import type { Doc } from "@zettel/model";
import type { Editor } from "@zettel/editor";
import type { PassageArrivalSource } from "./passage-arrival.ts";

export interface EditorMountCallbacks {
  readonly onCommit: Parameters<Editor["onCommit"]>[0];
  readonly onPassageArrival: (handle: string, source: PassageArrivalSource) => void;
  readonly onRefusal: (reason?: string) => void;
}

export type EditorMount = (
  record: Doc,
  element: HTMLElement,
  callbacks: EditorMountCallbacks,
) => Editor;
