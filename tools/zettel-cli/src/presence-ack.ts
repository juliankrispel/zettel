// THE PRESENCE-LEASE ACKNOWLEDGEMENT, lifted verbatim from `watch/index.ts` (board row 180) so
// that it outlives the `watch/` directory. A resident watcher stays connected indefinitely, but
// its SEAT is only evidence while delivered work is acknowledged: the butler arms an attention
// lease on a wake, and `answer --server` clears it through `/seat/ack`. `cmdAnswer` is the only
// caller, and the verb survives; the watcher that used to share this module does not.

const responseError = async (res: Response): Promise<Error & { status?: number }> => {
  let err: Error & { status?: number };
  try {
    const body = await res.json() as { error?: unknown };
    err = typeof body.error === "string" ? new Error(`HTTP ${res.status}: ${body.error}`) : new Error(`HTTP ${res.status}`);
  } catch {
    err = new Error(`HTTP ${res.status}`);
  }
  err.status = res.status;
  return err;
};

export const acknowledgeSeat = async (butler: string, seat: string, file: string): Promise<void> => {
  const res = await fetch(`${butler.replace(/\/$/, "")}/seat/ack`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ seat, file }),
    signal: AbortSignal.timeout(1500),
  });
  if (!res.ok) throw await responseError(res);
};
