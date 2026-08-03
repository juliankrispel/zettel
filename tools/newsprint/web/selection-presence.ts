import type { Doc } from "@zettel/model";
import type { Decoration } from "@zettel/projection";

export interface RemoteSelection {
  readonly seat: string;
  readonly from: number;
  readonly to: number;
  readonly since: number;
}

export const parseRemoteSelections = (value: unknown): readonly RemoteSelection[] => {
  if (!Array.isArray(value)) return [];
  return value.filter((s): s is RemoteSelection => {
    if (s === null || typeof s !== "object") return false;
    const candidate = s as Partial<RemoteSelection>;
    return typeof candidate.seat === "string" &&
      typeof candidate.from === "number" &&
      Number.isFinite(candidate.from) &&
      typeof candidate.to === "number" &&
      Number.isFinite(candidate.to) &&
      typeof candidate.since === "number" &&
      Number.isFinite(candidate.since);
  }).map((s) => ({
    seat: s.seat,
    from: Math.max(0, Math.floor(Math.min(s.from, s.to))),
    to: Math.max(0, Math.floor(Math.max(s.from, s.to))),
    since: s.since,
  }));
};

export const remoteSelectionDecorations = (
  doc: Doc,
  selections: readonly RemoteSelection[],
  self: string,
): Decoration[] => {
  const liveLength = doc.store.liveLength();
  const out: Decoration[] = [];
  for (const s of selections) {
    if (s.seat === self) continue;
    const from = Math.max(0, Math.min(s.from, liveLength));
    const to = Math.max(0, Math.min(s.to, liveLength));
    if (from === to) {
      if (liveLength === 0) continue;
      const point = Math.min(from, liveLength - 1);
      out.push({ from: point, to: point + 1, className: "remote-selection remote-caret" });
      continue;
    }
    out.push({ from: Math.min(from, to), to: Math.max(from, to), className: "remote-selection" });
  }
  return out;
};
