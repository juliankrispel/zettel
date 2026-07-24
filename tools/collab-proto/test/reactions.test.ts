import { test } from "node:test";
import assert from "node:assert/strict";
import { readAgent } from "../../zettel-cli/src/args.ts";

test("readAgent: --agent <id> is extracted, positionals preserved", () => {
  const { agent, rest } = readAgent(["react", "dir", "--agent", "julian", "th", "bl", "👍"]);
  assert.equal(agent, "julian");
  assert.deepEqual(rest, ["react", "dir", "th", "bl", "👍"]);
});

test("readAgent: --agent=<id> form", () => {
  const { agent, rest } = readAgent(["reply", "dir", "--agent=advisor/x", "th", "hi"]);
  assert.equal(agent, "advisor/x");
  assert.deepEqual(rest, ["reply", "dir", "th", "hi"]);
});

test("readAgent: default when absent", () => {
  const { agent, rest } = readAgent(["read", "dir"]);
  assert.equal(agent, "advisor/cli");
  assert.deepEqual(rest, ["read", "dir"]);
});
