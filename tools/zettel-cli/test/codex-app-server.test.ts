import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createCodexAppServerHost,
  type AppServerTransport,
} from "../src/codex-app-server.ts";

class ScriptedTransport implements AppServerTransport {
  readonly sent: Record<string, unknown>[] = [];
  readonly #messages: Array<(message: Record<string, unknown>) => void> = [];
  readonly #exits: Array<(error: Error | null) => void> = [];
  closed = 0;

  send(message: Record<string, unknown>): void {
    this.sent.push(message);
    const id = message.id;
    if (message.method === "initialize") this.emit({ id, result: {} });
    if (message.method === "thread/start") this.emit({ id, result: { thread: { id: "thread-7" } } });
    if (message.method === "thread/resume") this.emit({ id, result: { thread: { id: "thread-existing" } } });
    if (message.method === "turn/start") {
      this.emit({ id, result: { turn: { id: "turn-9", status: "inProgress" } } });
      this.emit({
        method: "item/completed",
        params: {
          item: {
            id: "item-2",
            type: "agentMessage",
            phase: "final_answer",
            text: JSON.stringify({ declaration: "settled", summary: "answered all four" }),
          },
        },
      });
      this.emit({ method: "turn/completed", params: { turn: { id: "turn-9", status: "completed" } } });
    }
  }

  onMessage(listener: (message: Record<string, unknown>) => void): void { this.#messages.push(listener); }
  onExit(listener: (error: Error | null) => void): void { this.#exits.push(listener); }
  close(): Promise<void> { this.closed += 1; return Promise.resolve(); }
  emit(message: Record<string, unknown>): void {
    queueMicrotask(() => { for (const listener of this.#messages) listener(message); });
  }
}

test("App Server host starts a record-confined thread and returns the authoritative final item", async () => {
  const transport = new ScriptedTransport();
  const threads: string[] = [];
  const host = createCodexAppServerHost({
    cwd: "/tmp/collab.zettel",
    transport,
    onThread: (thread) => { threads.push(thread); },
  });

  const result = await host.runTurn("answer the wake");
  assert.deepEqual(result, { declaration: "settled", summary: "answered all four" });
  assert.deepEqual(threads, ["thread-7"]);

  const start = transport.sent.find((message) => message.method === "thread/start")!;
  assert.equal((start.params as Record<string, unknown>).approvalPolicy, "never");
  const turn = transport.sent.find((message) => message.method === "turn/start")!;
  const params = turn.params as Record<string, unknown>;
  assert.deepEqual(params.sandboxPolicy, {
    type: "workspaceWrite",
    writableRoots: ["/tmp/collab.zettel"],
    networkAccess: false,
    excludeTmpdirEnvVar: true,
    excludeSlashTmp: true,
  });
  assert.ok(params.outputSchema, "settlement attestation must be structured, not parsed from prose");
  await host.close();
  assert.equal(transport.closed, 1);
});

test("--codex-thread resumes the named thread instead of starting a second one", async () => {
  const transport = new ScriptedTransport();
  const host = createCodexAppServerHost({
    cwd: "/tmp/collab.zettel",
    threadId: "thread-existing",
    transport,
  });
  await host.runTurn("continue the sitting");
  assert.equal(transport.sent.some((message) => message.method === "thread/start"), false);
  const resume = transport.sent.find((message) => message.method === "thread/resume")!;
  assert.equal((resume.params as Record<string, unknown>).threadId, "thread-existing");
  await host.close();
});
