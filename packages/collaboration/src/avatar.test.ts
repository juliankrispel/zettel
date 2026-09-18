import { test, expect } from "vitest";
import { serialize, doc } from "@zettel/model";
import { Client } from "./client-core.ts";
import { txnFromJson, txnToJson } from "./txn-io.ts";
import type { TxnFile } from "./doc-dir.ts";
import { AVATAR_MAX_BYTES, normalizeAvatar, readAvatar, seatAvatarsOf } from "./avatar.ts";

const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 8 8"><rect width="8" height="8" fill="teal"/></svg>`;
const svgUri = (svg: string): string => `data:image/svg+xml;base64,${btoa(svg)}`;
const PNG_BYTES = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
const pngUri = (bytes: readonly number[] = PNG_BYTES): string =>
  `data:image/png;base64,${btoa(String.fromCharCode(...bytes))}`;

test("raw svg markup is encoded to a data uri; a data uri passes through", () => {
  expect(normalizeAvatar(SVG)).toBe(svgUri(SVG));
  expect(normalizeAvatar(`  ${SVG}\n`)).toBe(svgUri(SVG));
  expect(normalizeAvatar(svgUri(SVG))).toBe(svgUri(SVG));
  expect(normalizeAvatar(pngUri())).toBe(pngUri());
});

test("the empty string is a claim of no picture, and normalizes to itself", () => {
  expect(normalizeAvatar("")).toBe("");
});

test("anything that is not a capped png or svg is refused by name", () => {
  expect(() => normalizeAvatar("https://example.com/me.png")).toThrow(/png or svg/);
  expect(() => normalizeAvatar("data:image/jpeg;base64,AAAA")).toThrow(/png or svg/);
  expect(() => normalizeAvatar(pngUri([1, 2, 3, 4, 5, 6, 7, 8]))).toThrow(/not a png/);
  expect(() => normalizeAvatar(svgUri("<html>hi</html>"))).toThrow(/no <svg/);
  expect(() => normalizeAvatar("data:image/png;base64,***")).toThrow(/base64/);
  const big = `<svg xmlns="http://www.w3.org/2000/svg">${"x".repeat(AVATAR_MAX_BYTES)}</svg>`;
  expect(() => normalizeAvatar(big)).toThrow(/8192/);
});

test("readAvatar answers null for anything a renderer must not draw", () => {
  expect(readAvatar(svgUri(SVG))).toBe(svgUri(SVG));
  expect(readAvatar("")).toBeNull();
  expect(readAvatar(42)).toBeNull();
  expect(readAvatar("javascript:alert(1)")).toBeNull();
  expect(readAvatar(pngUri([1, 2, 3]))).toBeNull();
});

const base = serialize(doc());
const stamped = (file: TxnFile, avatar: unknown): TxnFile => {
  const env = txnFromJson(file.json);
  return { name: file.name, json: txnToJson({ ...env, meta: { ...env.meta, avatar } as typeof env.meta }) };
};

test("a seat's picture is the value on its latest transaction carrying one; '' clears it", () => {
  const c = new Client("cc/owl", base);
  const first = stamped(c.append("one", "append"), svgUri(SVG));
  const plain = c.append("two", "append");
  expect(seatAvatarsOf([first, plain]).get("cc/owl")).toBe(svgUri(SVG));
  const changed = stamped(c.append("three", "append"), pngUri());
  expect(seatAvatarsOf([changed, first, plain]).get("cc/owl")).toBe(pngUri());
  const cleared = stamped(c.append("four", "append"), "");
  expect(seatAvatarsOf([first, changed, cleared]).get("cc/owl")).toBe("");
});

test("human seats, invalid values and sealed placeholders read as absent", () => {
  const human = new Client("julian", base);
  const agent = new Client("cc/bad", base);
  const sealedLike = new Client("cc/sealed", base).append("x", "append");
  const env = JSON.parse(sealedLike.json);
  const placeholder = { name: sealedLike.name, json: JSON.stringify({ ...env, ops: [], meta: { agent: "cc/sealed", origin: "sealed", message: "e" } }) };
  const map = seatAvatarsOf([
    stamped(human.append("h", "append"), svgUri(SVG)),
    stamped(agent.append("b", "append"), "javascript:alert(1)"),
    placeholder,
  ]);
  expect(map.has("julian")).toBe(false);
  expect(map.get("cc/bad")).toBeUndefined();
  expect(map.has("cc/sealed")).toBe(false);
});
