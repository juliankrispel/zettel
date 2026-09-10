// @vitest-environment jsdom
import { test, expect } from "vitest";
import { paintSealedAbsences } from "./sealed-reading.ts";
import { Client } from "@zettel/collaboration";
import { doc, serialize } from "@zettel/model";

test("an absent file is named without invented content and disappears when its key arrives", () => {
  document.body.innerHTML = '<main><div id="editor"></div></main>';
  const editor = document.getElementById("editor")!;
  const file = new Client("alice", serialize(doc())).append("hidden history", "append");
  const env = JSON.parse(file.json);
  const absent = { ...file, json: JSON.stringify({ ...env, ops: [], meta: { agent: "alice", origin: "sealed", message: "alice.0.json" } }) };
  paintSealedAbsences(editor, [absent]);
  const notice = document.querySelector<HTMLElement>(".sealed-absences")!;
  expect(notice.textContent).toContain(`${file.name}: sealed to others`);
  expect(notice.textContent).not.toContain("hidden history");
  expect(notice.querySelector("p")?.title).toBe("Epoch: alice.0.json");
  paintSealedAbsences(editor, [file]);
  expect(notice.hidden).toBe(true);
});
