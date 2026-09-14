// @vitest-environment jsdom
import { expect, test } from "vitest";
import { doc, marker, inlineObject, pid } from "@zettel/model";
import { project } from "@zettel/projection";
import { render } from "./render.js";

// A MENTION CHIP PRINTS THE WHOLE SEAT. It used to print the first segment only, so `cc/perf`
// painted as `@cc` -- which read as the seat being stripped ("the /perf seems to get stripped",
// 2026-09-14) although the object held the full seat all along. The title and data-seat stay.
test("a mention chip paints the full seat, with the seat in title and data-seat", () => {
  const d = doc(marker(pid("m", 0), "paragraph"), inlineObject(pid("m", 1), "mention", { seat: "cc/perf" }));
  const { root } = render(d, project(d));
  const chip = root.querySelector<HTMLElement>(".mention")!;
  expect(chip.textContent).toBe("@cc/perf");
  expect(chip.title).toBe("cc/perf");
  expect(chip.dataset["seat"]).toBe("cc/perf");
});
