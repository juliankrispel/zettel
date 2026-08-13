// @vitest-environment jsdom
// tools/newsprint/web/reactions.test.ts
import { expect, test, vi } from "vitest";
import { PICKER, reactionRow } from "./reactions.ts";

const summaries = [{ emoji: "👍", count: 2, agents: ["julian", "cc/a"] }];

test("an existing reaction renders as a chip with its count", () => {
  const row = reactionRow("julian", "t1", summaries, () => {});
  const chip = row.querySelector(".chip")!;
  expect(chip.textContent).toBe("👍 2");
});

// "mine" is the difference between "two people reacted" and "two people including me"
// reacted. Styling is the only thing carrying it, so it had better be there.
test("a reaction I gave is marked mine; one I did not is not", () => {
  expect(reactionRow("julian", "t1", summaries, () => {}).querySelector(".chip")!.className)
    .toContain("mine");
  expect(reactionRow("stranger", "t1", summaries, () => {}).querySelector(".chip")!.className)
    .not.toContain("mine");
});

// The chip is a TOGGLE, and which way it toggles depends on who is asking -- clicking my own
// reaction retracts it, clicking someone else's adds mine.
test("clicking my own reaction retracts it", () => {
  const onReact = vi.fn();
  reactionRow("julian", "t1", summaries, onReact).querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onReact).toHaveBeenCalledWith("t1", "👍", false);
});

test("clicking a reaction I have not given adds it", () => {
  const onReact = vi.fn();
  reactionRow("stranger", "t1", summaries, onReact).querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onReact).toHaveBeenCalledWith("t1", "👍", true);
});

test("the tray is hidden until the plus is pressed", async () => {
  const row = reactionRow("julian", "t1", [], () => {});
  const tray = row.querySelector<HTMLElement>(".rx-tray")!;
  expect(tray.hidden).toBe(true);
  row.querySelector<HTMLButtonElement>(".rx-add .chip.ghost")!.click();
  await vi.waitFor(() => expect(tray.hidden).toBe(false));
});

test("the tray offers the whole picker, and picking one adds that reaction", () => {
  const onReact = vi.fn();
  const row = reactionRow("julian", "t1", [], onReact);
  const trayChips = [...row.querySelectorAll<HTMLButtonElement>(".rx-tray .chip")];
  expect(trayChips.map((b) => b.textContent)).toEqual([...PICKER]);
  trayChips[1]!.click();
  expect(onReact).toHaveBeenCalledWith("t1", PICKER[1], true);
});

// Picking from the tray an emoji I ALREADY gave must retract it, not add a second -- the tray
// and the chips are two doors onto one toggle.
test("picking a tray emoji I already gave retracts it", () => {
  const onReact = vi.fn();
  const row = reactionRow("julian", "t1", summaries, onReact);
  const thumb = [...row.querySelectorAll<HTMLButtonElement>(".rx-tray .chip")]
    .find((b) => b.textContent === "👍")!;
  thumb.click();
  expect(onReact).toHaveBeenCalledWith("t1", "👍", false);
});

// The row lives inside a clickable turn; a reaction must not also open/close the thread.
test("a chip click does not bubble out to the turn around it", () => {
  const onTurnClick = vi.fn();
  const turn = document.createElement("div");
  turn.addEventListener("click", onTurnClick);
  turn.append(reactionRow("julian", "t1", summaries, () => {}));
  turn.querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onTurnClick).not.toHaveBeenCalled();
});

test("the target is carried through untouched, whatever it is", () => {
  const onReact = vi.fn();
  const replyHandle = "412.anVsaWFuLWtyaXNwZWw";
  reactionRow("julian", replyHandle, summaries, onReact)
    .querySelector<HTMLButtonElement>(".chip")!.click();
  expect(onReact).toHaveBeenCalledWith(replyHandle, "👍", false);
});
