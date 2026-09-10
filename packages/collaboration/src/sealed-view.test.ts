import { test, expect } from "vitest";
import { Client } from "./client-core.ts";
import { serialize, doc } from "@zettel/model";

test("a newly granted epoch reveals an existing empty view exactly once, retaining local edits", () => {
  const base = serialize(doc());
  const author = new Client("alice", base);
  const revealed = author.append("history", "append");
  const env = JSON.parse(revealed.json);
  const absent = { name: revealed.name, json: JSON.stringify({ ...env, ops: [], meta: { agent: "alice", origin: "sealed", message: "epoch" } }) };
  const reader = new Client("bob", base, [absent]);
  const local = reader.append("my local edit", "append");
  reader.integrate([revealed]);
  const expected = new Client("bob", base, [revealed, local]);
  expect(reader.digest()).toBe(expected.digest());
  expect(reader.files()).toHaveLength(2);
  expect(reader.logKeys()).toHaveLength(2);
  expect(reader.integrate([revealed])).toBe(false);
  expect(reader.integrate([absent])).toBe(false);
  expect(reader.digest()).toBe(expected.digest());
});
