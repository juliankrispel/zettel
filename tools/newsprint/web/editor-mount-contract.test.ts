import { expect, test } from "vitest";
import type { Editor } from "@zettel/editor";
import { createEditorMount } from "./editor-mount.ts";
import type { EditorMount, EditorMountCallbacks } from "./editor-mount-contract.ts";
import type { PassageArrivalSource } from "./passage-arrival.ts";

type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends
  (<T>() => T extends B ? 1 : 2) ? true : false;
type Assert<T extends true> = T;
type _ExactCallbacks = Assert<Equal<
  keyof EditorMountCallbacks,
  "onCommit" | "onPassageArrival" | "onRefusal"
>>;
type _ExactCommit = Assert<Equal<
  EditorMountCallbacks["onCommit"],
  Parameters<Editor["onCommit"]>[0]
>>;
type _ExactPassageArrival = Assert<Equal<
  Parameters<EditorMountCallbacks["onPassageArrival"]>,
  [handle: string, source: PassageArrivalSource]
>>;
type _ExactRefusal = Assert<Equal<
  Parameters<EditorMountCallbacks["onRefusal"]>,
  [reason?: string]
>>;

const mountEditor = createEditorMount({ agent: "julian", shelf: () => null }) satisfies EditorMount;
const callbacks = {
  onCommit: () => {},
  onPassageArrival: () => {},
  onRefusal: () => {},
} satisfies EditorMountCallbacks;
const callbacksWithFourth = {
  ...callbacks,
  // @ts-expect-error The mount seam has exactly three callbacks.
  onRepaint: () => {},
} satisfies EditorMountCallbacks;

test("the import-safe mount adapter exposes exactly the contract's three callbacks", () => {
  expect(mountEditor).toBeTypeOf("function");
  expect(Object.keys(callbacks)).toEqual(["onCommit", "onPassageArrival", "onRefusal"]);
  void callbacksWithFourth;
});
