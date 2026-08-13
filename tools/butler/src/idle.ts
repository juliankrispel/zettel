// IDLE-EXIT: continued existence requires an ongoing reason.
//
// The defect this exists to remove (2026-08-11: 38 butlers alive, 35 serving directories that
// no longer existed, oldest up twelve days) is not a missing signal handler. SIGKILL cannot be
// caught, so no enumeration of signals can close it -- the parent will always sometimes die
// impolitely. The assumption being deleted is that someone remembers to kill the butler.
//
// IDLE = NO CONNECTED SSE CLIENTS. Deliberately not "no recent requests": /working, /selection
// and /txn are fire-and-forget, and letting them extend a life would keep a butler alive for a
// writer who is not reading. A resident `zettel watch --butler` IS a real SSE client
// (watch/index.ts's connectPresence holds /events open with a blocking reader loop), so the
// doorbell is safe under this definition -- that verification is the spec's Pin 1.
//
// Spec: docs/superpowers/specs/2026-08-11-butler-idle-exit-design.md

export interface IdleExit {
  /** How long with nobody connected before this butler stops existing. */
  readonly afterMs: number;
  /** What "exit" means. The process-level meaning lives at the CLI, not here. */
  readonly onExit: () => void;
}

export interface IdleWatch {
  /** The socket is bound and serving. PIN 2: the countdown starts here, never at spawn. */
  readonly ready: () => void;
  /**
   * The number of REASONS TO EXIST changed — connected clients plus parked seats.
   *
   * Not "clients": a park is a seat this butler has promised to hold, which is an ongoing reason
   * within this module's own doctrine. Counting only clients would let a 120s park and a 120s
   * countdown start together and race, and the butler could exit out from under a seat it
   * promised to keep.
   */
  readonly reasonsChanged: (count: number) => void;
  /** The server is closing; stop counting. */
  readonly stop: () => void;
  /** Whether a countdown is currently running. Introspection for the gates. */
  readonly armed: () => boolean;
}

const NEVER: IdleWatch = {
  ready: () => {},
  reasonsChanged: () => {},
  stop: () => {},
  armed: () => false,
};

export const idleWatch = (exit: IdleExit | undefined): IdleWatch => {
  // No flag, no timer, no behaviour. This is not a fallback standing in for a missing value --
  // "runs until killed" is the bare butler's SPECIFIED contract, and a butler nobody armed is
  // one whose owner is a human who knows it exists.
  if (exit === undefined) return NEVER;

  let timer: NodeJS.Timeout | null = null;
  let serving = false;
  let reasons = 0;
  // Once true, no call to reassess() ever arms again -- see below. The contract is "onExit is
  // called at most once, ever," and that guarantee has to live HERE, not in whatever onExit is
  // wired to. A caller who wires onExit to process.exit gets away with a second firing by
  // accident (the process is already gone), but Task 4's tests wire it to a plain spy, and any
  // future caller might too -- the module cannot assume its own side effect will save it from
  // its own bug. So firing is a one-way transition checked at the single place arming happens,
  // not a flag re-checked at each call site (ready/reasonsChanged/stop), which would leave as
  // many chances to forget the check as there are call sites.
  let fired = false;

  const disarm = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };

  // Always disarm-then-decide. A reconnection must RESET the countdown, not resume a partially
  // spent one: a reader who leaves at t=0, returns at t=59 and leaves again at t=60 has been
  // present, and must buy a full new window rather than one second of grace.
  const reassess = (): void => {
    disarm();
    if (fired || !serving || reasons > 0) return;
    timer = setTimeout(() => {
      timer = null;
      fired = true;
      exit.onExit();
    }, exit.afterMs);
  };

  return {
    ready: () => { serving = true; reassess(); },
    reasonsChanged: (count: number) => { reasons = count; reassess(); },
    stop: () => { serving = false; disarm(); },
    armed: () => timer !== null,
  };
};
