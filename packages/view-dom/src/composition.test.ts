import { test, expect } from "vitest";
import { createCompositionGate } from "./composition.js";

// A test-only Transaction stand-in: composition.ts should be doc-agnostic.
const fakeTxn = (tag: string) => ({ tag } as unknown as import("@zettel/model").Transaction);

test("start/end brackets a composing window", () => {
  const applied: unknown[][] = [];
  const gate = createCompositionGate((ts) => applied.push([...ts]));
  expect(gate.composing()).toBe(false);
  gate.start();
  expect(gate.composing()).toBe(true);
  gate.end();
  expect(gate.composing()).toBe(false);
  expect(applied).toEqual([]);
});

test("enqueue outside a window applies immediately", () => {
  const applied: unknown[][] = [];
  const gate = createCompositionGate((ts) => applied.push([...ts]));
  gate.enqueue(fakeTxn("a"));
  gate.enqueue(fakeTxn("b"));
  expect(applied).toEqual([[fakeTxn("a")], [fakeTxn("b")]]);
});

test("enqueue inside a window buffers and drains at end() in FIFO order", () => {
  const applied: unknown[][] = [];
  const gate = createCompositionGate((ts) => applied.push([...ts]));
  gate.start();
  gate.enqueue(fakeTxn("a"));
  gate.enqueue(fakeTxn("b"));
  expect(applied).toEqual([]);
  expect(gate.drainedCount()).toBe(0);
  gate.end();
  expect(applied).toEqual([[fakeTxn("a"), fakeTxn("b")]]);
  expect(gate.drainedCount()).toBe(2);
});

test("nested start() is idempotent (a browser can fire compositionstart twice in some IMEs)", () => {
  const applied: unknown[][] = [];
  const gate = createCompositionGate((ts) => applied.push([...ts]));
  gate.start();
  gate.start();
  gate.enqueue(fakeTxn("a"));
  gate.end();
  expect(applied).toEqual([[fakeTxn("a")]]);
});

test("end() outside a window is a no-op (never throws, never drains)", () => {
  const applied: unknown[][] = [];
  const gate = createCompositionGate((ts) => applied.push([...ts]));
  gate.end();
  expect(applied).toEqual([]);
  expect(gate.composing()).toBe(false);
});
