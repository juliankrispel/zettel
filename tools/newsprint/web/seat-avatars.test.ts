// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { h, render } from "preact";
import { doc, serialize } from "@zettel/model";
import { Client, txnFromJson, txnToJson, type TxnFile } from "@zettel/collaboration";
import { avatarOf, bindSeatAvatars, paintSeatInitial } from "./seat-avatars.ts";
import { SeatInitial } from "./seat-initial.tsx";

const SVG_URI = `data:image/svg+xml;base64,${btoa(`<svg xmlns="http://www.w3.org/2000/svg"><rect width="4" height="4"/></svg>`)}`;

const stamped = (file: TxnFile, avatar: string): TxnFile => {
  const env = txnFromJson(file.json);
  return { name: file.name, json: txnToJson({ ...env, meta: { ...env.meta, avatar } }) };
};

afterEach(() => bindSeatAvatars(() => []));

test("a seat's picture is read from the bound record's files, and follows new files", () => {
  const owl = new Client("cc/owl", serialize(doc()));
  const files: TxnFile[] = [owl.append("hi", "append")];
  bindSeatAvatars(() => files);
  expect(avatarOf("cc/owl")).toBeNull();
  files.push(stamped(owl.append("again", "append"), SVG_URI));
  expect(avatarOf("cc/owl")).toBe(SVG_URI);
  files.push(stamped(owl.append("cleared", "append"), ""));
  expect(avatarOf("cc/owl")).toBeNull();
});

test("paintSeatInitial draws the picture when one reads, the initial otherwise, and falls back on a decode error", () => {
  const el = document.createElement("span");
  paintSeatInitial(el, "cc/owl", null);
  expect(el.textContent).toBe("O");
  expect(el.querySelector("img")).toBeNull();

  paintSeatInitial(el, "cc/owl", SVG_URI);
  const img = el.querySelector("img")!;
  expect(img.getAttribute("src")).toBe(SVG_URI);
  expect(img.alt).toBe("");
  expect(el.textContent).toBe("");
  expect(el.dataset["avatar"]).toBe("");

  img.dispatchEvent(new Event("error"));
  expect(el.querySelector("img")).toBeNull();
  expect(el.textContent).toBe("O");
  expect(el.dataset["avatar"]).toBeUndefined();
});

test("SeatInitial renders the same two forms, reading the bound record", () => {
  const owl = new Client("cc/owl", serialize(doc()));
  bindSeatAvatars(() => [stamped(owl.append("hi", "append"), SVG_URI)]);
  const host = document.createElement("div");
  render(h(SeatInitial, { seat: "cc/owl" }), host);
  expect(host.querySelector("img")?.getAttribute("src")).toBe(SVG_URI);
  render(h(SeatInitial, { seat: "cc/fox" }), host);
  expect(host.querySelector("img")).toBeNull();
  expect(host.textContent).toBe("F");
});
