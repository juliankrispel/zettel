// tools/newsprint/e2e/seed-margin-question.ts
//
// margin-question.e2e.ts's seed step for the QUESTION TURN, standalone (Task 9). `zettel_ask
// {thread}` (spec §3) is MCP-layer only -- no CLI door mints a margin question turn today (spec
// §6 defers `reply --ask` until someone asks from that seat) -- so this calls the REAL
// `zettel_ask` tool handler directly, against the session's file-backed record, exactly the way
// tools/zettel-cli/test/mcp-tools.test.ts's own fixtures do (`zettelTools(null)` + a bare
// `McpCtx` whose `resolveDir` just names the one directory). Real door, real kind vocabulary,
// real `Client.replyBlocks` underneath -- only the JSON-RPC transport is skipped, which is what
// makes this "simpler and equally real" (task-9-brief.md) rather than a stand-in.
//
// Not `*.e2e.ts`: playwright's testMatch would otherwise discover and run this as its own
// (empty) suite -- the same reason harness.ts isn't named that way either.
import { registerCommentIsland } from "@zettel/island-comment";
import { zettelTools } from "../../zettel-cli/src/mcp-tools.ts";
import type { McpCtx } from "../../zettel-cli/src/mcp.ts";

registerCommentIsland();

const [, , dir, seat, threadHandle, question, optionsJson, recommendedArg] = process.argv;
if (
  dir === undefined || seat === undefined || threadHandle === undefined ||
  question === undefined || optionsJson === undefined
) {
  console.error(
    "usage: seed-margin-question.ts <dir> <seat> <threadHandle> <question> <optionsJson> [recommendedIndex]",
  );
  process.exit(1);
}
const options = JSON.parse(optionsJson) as string[];
const recommended = recommendedArg !== undefined && recommendedArg !== "" ? Number(recommendedArg) : undefined;

// A ctx over exactly ONE file-backed record, named "r" -- the harness's own `DOC_NAME`. Mirrors
// mcp-tools.test.ts's `ctxOver`, but for a plain directory rather than a held root's listing:
// `resolveDir` is the only method any tool call below actually reaches.
const ctx: McpCtx = {
  list: () => [{ name: "r", dir, custody: "file" }],
  resolveDir: (name) => (name === "r" ? { name: "r", dir, custody: "file" } : null),
};

const tool = zettelTools(null).find((t) => t.name === "zettel_ask");
if (tool === undefined) throw new Error("seed-margin-question: no zettel_ask tool registered");

const result = await tool.call({
  record: "r", seat, thread: threadHandle, question, options,
  ...(recommended === undefined ? {} : { recommended }),
}, ctx);
process.stdout.write(result);
