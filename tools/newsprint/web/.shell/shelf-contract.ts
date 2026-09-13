// THE SHELF'S CONTRACT, WITHOUT THE SHELF (0.107.0).
//
// Everything here is UI-free: the shape of a record on the index, the index itself, the interface a
// shelf presents to `bootShell`, and the one reader that fetches and validates the index. It was the
// top of `shelf.ts` and moved out whole, because the zoom page needs the index and must not reach the
// shelf: its import fence guarantees that no zoom module is a parent of `shelf.ts` -- and that fence
// counts `import type` as an edge, so even reusing the `ShelfMount` type would have broken it.
//
// Record links resolve against this index. The zoom page had none, so every `[[record]]` on it
// rendered as unresolved. `shelf.ts` re-exports the types, so no existing import had to change.

export interface ShelfDocument {
  readonly name: string;
  readonly title?: string;
  readonly regime?: "sealed" | "clear";
  readonly path: string;
  readonly root: string;
  readonly seat: string | null;
  readonly active: string | null;
}

export interface IndexAnswer {
  readonly docs: readonly ShelfDocument[];
  readonly error?: string;
}

export interface ShelfMount {
  currentIndex(): IndexAnswer | null;
  onIndex(listener: (index: IndexAnswer) => void): () => void;
  onWaiting(listener: (count: number | null) => void): () => void;
  openWaiting(): void;
  refresh(): Promise<void>;
  invalidate(): void;
  setCurrent(name: string): void;
  setRecordClick(handler: ((event: MouseEvent, name: string) => boolean) | null): void;
  close(): void;
  destroy(): void;
}


export const isDocument = (value: unknown): value is ShelfDocument => {
  if (typeof value !== "object" || value === null) return false;
  const row = value as Record<string, unknown>;
  return typeof row["name"] === "string"
    && (row["title"] === undefined || typeof row["title"] === "string")
    && typeof row["path"] === "string"
    && typeof row["root"] === "string"
    && (row["seat"] === null || typeof row["seat"] === "string")
    && (row["active"] === null || typeof row["active"] === "string");
};

export type IndexRead =
  | { readonly kind: "changed"; readonly index: IndexAnswer; readonly etag: string | null }
  | { readonly kind: "unchanged"; readonly etag: string | null }
  | { readonly kind: "failed"; readonly error: string };

export const fetchIndex = async (origin: string, doFetch: typeof fetch, etag: string | null, includeArchived = true): Promise<IndexRead> => {
  const unknown = "The document list is unknown, not empty.";
  let response: Response;
  try {
    response = await doFetch(new URL(includeArchived ? "/" : "/?archived=0", origin), etag === null ? undefined : {
      headers: { "If-None-Match": etag },
    });
  } catch (err) {
    return { kind: "failed", error: `Could not read the document list (${err instanceof Error ? err.message : String(err)}). ${unknown}` };
  }
  const nextEtag = response.headers.get("etag");
  if (response.status === 304) return { kind: "unchanged", etag: nextEtag };
  if (!response.ok) return { kind: "failed", error: `The document list answered ${response.status}. ${unknown}` };
  try {
    const body: unknown = await response.json();
    return Array.isArray(body) && body.every(isDocument)
      ? { kind: "changed", index: { docs: body }, etag: nextEtag }
      : { kind: "failed", error: `The document list was not a list of documents. ${unknown}` };
  } catch (err) {
    return { kind: "failed", error: `The document list was not readable JSON (${err instanceof Error ? err.message : String(err)}). ${unknown}` };
  }
};
