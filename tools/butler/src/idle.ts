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
  /** The client set changed size. Call on every add and every remove. */
  readonly clientsChanged: (count: number) => void;
  /** The server is closing; stop counting. */
  readonly stop: () => void;
  /** Whether a countdown is currently running. Introspection for the gates. */
  readonly armed: () => boolean;
}

const NEVER: IdleWatch = {
  ready: () => {},
  clientsChanged: () => {},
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
  let clients = 0;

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
    if (!serving || clients > 0) return;
    timer = setTimeout(() => {
      timer = null;
      exit.onExit();
    }, exit.afterMs);
  };

  return {
    ready: () => { serving = true; reassess(); },
    clientsChanged: (count: number) => { clients = count; reassess(); },
    stop: () => { serving = false; disarm(); },
    armed: () => timer !== null,
  };
};
