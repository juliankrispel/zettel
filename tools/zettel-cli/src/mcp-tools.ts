import { Client, loadDoc } from "@zettel/collaboration";
import { readThreads, seatsInDoc } from "@zettel/marginalia";
import { readDir, writeTxn } from "./doc-io.ts";
import { blockReading, bodyReadings, renderBody, renderThreads } from "./reading.ts";
import { findReadings, renderFindText } from "./find.ts";
import type { CustodyHandlers } from "./custody.ts";
import type { McpCtx, McpRecordEntry, McpTool } from "./mcp.ts";

// THE FIRST CALLER (spec §6). Every tool is a thin wrapper over the same Client verbs the CLI
// uses — cmdComment's mint-both-then-write-both shape included — so no second write model is
// born here (ADR 026 stays unimplemented, deliberately).

// WRITES SERIALIZE PER RECORD. Two concurrent writes under one seat would mint the same
// counter; the second writeTxn would refuse on wx (safe — the record cannot corrupt), but a
// refusal for a race the host caused is the host's to prevent. A promise chain per dir is the
// whole lock; the map is module-level because the host is one process.
const locks = new Map<string, Promise<unknown>>();
const withLock = <T>(dir: string, act: () => T): Promise<T> => {
  const prev = locks.get(dir) ?? Promise.resolve();
  const next = prev.then(act, act);
  locks.set(dir, next.then(() => undefined, () => undefined));
  return next;
};

const found = (ctx: McpCtx, name: unknown): McpRecordEntry => {
  if (typeof name !== "string" || name === "") throw new Error("name the record: {\"record\": …}");
  const hit = ctx.resolveDir(name);
  if (hit === null) throw new Error(`no record named ${JSON.stringify(name)} on this shelf`);
  return hit;
};
const asString = (args: Record<string, unknown>, key: string): string => {
  const v = args[key];
  if (typeof v !== "string" || v === "") throw new Error(`${key} is required: {"${key}": …}`);
  return v;
};
const clientFor = (dir: string, seat: string): Client => {
  const { baseJson, txns } = readDir(dir);
  return new Client(seat, baseJson, txns);
};

// EVERY `call` IS `async` ON PURPOSE: a refusal thrown before the first await must arrive as a
// rejection, which is the one shape both handleMcp's try/await and a test's assert.rejects see.
export const zettelTools = (custody: CustodyHandlers | null): readonly McpTool[] => [
  {
    name: "zettel_list_records",
    description: "Every record on this host's shelf, with its custody (held = app-held; file = file-backed).",
    inputSchema: { type: "object", properties: {} },
    call: async (_args, ctx) => JSON.stringify(ctx.list().map((e) =>
      e.custody === "held" ? { name: e.name, custody: e.custody } : { name: e.name, custody: e.custody, dir: e.dir })),
  },
  {
    name: "zettel_create_record",
    description: "Birth an app-held record. Refuses a name already on the shelf, either custody.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string" }, seat: { type: "string", description: "the seat that owns the birth transaction, e.g. cc/my-session" } },
      required: ["name", "seat"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const name = asString(args, "name");
      const seat = asString(args, "seat");
      if (ctx.resolveDir(name) !== null) throw new Error(`a record named ${JSON.stringify(name)} is already on this shelf`);
      return JSON.stringify({ ...custody.birth(name, seat), custody: "held" });
    },
  },
  {
    name: "zettel_read",
    description:
      "Read a record. view=\"body\" (default): every block with its handle and author, then the " +
      "comment threads. view=\"comments\": just the comment threads. view=\"handles\": just the " +
      "blocks, for picking a handle to comment or reply against.",
    inputSchema: {
      type: "object",
      properties: {
        record: { type: "string" },
        view: { type: "string", enum: ["body", "comments", "handles"], description: "default: body" },
      },
      required: ["record"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const view = args["view"] ?? "body";
      if (view !== "body" && view !== "comments" && view !== "handles") {
        throw new Error(`view must be "body", "comments", or "handles"`);
      }
      const { baseJson, txns } = readDir(dir);
      const doc = loadDoc(baseJson, txns);
      if (view === "comments") return renderThreads(readThreads(doc));
      const body = renderBody(bodyReadings(doc), { handles: true, authors: true });
      if (view === "handles") return body;
      const threads = readThreads(doc);
      return threads.length === 0 ? body : `${body}\n\n${renderThreads(threads)}`;
    },
  },
  {
    name: "zettel_find",
    description: "Search a record's blocks and replies for a substring. Read-only.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, query: { type: "string" } },
      required: ["record", "query"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const query = args["query"];
      // Not asString: an EMPTY query is refused by findReadings itself, with the CLI's own
      // wording (find.ts), so that refusal has exactly one source of truth. Only a missing or
      // non-string query is caught here.
      if (typeof query !== "string") throw new Error("query is required: {\"query\": …}");
      const { baseJson, txns } = readDir(dir);
      const doc = loadDoc(baseJson, txns);
      return renderFindText(findReadings(doc, query));
    },
  },
  {
    name: "zettel_comment",
    description: "Open a comment thread on a block (by handle from zettel_read), with its first reply.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, text: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "text", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const text = asString(args, "text");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const c = clientFor(dir, seat);
        const block = blockReading(c.doc, handle);
        if (block === null) throw new Error(`no block with handle ${JSON.stringify(handle)}; zettel_read lists them`);
        if (block.from === block.to) throw new Error("cannot comment an empty block");
        // MINT BOTH, THEN WRITE BOTH — cmdComment's whole-write shape: a refused reply must
        // not leave a permanent empty thread in an append-only record.
        const { file, handle: thread } = c.comment(block.from, block.to, "mcp/comment", Date.now());
        const reply = c.replyMarkdown(thread, text, "mcp/comment", Date.now(), seatsInDoc(c.doc));
        writeTxn(dir, file);
        writeTxn(dir, reply);
        return JSON.stringify({ thread });
      });
    },
  },
  {
    name: "zettel_reply",
    description: "Reply on an existing thread (by thread handle). Markdown; @mentions of seats present in the doc are linked.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, handle: { type: "string" }, markdown: { type: "string" }, seat: { type: "string" } },
      required: ["record", "handle", "markdown", "seat"],
    },
    call: async (args, ctx) => {
      const { dir } = found(ctx, args["record"]);
      const handle = asString(args, "handle");
      const markdown = asString(args, "markdown");
      const seat = asString(args, "seat");
      return withLock(dir, () => {
        const c = clientFor(dir, seat);
        writeTxn(dir, c.replyMarkdown(handle, markdown, "mcp/reply", Date.now(), seatsInDoc(c.doc)));
        return JSON.stringify({ replied: handle });
      });
    },
  },
  {
    name: "zettel_export_record",
    description: "Materialize an app-held record as a .zettel directory at dest. The held record stays live; the export is a snapshot.",
    inputSchema: {
      type: "object",
      properties: { record: { type: "string" }, dest: { type: "string" } },
      required: ["record", "dest"],
    },
    call: async (args, ctx) => {
      if (custody === null) throw new Error("this host holds no custody; it was started without a held root");
      const entry = found(ctx, args["record"]);
      if (entry.custody !== "held") throw new Error(`${entry.name} is not app-held; a file-backed record needs no export`);
      return withLock(entry.dir, () => JSON.stringify(custody.exportTo(entry.dir, asString(args, "dest"))));
    },
  },
];
