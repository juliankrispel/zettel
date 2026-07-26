import { test, expect } from "vitest";
import { agentColor } from "./agent-color.js";

// Characterization of the Finding 1 move: agentColor came down from
// tools/homepage/web/attribution.ts, where it was already load-bearing for reply attribution,
// the roster and showDeleted. These hexes were captured from the tools implementation BEFORE
// the move, so a changed colour is a red test here rather than a silently redecorated page.
const BASELINE: readonly (readonly [string, string])[] = [
  ["julian", "#7a5a2e"],
  ["claude-cowork", "#4a6a5a"],
  ["advisor/claude", "#684280"],
  ["import/html", "#804266"],
  ["cc/confident-pasteur-d734d6", "#684280"],
  ["cc/gloss-in-editor", "#80424f"],
];

test("agentColor: every seat keeps the colour it had before the move", () => {
  for (const [seat, hex] of BASELINE) expect(agentColor(seat)).toBe(hex);
});

test("agentColor: unknown seats are deterministic and well-formed", () => {
  expect(agentColor("sam")).toMatch(/^#[0-9a-f]{6}$/);
  expect(agentColor("sam")).toBe(agentColor("sam"));
});

// A Map (not an object literal) backs the known palette, so a seat named after an
// Object.prototype member is an ordinary miss rather than an inherited hit.
test("agentColor: reserved-word seat ids don't collide with Object.prototype", () => {
  for (const id of ["constructor", "__proto__", "toString"]) expect(agentColor(id)).toMatch(/^#[0-9a-f]{6}$/);
});
