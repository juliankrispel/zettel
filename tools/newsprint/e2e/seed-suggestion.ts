// tools/newsprint/e2e/seed-suggestion.ts -- suggested-edit.e2e.ts's seed step. `zettel_suggest`
// is MCP-layer only (spec §2.5), so this calls the REAL tool handler against the session's
// file-backed record, exactly as seed-margin-question.ts does for `zettel_ask`. Not `*.e2e.ts`.
import { registerCommentIsland } from "@zettel/island-comment";
import { zettelTools } from "../../zettel-cli/src/mcp-tools.ts";
import type { McpCtx } from "../../zettel-cli/src/mcp.ts";

registerCommentIsland();
const [, , dir, seat, handle, text, note, thread, replyTo] = process.argv;
if (dir === undefined || seat === undefined || handle === undefined || text === undefined) {
  console.error("usage: seed-suggestion.ts <dir> <seat> <blockHandle> <newText> [note] [thread] [replyTo]");
  process.exit(1);
}
const ctx: McpCtx = {
  list: () => [{ name: "r", dir, custody: "file" }],
  resolveDir: (name) => (name === "r" ? { name: "r", dir, custody: "file" } : null),
};
const tool = zettelTools(null).find((t) => t.name === "zettel_suggest");
if (tool === undefined) throw new Error("seed-suggestion: no zettel_suggest tool registered");
process.stdout.write(await tool.call({ record: "r", seat, handle, text, ...(note ? { note } : {}), ...(thread ? { thread } : {}), ...(replyTo ? { replyTo } : {}) }, ctx));
