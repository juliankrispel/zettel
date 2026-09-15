/** An advisory host reading, separate from the roster of open connections. */
export interface SeatAvailability {
  readonly seat: string;
  readonly available: boolean;
  readonly lastListening?: number;
}

export const parseAvailability = (json: string): readonly SeatAvailability[] | null => {
  try {
    const rows: unknown = JSON.parse(json);
    return Array.isArray(rows) && rows.every(row => row !== null && typeof row === "object"
      && typeof row.seat === "string" && typeof row.available === "boolean"
      && (row.lastListening === undefined || (typeof row.lastListening === "number" && Number.isFinite(row.lastListening))))
      ? rows : null;
  } catch { return null; }
};

export const absenceLabel = (row: SeatAvailability | undefined): string => row?.lastListening === undefined
  ? "Nobody holds this seat"
  : `Away · last listening ${new Date(row.lastListening).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}`;
