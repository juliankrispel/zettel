import { test } from "node:test";
import assert from "node:assert/strict";
import { JSDOM } from "jsdom";
import { renderRoster } from "./presence.ts";
import { agentColor } from "./attribution.ts";

const host = (): HTMLElement => {
  const dom = new JSDOM(`<!doctype html><div id="seats"></div>`);
  return dom.window.document.getElementById("seats")!;
};

test("one square per seat, initial and colour from the agent", () => {
  const h = host();
  renderRoster(h, [{ agent: "julian", since: 1 }, { agent: "cc/confident-pasteur", since: 2 }], "julian");
  const seats = [...h.querySelectorAll(".seat")];
  assert.equal(seats.length, 2);
  assert.deepEqual(seats.map((e) => e.textContent), ["J", "C"]);
  assert.equal((seats[0] as HTMLElement).style.color, hexToRgb(agentColor("julian")));
});

test("self carries the mark and the pen answer; no peer does", () => {
  const h = host();
  renderRoster(h, [{ agent: "cc/other", since: 1 }, { agent: "julian", since: 2 }], "julian");
  const self = h.querySelector(".seat.self") as HTMLElement;
  const peers = [...h.querySelectorAll(".seat:not(.self)")];
  assert.ok(self, "self square is distinguishable without reading text");
  assert.equal(peers.length, 1, "exactly one square is self");
  assert.equal(self.title, "writing as JULIAN — you");
  assert.equal((peers[0] as HTMLElement).title, "cc/other");
});

test("self sorts first, peers by connection time", () => {
  const h = host();
  renderRoster(h, [
    { agent: "cc/b", since: 3 },
    { agent: "julian", since: 9 },
    { agent: "cc/a", since: 1 },
  ], "julian");
  assert.deepEqual([...h.querySelectorAll(".seat")].map((e) => (e as HTMLElement).title),
    ["writing as JULIAN — you", "cc/a", "cc/b"]);
});

test("a hostile agent id cannot escape the row", () => {
  const h = host();
  const hostile = `<img src=x onerror="alert(1)">`;
  renderRoster(h, [{ agent: hostile, since: 1 }], "julian");
  assert.equal(h.querySelectorAll("img").length, 0, "no element was injected");
  assert.equal((h.querySelector(".seat") as HTMLElement).title, hostile, "carried as text, not markup");
  assert.equal(h.innerHTML.includes("<img"), false);
});

test("re-rendering replaces rather than accumulates", () => {
  const h = host();
  renderRoster(h, [{ agent: "julian", since: 1 }], "julian");
  renderRoster(h, [{ agent: "julian", since: 1 }, { agent: "cc/x", since: 2 }], "julian");
  assert.equal(h.querySelectorAll(".seat").length, 2);
});

// jsdom reports style.color in rgb() form; agentColor returns hex.
const hexToRgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255}, ${(n >> 8) & 255}, ${n & 255})`;
};
