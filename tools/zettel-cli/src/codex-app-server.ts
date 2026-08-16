import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type { AttendHost, AttendTurnResult } from "./attend.ts";

type JsonObject = Record<string, unknown>;

export interface AppServerTransport {
  send(message: JsonObject): void;
  onMessage(listener: (message: JsonObject) => void): void;
  onExit(listener: (error: Error | null) => void): void;
  close(): Promise<void>;
}

export interface CodexHostOptions {
  readonly cwd: string;
  readonly threadId?: string;
  readonly codexBin?: string;
  readonly log?: (line: string) => void;
  readonly onThread?: (threadId: string) => void;
  /** Protocol injection for a deterministic gate; production leaves this unset. */
  readonly transport?: AppServerTransport;
}

const asObject = (value: unknown): JsonObject | null =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : null;

const spawnTransport = (codexBin: string, log: (line: string) => void): AppServerTransport => {
  const child: ChildProcessWithoutNullStreams = spawn(codexBin, ["app-server", "--stdio"], {
    stdio: ["pipe", "pipe", "pipe"],
  });
  const messageListeners: Array<(message: JsonObject) => void> = [];
  const exitListeners: Array<(error: Error | null) => void> = [];
  let exit: Promise<void>;
  let exitResolve: () => void = () => {};
  let exited = false;
  let failure: Error | null = null;
  let stderr = "";

  exit = new Promise<void>((resolve) => { exitResolve = resolve; });
  const finish = (error: Error | null): void => {
    if (exited) return;
    exited = true;
    failure = error;
    for (const listener of exitListeners) listener(error);
    exitResolve();
  };

  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      const message = asObject(JSON.parse(line));
      if (message === null) throw new Error("message is not an object");
      for (const listener of messageListeners) listener(message);
    } catch (error) {
      finish(new Error(`Codex App Server emitted invalid JSON: ${(error as Error).message}`));
      child.kill("SIGTERM");
    }
  });
  createInterface({ input: child.stderr }).on("line", (line) => {
    stderr = `${stderr}${stderr === "" ? "" : "\n"}${line}`.slice(-4000);
    log(`codex: ${line}`);
  });
  child.once("error", (error) => finish(new Error(`could not start ${codexBin}: ${error.message}`)));
  child.once("exit", (code, signal) => {
    if (failure !== null) return finish(failure);
    const how = signal === null ? `exit ${code ?? "unknown"}` : `signal ${signal}`;
    finish(new Error(`Codex App Server stopped (${how})${stderr === "" ? "" : `: ${stderr}`}`));
  });

  return {
    send: (message) => {
      if (exited || child.stdin.destroyed) throw failure ?? new Error("Codex App Server is not running");
      child.stdin.write(`${JSON.stringify(message)}\n`);
    },
    onMessage: (listener) => { messageListeners.push(listener); },
    onExit: (listener) => {
      exitListeners.push(listener);
      if (exited) queueMicrotask(() => listener(failure));
    },
    close: async () => {
      if (exited) return;
      child.stdin.end();
      const timer = setTimeout(() => child.kill("SIGTERM"), 2000);
      await exit;
      clearTimeout(timer);
    },
  };
};

interface PendingRequest {
  readonly resolve: (value: JsonObject) => void;
  readonly reject: (error: Error) => void;
}

interface ActiveTurn {
  id: string | null;
  lastMessage: string | null;
  finalMessage: string | null;
  earlyCompletion: JsonObject | null;
  readonly resolve: (value: AttendTurnResult) => void;
  readonly reject: (error: Error) => void;
}

const turnResult = (raw: string | null): AttendTurnResult => {
  if (raw === null) throw new Error("Codex turn completed without a final agent message");
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (error) {
    throw new Error(`Codex returned invalid structured output: ${(error as Error).message}`);
  }
  const object = asObject(parsed);
  const summary = object?.summary;
  if (typeof summary !== "string") {
    throw new Error("Codex structured output must contain a summary string");
  }
  return { summary };
};

class CodexAppServerClient implements AttendHost {
  readonly #transport: AppServerTransport;
  readonly #cwd: string;
  readonly #resumeThread: string | undefined;
  readonly #onThread: (threadId: string) => void;
  readonly #pending = new Map<number, PendingRequest>();
  readonly #exitListeners: Array<(error: Error) => void> = [];
  #nextId = 1;
  #threadId: string | null = null;
  #active: ActiveTurn | null = null;
  #start: Promise<void> | null = null;
  #closed = false;

  constructor(transport: AppServerTransport, opts: CodexHostOptions) {
    this.#transport = transport;
    this.#cwd = opts.cwd;
    this.#resumeThread = opts.threadId;
    this.#onThread = opts.onThread ?? (() => {});
    transport.onMessage((message) => this.#onMessage(message));
    transport.onExit((error) => {
      if (this.#closed) return;
      const cause = error ?? new Error("Codex App Server stopped");
      this.#fail(cause);
      for (const listener of this.#exitListeners) listener(cause);
    });
  }

  #request(method: string, params: JsonObject): Promise<JsonObject> {
    if (this.#closed) return Promise.reject(new Error("Codex App Server host is closed"));
    const id = this.#nextId++;
    return new Promise<JsonObject>((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      try {
        this.#transport.send({ method, id, params });
      } catch (error) {
        this.#pending.delete(id);
        reject(error as Error);
      }
    });
  }

  #notify(method: string, params: JsonObject = {}): void {
    this.#transport.send({ method, params });
  }

  #replyToServerRequest(message: JsonObject): void {
    const id = message.id;
    const method = typeof message.method === "string" ? message.method : "unknown";
    if (method === "item/commandExecution/requestApproval" || method === "item/fileChange/requestApproval") {
      this.#transport.send({ id, result: { decision: "decline" } });
      return;
    }
    if (method === "item/tool/requestUserInput") {
      this.#transport.send({ id, result: { answers: {} } });
      return;
    }
    if (method === "mcpServer/elicitation/request") {
      this.#transport.send({ id, result: { action: "decline", content: null, _meta: null } });
      return;
    }
    if (method === "currentTime/read") {
      this.#transport.send({ id, result: { currentTimeAt: Math.floor(Date.now() / 1000) } });
      return;
    }
    this.#transport.send({
      id,
      error: { code: -32601, message: `zettel attend does not implement App Server request ${method}` },
    });
  }

  #onMessage(message: JsonObject): void {
    if (message.method !== undefined) {
      if (message.id !== undefined) this.#replyToServerRequest(message);
      else this.#onNotification(message);
      return;
    }
    if (typeof message.id !== "number") return;
    const pending = this.#pending.get(message.id);
    if (pending === undefined) return;
    this.#pending.delete(message.id);
    const error = asObject(message.error);
    if (error !== null) {
      pending.reject(new Error(`Codex App Server request failed: ${String(error.message ?? "unknown error")}`));
      return;
    }
    const result = asObject(message.result);
    if (result === null) pending.reject(new Error("Codex App Server response had no object result"));
    else pending.resolve(result);
  }

  #onNotification(message: JsonObject): void {
    const params = asObject(message.params);
    if (params === null || this.#active === null) return;
    if (message.method === "item/completed") {
      const item = asObject(params.item);
      if (item?.type !== "agentMessage" || typeof item.text !== "string") return;
      this.#active.lastMessage = item.text;
      if (item.phase === "final_answer") this.#active.finalMessage = item.text;
      return;
    }
    if (message.method !== "turn/completed") return;
    const turn = asObject(params.turn);
    if (turn === null || typeof turn.id !== "string") return;
    // App Server writes notifications and responses on one stream, but a fast turn can finish
    // before the JavaScript continuation that consumes `turn/start`'s response runs. Preserve
    // that terminal event until the response tells us which turn this request started.
    if (this.#active.id === null) {
      this.#active.earlyCompletion = turn;
      return;
    }
    if (turn.id !== this.#active.id) return;
    this.#completeActive(turn);
  }

  #completeActive(turn: JsonObject): void {
    if (this.#active === null) return;
    const active = this.#active;
    this.#active = null;
    if (turn.status !== "completed") {
      active.reject(new Error(`Codex turn ${turn.id} ended with status ${String(turn.status)}`));
      return;
    }
    try {
      active.resolve(turnResult(active.finalMessage ?? active.lastMessage));
    } catch (error) {
      active.reject(error as Error);
    }
  }

  #fail(error: Error): void {
    for (const pending of this.#pending.values()) pending.reject(error);
    this.#pending.clear();
    this.#active?.reject(error);
    this.#active = null;
  }

  async #ensureStarted(): Promise<void> {
    if (this.#start !== null) return this.#start;
    this.#start = (async () => {
      await this.#request("initialize", {
        clientInfo: { name: "zettel_attend", title: "Zettel Attend", version: "1" },
        capabilities: { experimentalApi: false, requestAttestation: false },
      });
      this.#notify("initialized");
      const result = this.#resumeThread === undefined
        ? await this.#request("thread/start", {
            cwd: this.#cwd,
            approvalPolicy: "never",
            sandbox: "workspace-write",
          })
        : await this.#request("thread/resume", {
            threadId: this.#resumeThread,
            cwd: this.#cwd,
            approvalPolicy: "never",
            sandbox: "workspace-write",
          });
      const thread = asObject(result.thread);
      if (thread === null || typeof thread.id !== "string") {
        throw new Error("Codex App Server did not return a thread id");
      }
      this.#threadId = thread.id;
      this.#onThread(thread.id);
    })();
    return this.#start;
  }

  start(): Promise<void> {
    return this.#ensureStarted();
  }

  onExit(listener: (error: Error) => void): void {
    this.#exitListeners.push(listener);
  }

  async runTurn(prompt: string): Promise<AttendTurnResult> {
    if (this.#threadId === null) {
      throw new Error("Codex App Server runtime was not started by the operator before this turn");
    }
    if (this.#active !== null) throw new Error("Codex App Server already has an active turn");

    let resolveTurn: (value: AttendTurnResult) => void = () => {};
    let rejectTurn: (error: Error) => void = () => {};
    const completed = new Promise<AttendTurnResult>((resolve, reject) => {
      resolveTurn = resolve;
      rejectTurn = reject;
    });
    const active: ActiveTurn = {
      id: null,
      lastMessage: null,
      finalMessage: null,
      earlyCompletion: null,
      resolve: resolveTurn,
      reject: rejectTurn,
    };
    this.#active = active;
    try {
      const result = await this.#request("turn/start", {
        threadId: this.#threadId,
        input: [{ type: "text", text: prompt, text_elements: [] }],
        cwd: this.#cwd,
        approvalPolicy: "never",
        sandboxPolicy: {
          type: "workspaceWrite",
          writableRoots: [this.#cwd],
          networkAccess: false,
          excludeTmpdirEnvVar: true,
          excludeSlashTmp: true,
        },
        outputSchema: {
          type: "object",
          additionalProperties: false,
          properties: {
            summary: { type: "string" },
          },
          required: ["summary"],
        },
      });
      const turn = asObject(result.turn);
      if (turn === null || typeof turn.id !== "string") throw new Error("Codex App Server did not return a turn id");
      active.id = turn.id;
      if (active.earlyCompletion !== null && active.earlyCompletion.id === active.id) {
        this.#completeActive(active.earlyCompletion);
      }
    } catch (error) {
      if (this.#active === active) this.#active = null;
      active.reject(error as Error);
    }
    return completed;
  }

  async close(): Promise<void> {
    if (this.#closed) return;
    this.#closed = true;
    this.#fail(new Error("Codex App Server host closed"));
    await this.#transport.close();
  }
}

export const createCodexAppServerHost = (opts: CodexHostOptions): AttendHost => {
  const log = opts.log ?? (() => {});
  let client: CodexAppServerClient | null = null;
  let closed = false;
  const exitListeners: Array<(error: Error) => void> = [];
  const get = (): CodexAppServerClient => {
    if (closed) throw new Error("Codex App Server host is closed");
    if (client === null) {
      client = new CodexAppServerClient(
        opts.transport ?? spawnTransport(opts.codexBin ?? "codex", log),
        opts,
      );
      for (const listener of exitListeners) client.onExit(listener);
    }
    return client;
  };
  return {
    start: () => get().start(),
    onExit: (listener) => {
      exitListeners.push(listener);
      client?.onExit(listener);
    },
    runTurn: (prompt) => get().runTurn(prompt),
    close: async () => {
      if (closed) return;
      closed = true;
      await client?.close();
    },
  };
};
