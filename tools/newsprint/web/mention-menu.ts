export interface MentionableSeat {
  readonly seat: string;
  readonly present: boolean;
  /**
   * Present on a "grant and mention" row (row 139): the seat is one this host has MET but the
   * record has not granted, and the value is the one line it gave when it introduced itself.
   * Picking such a row keeps the name as text; Send grants first and only then links the mention.
   */
  readonly grant?: string;
}

export const initialOf = (seat: string): string =>
  (seat.split("/").at(-1)?.[0] ?? seat[0] ?? "?").toUpperCase();

// The @ menu lists roster, working, written and granted seats — the same set the send-time
// tokenizer already honours, so a
// seat is never mentionable-but-undiscoverable (an MCP-side collaborator holds no connection).
export const mentionableFrom = (
  roster: readonly string[],
  working: readonly string[],
  authors: readonly string[],
  self: string,
  granted: readonly string[] = [],
): readonly MentionableSeat[] => {
  const present = new Set(roster);
  return mentionableSeats(authors, granted, roster, working)
    .filter((seat) => seat !== self)
    .map((seat) => ({ seat, present: present.has(seat) }))
    .sort((a, b) => Number(b.present) - Number(a.present) || a.seat.localeCompare(b.seat));
};

export const menuPlacement = (
  fieldTop: number,
  fieldBottom: number,
  menuHeight: number,
  viewportHeight: number,
  margin = 4,
): "above" | "below" => {
  const spaceAbove = fieldTop - margin;
  const spaceBelow = viewportHeight - fieldBottom - margin;
  if (spaceAbove >= menuHeight) return "above";
  if (spaceBelow >= menuHeight) return "below";
  return spaceBelow > spaceAbove ? "below" : "above";
};

const seatTail = (seat: string): string => seat.split("/").at(-1) ?? seat;

const rankMatch = (seat: string, query: string): number | null => {
  if (query === "") return 0;
  const needle = query.toLowerCase();
  const full = seat.toLowerCase();
  const tail = seatTail(seat).toLowerCase();
  if (full.startsWith(needle)) return 0;
  if (tail.startsWith(needle)) return 1;
  if (full.includes(needle)) return 2;
  return null;
};

/** Pure matching/ranking shared by the editor Adapter and the Preact menu view. */
export const matchingMentionSeats = (
  seats: readonly MentionableSeat[],
  query: string,
): readonly MentionableSeat[] => seats
  .map((seat) => ({ seat, rank: rankMatch(seat.seat, query) }))
  .filter((entry): entry is { seat: MentionableSeat; rank: number } => entry.rank !== null)
  .sort((a, b) => a.rank - b.rank || Number(b.seat.present) - Number(a.seat.present) || a.seat.seat.localeCompare(b.seat.seat))
  .map((entry) => entry.seat);
import { mentionableSeats } from "@zettel/marginalia";
