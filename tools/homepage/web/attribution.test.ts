import { test } from "node:test";
import assert from "node:assert/strict";
import { agentColor } from "./attribution.ts";

test("agentColor: known agents use the palette", () => {
  assert.equal(agentColor("julian"), "#7a5a2e");
  assert.equal(agentColor("claude-cowork"), "#4a6a5a");
});

test("agentColor: unknown agents are deterministic and well-formed", () => {
  assert.match(agentColor("sam"), /^#[0-9a-f]{6}$/);
  assert.equal(agentColor("sam"), agentColor("sam"), "same agent → same colour");
});

test("agentColor: reserved-word agent ids don't collide with Object.prototype", () => {
  for (const id of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
    assert.match(agentColor(id), /^#[0-9a-f]{6}$/);
  }
});
