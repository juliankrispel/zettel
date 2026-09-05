// @vitest-environment jsdom
// tools/newsprint/web/record-links-offer.test.ts
import { expect, test, vi } from "vitest";
import { createRecordLinkOfferPresenter, initCommandFor } from "./record-links-offer.tsx";

const hostWith = (): HTMLElement => {
  const host = document.createElement("div");
  host.hidden = true;
  document.body.append(host);
  return host;
};

test("showing an offer names the record and unhides the host", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  expect(host.hidden).toBe(false);
  expect(host.textContent).toContain("margin");
  expect(host.textContent).toContain("No record named");
});

test("with no sameNamedFile, no import sentence is rendered — a wrong sentence is worse than none", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  expect(host.textContent).not.toContain("is a new record, not an import");
});

test("with a sameNamedFile, the spec's exact correction appears", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: "margin.md" });
  expect(host.textContent).toContain("margin.md");
  expect(host.textContent).toContain("exists here");
  expect(host.textContent).toContain("is a new record, not an import");
});

test("GATE: revealing the command never creates a record — it only names the CLI invocation", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  const button = [...host.querySelectorAll("button")].find((b) => /show the command/i.test(b.textContent ?? ""));
  expect(button).toBeDefined();
  button!.click();
  expect(host.textContent).toContain(initCommandFor("margin"));
  expect(host.textContent).toContain("zettel init margin.zettel");
});

test("dismissing leaves nothing behind, before the command is ever revealed", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  presenter.dismiss();
  expect(host.hidden).toBe(true);
  expect(host.textContent).toBe("");
  expect(host.children.length).toBe(0);
});

test("dismissing after the command is revealed still leaves nothing behind", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  const button = [...host.querySelectorAll("button")].find((b) => /show the command/i.test(b.textContent ?? ""));
  button!.click();
  presenter.dismiss();
  expect(host.textContent).toBe("");
  expect(host.children.length).toBe(0);
});

test("a fresh offer retargets the one surface rather than stacking a second banner", () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host);
  presenter.show({ name: "margin", sameNamedFile: null });
  presenter.show({ name: "elsewhere", sameNamedFile: null });
  expect(host.textContent).toContain("elsewhere");
  expect(host.textContent).not.toContain("margin");
  expect(host.querySelectorAll(".record-link-offer").length).toBe(1);
});

test("the shell callback runs only from the explicit Create record act", async () => {
  const host = hostWith();
  const create = vi.fn(async () => {});
  const presenter = createRecordLinkOfferPresenter(host, { create });
  presenter.show({ name: "margin", sameNamedFile: null });
  expect(create).not.toHaveBeenCalled();
  expect(host.textContent).toContain("Nothing is created until you choose Create record");

  const button = [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === "Create record")!;
  button.click();
  expect(create).toHaveBeenCalledOnce();
  expect(button.disabled).toBe(true);
  await vi.waitFor(() => expect(host.hidden).toBe(true));
});

test("a refused shell birth stays open and says why", async () => {
  const host = hostWith();
  const presenter = createRecordLinkOfferPresenter(host, {
    create: async () => { throw new Error("that name is unavailable"); },
  });
  presenter.show({ name: "margin", sameNamedFile: null });
  [...host.querySelectorAll("button")].find((candidate) => candidate.textContent === "Create record")!.click();

  await vi.waitFor(() => expect(host.textContent).toContain("that name is unavailable"));
  expect(host.hidden).toBe(false);
  expect(host.querySelector('[role="alert"]')).not.toBeNull();
  expect((host.querySelector("button") as HTMLButtonElement).disabled).toBe(false);
});
