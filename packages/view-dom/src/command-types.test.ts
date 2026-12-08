// A mark command is typed by the definition it is handed. These assertions are compile-time: the
// typechecker (`node scripts/typecheck-all.mjs`) is what fails them, each `@ts-expect-error` line
// included.
import { expectTypeOf, test } from "vitest";
import { marks as defaultMarks } from "@zettel/kit";
import { setMark, toggleMark, type Command } from "./commands.js";

test("toggleMark takes a mark that declares no value; setMark a value of the type its mark declares", () => {
  expectTypeOf(toggleMark(defaultMarks.bold)).toEqualTypeOf<Command>();
  expectTypeOf(setMark(defaultMarks.link, "https://x")).toEqualTypeOf<Command>();
  expectTypeOf(setMark(defaultMarks.link, null)).toEqualTypeOf<Command>();
  // @ts-expect-error a valued mark does not toggle
  toggleMark(defaultMarks.link);
  // @ts-expect-error a number for a mark whose value is a string
  setMark(defaultMarks.link, 5);
});
