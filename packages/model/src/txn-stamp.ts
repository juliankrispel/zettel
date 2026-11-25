import { withClock, type PositionId, type Stamp } from "./ids.js";

// The stamp a register write stores: the op's id carrying the TRANSACTION's clock and nothing
// else. A `clock` that rode in on the id itself is dropped first, so a clockless transaction
// stores no clock however its ids arrived (`withClock` alone would keep it, since it returns the
// id untouched at clock 0), and the high-water mark a carry reports stays the one a cold walk
// finds. `applyOp` and the reading index's fold both stamp through here, so they agree on every
// winner. Model-internal: not exported from the package.
export const txnStamp = (id: Stamp, clock: number | undefined): Stamp => {
  if (!("clock" in id)) return withClock(id, clock);
  const bare: PositionId = { agent: id.agent, counter: id.counter };
  return withClock(bare, clock);
};
