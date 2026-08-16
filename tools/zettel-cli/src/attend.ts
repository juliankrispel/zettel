import type { Wake } from "./watch/decide.ts";
import type { Watcher } from "./watch/index.ts";
import type { SettlementStatus } from "./interaction-state.ts";
export type { SettlementStatus } from "./interaction-state.ts";

export interface AttendTurnResult {
  /** The model's explicit claim. The record is checked independently before it is believed. */
  readonly declaration: "continue" | "settled";
  readonly summary: string;
}

export interface AttendHost {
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
  readonly declareSettled: (summary: string) => Promise<void>;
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
  "Complete assigned document work, report it on-thread, or explicitly defer it on-thread before declaring settlement.",
  "Return the required structured result. Use declaration=settled only when the interaction is genuinely complete; otherwise use continue.",
].join("\n");

const continuationPrompt = (
  dir: string,
  seat: string,
  result: AttendTurnResult,
  record: SettlementStatus,
): string => [
  `Continue the Zettel interaction for ${seat} in ${dir}.`,
  `Your previous declaration was ${result.declaration}; the independent record check reports ` +
    `${record.unansweredCount} unanswered turn${record.unansweredCount === 1 ? "" : "s"}.`,
  ...(record.threads.length === 0 ? [] : [`Threads still owed: ${record.threads.join(", ")}`]),
  "Do not stop at a final message. Read the named threads, keep interacting, and return declaration=settled only after the record is clear and assigned work is reported or deferred on-thread.",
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
    if (result.declaration === "settled" && record.settled) {
      opts.log(`settled after ${turn} Codex turn${turn === 1 ? "" : "s"}: ${result.summary}`);
      return result.summary;
    }
    prompt = continuationPrompt(opts.dir, opts.seat, result, record);
  }
  throw new Error(`reached the ${opts.maxTurns}-turn safety limit without a valid settlement declaration`);
};

/**
 * Host-owned wake → model-turn scheduling. `watch` still starts nothing by itself; this loop is
 * entered only by the explicit attended-host verb and wires the callback the field incident was
 * missing. Wakes are serialized so one seat never has two Codex turns writing concurrently.
 */
export const startAttendLoop = (opts: AttendLoopOptions): AttendLoop => {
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
      const clearError = await queueLiveState(() => opts.declareSettled(summary));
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
    watcher?.stop();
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

  // Subscribe synchronously. A wake emitted during startup is accepted onto `tail` and cannot run
  // until this call stack returns, by which point `watcher` has been assigned for fatal cleanup.
  watcher = opts.startWatch(accept, ready, terminal);

  return {
    drained: () => pending === 0
      ? Promise.resolve()
      : new Promise<void>((resolve) => { idleWaiters.push(resolve); }),
    stop: async () => {
      operatorStopping = true;
      stopped = true;
      watcher?.stop();
      let stopError: Error | null = null;
      // Close first: if a turn is active this interrupts it, and the queued catch recognizes the
      // operator stop rather than reporting a host crash. Waiting for `tail` first would make
      // Ctrl-C wait for the very model turn it is intended to stop.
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
