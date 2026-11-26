import { withClock, type Stamp } from "./ids.js";

// The stamp a register write stores: the op's id carrying the TRANSACTION's clock and nothing
// else. `withClock` is authoritative over the id's own clock (one that rode in on the id is
// replaced, and dropped at clock 0), so a clockless transaction stores no clock however its ids
// arrived, and the high-water mark a carry reports stays the one a cold walk finds. Kept as the
// named seam `applyOp` and the reading index's fold both stamp through, so they agree on every
// winner. Model-internal: not exported from the package.
export const txnStamp = (id: Stamp, clock: number | undefined): Stamp => withClock(id, clock);
