import { PKG_VERSION } from "./paths.ts";

// THE MCP DOOR, HAND-ROLLED ON PURPOSE. Slice 1 speaks five JSON-RPC methods; an SDK would be
// this repo's first runtime dependency for a protocol whose needed surface fits on one screen.
// Transport is streamable-HTTP's degenerate case: one POST, one JSON reply, no SSE stream —
// enough for `claude mcp add --transport http`.

export interface McpRecordEntry { readonly name: string; readonly dir: string; readonly custody: "held" | "file" }
export interface McpCtx {
  /** The HTTP response closed before the tool finished. Long reads must release presence. */
  readonly signal?: AbortSignal;
  /** Seats a live connection or a listening session already holds here; a wait must not duplicate
   *  work already handed out. */
  readonly seatsHere?: (dir: string) => readonly string[];
  readonly list: () => readonly McpRecordEntry[];
  readonly resolveDir: (name: string) => McpRecordEntry | null;
}
export interface McpTool {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Record<string, unknown>;
  readonly call: (args: Record<string, unknown>, ctx: McpCtx) => Promise<string>;
}
export interface McpReply { readonly status: number; readonly body: string | null }

export const MCP_PROTOCOL = "2025-06-18";

type Id = string | number;
const resultOf = (id: Id, result: unknown): McpReply =>
  ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id, result }) });
const errorOf = (id: Id | null, code: number, message: string): McpReply =>
  ({ status: 200, body: JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }) });

export const handleMcp = async (
  tools: readonly McpTool[], body: string, ctx: McpCtx,
): Promise<McpReply> => {
  let msg: { id?: unknown; method?: unknown; params?: unknown };
  try { msg = JSON.parse(body) as typeof msg; }
  catch { return errorOf(null, -32700, "the body is not JSON"); }
  const method = typeof msg.method === "string" ? msg.method : null;
  // ABSENT is a notification; PRESENT-BUT-WRONG-SHAPE is a malformed request. Presence, via
  // hasOwnProperty, tells those apart -- `typeof msg.id === "string" || "number"` alone cannot,
  // because it types an absent id and a present-but-object id the same way (both fall to
  // `null`), and only the first of those is allowed to go unanswered under JSON-RPC's
  // notification rule.
  const idPresent = Object.prototype.hasOwnProperty.call(msg, "id");
  const id = typeof msg.id === "string" || typeof msg.id === "number" ? msg.id : null;
  if (method === null) return errorOf(id, -32600, "a request names its method");
  // A notification has no id and expects no answer. 202 with an empty body is the
  // streamable-HTTP shape for "heard".
  if (!idPresent) return { status: 202, body: null };
  // An id that IS present but is neither a string nor a number (an object, an array, a
  // boolean, even an explicit null) is a malformed request, not a notification -- answering it
  // with silence would swallow a caller's genuine mistake as though it had said nothing at all.
  if (id === null) return errorOf(null, -32600, "a request id must be a string or a number");

  if (method === "initialize") {
    return resultOf(id, {
      protocolVersion: MCP_PROTOCOL,
      capabilities: { tools: {} },
      // THE OUTWARD REGISTER. This string is what `claude mcp list` prints, so it is the
      // installed artifact's name — Colophon — not the internal one. "kasten" here meant a
      // reader who went looking for what they saw advertised found nothing under that name
      // anywhere on their machine.
      serverInfo: { name: "colophon", version: PKG_VERSION },
    });
  }
  if (method === "ping") return resultOf(id, {});
  if (method === "tools/list") {
    return resultOf(id, {
      tools: tools.map(({ name, description, inputSchema }) => ({
        name, description, inputSchema: { ...inputSchema, additionalProperties: false },
      })),
    });
  }
  if (method === "tools/call") {
    const params = (msg.params ?? {}) as { name?: unknown; arguments?: unknown };
    const tool = tools.find((t) => t.name === params.name);
    if (tool === undefined) return errorOf(id, -32602, `no tool named ${JSON.stringify(params.name)}`);
    const args = (params.arguments ?? {}) as Record<string, unknown>;
    // A TOOL'S REFUSAL IS A RESULT, NOT A PROTOCOL ERROR (MCP's own distinction): the model
    // reading isError can act on the sentence; a JSON-RPC error would read as a broken server.
    try {
      if (typeof args !== "object" || Array.isArray(args)) throw new Error("Tool arguments must be an object. Nothing was written.");
      const properties = tool.inputSchema["properties"] as Record<string, unknown> | undefined;
      const unknown = Object.keys(args).filter((key) => !Object.hasOwn(properties ?? {}, key));
      if (unknown.length > 0) throw new Error(
        `${tool.name}: unsupported arguments: ${unknown.join(", ")}. ` +
        `Supported arguments: ${Object.keys(properties ?? {}).join(", ") || "none"}. Nothing was written.`,
      );
      const text = await tool.call(args, ctx);
      return resultOf(id, { content: [{ type: "text", text }], isError: false });
    } catch (err) {
      return resultOf(id, { content: [{ type: "text", text: (err as Error).message }], isError: true });
    }
  }
  return errorOf(id, -32601, `this host does not speak ${JSON.stringify(method)}`);
};
