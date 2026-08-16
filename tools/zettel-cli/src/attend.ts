import type { Wake } from "./watch/decide.ts";
import type { Watcher } from "./watch/index.ts";
import type { SettlementStatus } from "./interaction-state.ts";
export type { SettlementStatus } from "./interaction-state.ts";

export interface AttendTurnResult {
  /** Human-readable terminal report; completion itself is derived from the record. */
  readonly summary: string;
}

export interface AttendHost {
  /** Establish the operator-authorized runtime and session before any presence is claimed. */
  start(): Promise<void>;
  /** Unexpected runtime death. Expected close() must not notify this channel. */
  onExit(listener: (error: Error) => void): void;
  runTurn(prompt: string): Promise<AttendTurnResult>;
  close(): Promise<void>;
}

export interface AttendLoop {
  /** Wait until every wake already accepted by the adapter has reached a terminal outcome. */
  drained(): Promise<void>;
  stop(): Promise<void>;
}

export interface AttendLoopOptions {
  readonly dir: string;
  readonly seat: string;
  readonly cli?: string;
  readonly maxTurns: number;
  /** Reconcile durable work that predates this process before waiting for a fresh doorbell. */
  readonly reconcileOnStart?: boolean;
  readonly startWatch: (
    onWakes: (wakes: readonly Wake[]) => void,
    onReady: () => void,
    onTerminal: (error: Error) => void,
  ) => Watcher;
  readonly host: AttendHost;
  /** Host-owned acknowledgement/working state, performed before the model is asked to act. */
  readonly pickup: (wakes: readonly Wake[]) => Promise<void>;
  readonly settlement: () => Promise<SettlementStatus>;
  readonly clearLiveState: (summary: string) => Promise<void>;
  readonly abandon: (reason: string) => Promise<void>;
  readonly log: (line: string) => void;
  readonly onFatal?: (error: Error) => void;
}

const wakePrompt = (dir: string, seat: string, cli: string, wakes: readonly Wake[]): string => [
  `A Zettel document has summoned your exact seat, ${seat}.`,
  `Record directory: ${dir}`,
  ...(wakes.length === 0
    ? ["No fresh wake was required: this host found durable unanswered work while starting."]
    : ["Wake transactions:", ...wakes.map((wake) => `- ${wake.file} from ${wake.from}`)]),
  "",
  "This is a hosted collaboration turn. Start by reading the record, all comments, and your unanswered turns.",
  "Answer the wake file(s), then reconcile every involved thread where somebody else spoke last.",
  `Use only this CLI for record writes: ${cli}`,
  "Do not pass --server; this host owns acknowledgement and live state.",
  "Complete assigned document work and report it on-thread, or explicitly defer it on-thread, before ending the turn.",
  "Return the required structured summary. The host, not this turn, decides whether durable work remains.",
].join("\n");

const continuationPrompt = (
  dir: string,
  seat: string,
  record: SettlementStatus,
): string => [
  `Continue the Zettel interaction for ${seat} in ${dir}.`,
  `The independent record check reports ${record.unansweredCount} unanswered ` +
    `turn${record.unansweredCount === 1 ? "" : "s"}.`,
  ...(record.threads.length === 0 ? [] : [`Threads still owed: ${record.threads.join(", ")}`]),
  "Read the named threads and keep interacting. Finish assigned work and report or defer it on-thread before ending the turn.",
].join("\n");

const asError = (error: unknown): Error => error instanceof Error ? error : new Error(String(error));

const driveInteraction = async (opts: AttendLoopOptions, wakes: readonly Wake[]): Promise<string> => {
  let prompt = wakePrompt(opts.dir, opts.seat, opts.cli ?? "zettel", wakes);
  for (let turn = 1; turn <= opts.maxTurns; turn++) {
    const subject = wakes.length === 0 ? "durable backlog" : wakes.map((wake) => wake.file).join(", ");
    opts.log(`starting Codex turn ${turn}/${opts.maxTurns} for ${subject}`);
    const result = await opts.host.runTurn(prompt);
    const record = await opts.settlement();
    if (record.seat !== opts.seat) {
      throw new Error(`settlement status belongs to ${record.seat}, not hosted seat ${opts.seat}`);
    }
    if (record.settled) {
      opts.log(`record clear after ${turn} Codex turn${turn === 1 ? "" : "s"}: ${result.summary}`);
      return result.summary;
    }
    prompt = continuationPrompt(opts.dir, opts.seat, record);
  }
  throw new Error(`reached the ${opts.maxTurns}-turn safety limit while durable unanswered work remained`);
};

/**
 * Host-owned wake → model-turn scheduling. `watch` still starts nothing by itself; this loop is
 * entered only by the explicit attended-host verb and wires the callback the field incident was
 * missing. Wakes are serialized so one seat never has two Codex turns writing concurrently.
 */
export const startAttendLoop = async (opts: AttendLoopOptions): Promise<AttendLoop> => {
  let stopped = false;
  let operatorStopping = false;
  // Accepted batches whose host-owned live state has not reached settlement yet. A count, not a
  // boolean: a second wake can be acknowledged while the first model turn is still active.
  let openWork = 0;
  let hostClosed = false;
  let pending = 0;
  let tail = Promise.resolve();
  // Pickup and clear share one live-state queue. If a new wake lands while a final clear is in
  // flight, its pickup is ordered after that clear and therefore cannot be erased by it.
  let liveStateTail = Promise.resolve();
  const liveStateInFlight = new Set<Promise<Error | null>>();
  let idleWaiters: Array<() => void> = [];
  let watcher: Watcher | null = null;
  let seatClaimed = false;

  const settleIdle = (): void => {
    if (pending !== 0) return;
    const waiters = idleWaiters;
    idleWaiters = [];
    for (const resolve of waiters) resolve();
  };

  const closeHost = async (): Promise<void> => {
    if (hostClosed) return;
    hostClosed = true;
    await opts.host.close();
  };

  const leaveWatcher = async (): Promise<void> => {
    if (watcher === null) return;
    if (!seatClaimed) {
      // A refused or not-yet-confirmed claim is not ours to release. In particular, a 423 means
      // another live process owns this exact seat; POSTing release here would evict the innocent.
      watcher.stop(false);
      return;
    }
    if (watcher.leave !== undefined) await watcher.leave();
    else watcher.stop();
    seatClaimed = false;
  };

  const queueLiveState = (action: () => Promise<void>): Promise<Error | null> => {
    let tracked!: Promise<Error | null>;
    const outcome = liveStateTail.then(action).then(() => null, (error) => asError(error));
    // Keep the queue usable after a failed operation. The caller receives and handles the error.
    liveStateTail = outcome.then(() => {});
    tracked = outcome.then((result) => {
      liveStateInFlight.delete(tracked);
      return result;
    });
    liveStateInFlight.add(tracked);
    return tracked;
  };

  const finishAcceptedWork = async (summary: string): Promise<void> => {
    // Only the last accepted batch may clear the seat. When another batch is already queued, its
    // delivery-time pickup remains the current claim until that batch reaches settlement too.
    if (openWork === 1) {
      const clearError = await queueLiveState(() => opts.clearLiveState(summary));
      if (clearError !== null) throw clearError;
    }
    openWork -= 1;
  };

  const fail = async (error: unknown): Promise<void> => {
    if (operatorStopping || stopped) return;
    const cause = asError(error);
    const reason = `Codex host failed: ${cause.message}`;
    // Refuse new delivery before waiting for bounded live-state requests. Otherwise Promise.all
    // could miss a pickup added after it took its snapshot.
    stopped = true;
    try {
      await leaveWatcher();
    } catch (leaveError) {
      cause.message += `; seat goodbye also failed: ${asError(leaveError).message}`;
    }
    // A later wake may already be posting its working claim while an earlier model turn fails.
    // Let those bounded pickup requests finish before clearing, or a late POST can resurrect the
    // claim after abandonment appeared to succeed.
    await Promise.all(liveStateInFlight);
    if (openWork > 0) {
      try {
        await opts.abandon(reason);
        openWork = 0;
      } catch (abandonError) {
        cause.message += `; abandonment cleanup also failed: ${asError(abandonError).message}`;
      }
    }
    try {
      await closeHost();
    } catch (closeError) {
      cause.message += `; app-server shutdown also failed: ${asError(closeError).message}`;
    }
    opts.onFatal?.(cause);
  };

  const schedule = (wakes: readonly Wake[]): void => {
    if (stopped) return;
    openWork += 1;
    // Pickup begins at DELIVERY, outside the serialized model-turn tail. A wake arriving while a
    // long turn is active must not spend its 120-second acknowledgement lease waiting behind that
    // turn. The model work remains serialized; only the host-owned ack/working POST starts now.
    let pickup: Promise<Error | null>;
    try {
      // Reflect rejection into a value immediately. The serialized tail may not await this for
      // minutes, and leaving a rejected Promise unattached until then would surface as an
      // unhandled rejection even though the host intends to handle it in order.
      pickup = queueLiveState(() => opts.pickup(wakes));
    } catch (error) {
      pickup = Promise.resolve(asError(error));
    }
    pending += 1;
    tail = tail
      // A fatal outcome stops the sitting. Wakes that were queued before the failing turn
      // reached its catch must not start new work after abandonment has already been declared.
      .then(async () => {
        if (stopped) return;
        const pickupError = await pickup;
        if (pickupError !== null) throw pickupError;
        const summary = await driveInteraction(opts, wakes);
        await finishAcceptedWork(summary);
      })
      .catch(fail)
      .finally(() => {
        pending -= 1;
        settleIdle();
      });
  };

  const accept = (wakes: readonly Wake[]): void => {
    if (wakes.length !== 0) schedule(wakes);
  };

  let startupReconciliationScheduled = false;
  const ready = (): void => {
    seatClaimed = true;
    if (startupReconciliationScheduled || opts.reconcileOnStart !== true) return;
    startupReconciliationScheduled = true;
    pending += 1;
    tail = tail
      .then(async () => {
        if (stopped) return;
        const record = await opts.settlement();
        if (!record.settled) {
          openWork += 1;
          const pickupError = await queueLiveState(() => opts.pickup([]));
          if (pickupError !== null) throw pickupError;
          const summary = await driveInteraction(opts, []);
          await finishAcceptedWork(summary);
        }
      })
      .catch(fail)
      .finally(() => {
        pending -= 1;
        settleIdle();
      });
  };

  const terminal = (error: Error): void => {
    if (stopped) return;
    // A lease expiry or duplicate-seat refusal invalidates the sitting now. Do not put failure
    // behind the model-turn tail: the active turn may be exactly what has stalled.
    const activeTail = tail;
    pending += 1;
    tail = Promise.all([activeTail, fail(error)])
      .then(() => {})
      .finally(() => {
        pending -= 1;
        settleIdle();
      });
  };

  // CAPABILITY BEFORE PRESENCE. Dispatch routes on the roster, so a seat claim is a promise that
  // this process can accept work now. Starting the runtime after the claim would leave a window
  // where a wake is "delivered" to nobody; it would also defer a missing binary from the human's
  // startup command to the worst possible moment, the first delivery.
  const startup = { failure: null as Error | null };
  opts.host.onExit((error) => {
    if (watcher === null) {
      startup.failure ??= error;
      return;
    }
    terminal(error);
  });
  try {
    await opts.host.start();
  } catch (error) {
    stopped = true;
    const cause = asError(error);
    try { await closeHost(); } catch (closeError) {
      cause.message += `; runtime shutdown also failed: ${asError(closeError).message}`;
    }
    throw new Error(`runtime unavailable before seat claim: ${cause.message}`);
  }
  if (startup.failure !== null) {
    stopped = true;
    try { await closeHost(); } catch (closeError) {
      startup.failure.message += `; runtime shutdown also failed: ${asError(closeError).message}`;
    }
    throw new Error(`runtime exited before seat claim: ${startup.failure.message}`);
  }

  // Subscribe only after start() proved the runtime and session ready. A wake emitted during
  // watcher startup is accepted onto `tail` and cannot run until this stack returns, by which
  // point `watcher` has been assigned for fatal cleanup.
  watcher = opts.startWatch(accept, ready, terminal);

  return {
    drained: () => pending === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => { idleWaiters.push(resolve); }),
    stop: async () => {
      operatorStopping = true;
      stopped = true;
      let stopError: Error | null = null;
      // Withdraw presence before removing capability. No new wake can be routed to a runtime the
      // operator is closing, and this explicit goodbye never consumes one-shot park semantics.
      try {
        await leaveWatcher();
      } catch (error) {
        stopError ??= asError(error);
      }
      // Close before awaiting the model tail: this interrupts an active turn, whose queued catch
      // recognizes the operator stop rather than reporting a host crash.
      try {
        await closeHost();
      } catch (error) {
        stopError ??= asError(error);
      }
      await Promise.all(liveStateInFlight);
      if (openWork > 0) {
        try {
          await opts.abandon("Codex host stopped by operator");
          openWork = 0;
        } catch (error) {
          stopError ??= asError(error);
        }
      }
      await tail;
      if (stopError !== null) throw stopError;
    },
  };
};
