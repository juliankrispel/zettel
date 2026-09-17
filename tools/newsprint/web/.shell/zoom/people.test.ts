// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { mountPeople, type PeopleEvidence } from "./people.ts";

let people: ReturnType<typeof mountPeople> | undefined;
afterEach(() => { people?.destroy(); people = undefined; vi.unstubAllGlobals(); document.body.replaceChildren(); });

test("People preserves the page, updates status without dropping focus, and confirms revocation", async () => {
  document.body.innerHTML = '<button id="opener">People</button><textarea>Unsent draft</textarea>';
  const trigger = document.querySelector<HTMLButtonElement>("#opener")!;
  let revoked = false;
  const requests: Record<string, unknown>[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    if (url.endsWith("/revoke")) { requests.push(JSON.parse(init.body as string)); revoked = true; return { ok: true }; }
    return { ok: true, json: async () => ({ regime: "sealed", canInvite: true, people: [
      { seat: "julian", state: "joined" }, { seat: "nik", state: revoked ? "revoked" : "joined" }, { seat: "cc/board", state: "joined" },
    ] }) };
  });
  vi.stubGlobal("fetch", fetcher);
  let evidence: PeopleEvidence = { present: [], working: [], availability: [], answers: new Map() };
  people = mountPeople({ trigger, record: "notes", seat: "julian", evidence: () => evidence });
  people.show();
  await vi.waitFor(() => expect(document.querySelectorAll(".zoom-person")).toHaveLength(3));
  const agent = document.querySelector<HTMLElement>('[data-seat="cc/board"]')!;
  const summary = agent.querySelector("summary")!; summary.focus();
  evidence = { ...evidence, present: [{ agent: "cc/board", since: 0 }] }; people.refresh();
  expect(agent.textContent).toContain("Here now"); expect(document.activeElement).toBe(summary);
  expect(document.querySelector("textarea")!.value).toBe("Unsent draft");
  const revoke = document.querySelector<HTMLButtonElement>('[data-revoke="nik"]')!; revoke.click();
  expect(requests).toEqual([]);
  expect(document.querySelector(".zoom-people-confirm")?.textContent).toContain("cannot be invited again");
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.querySelector<HTMLElement>(".zoom-people")!.hidden).toBe(false);
  expect(document.activeElement).toBe(revoke);
  revoke.click();
  const confirm = [...document.querySelectorAll<HTMLButtonElement>(".zoom-people-confirm button")].find(b => b.textContent === "Revoke access")!;
  confirm.click();
  await vi.waitFor(() => expect(document.querySelector('[data-seat="nik"]')?.textContent).toContain("Revoked"));
  expect(requests).toEqual([{ record: "notes", seat: "julian", target: "nik" }]);
  expect(document.querySelector('[data-revoke="julian"]')).toBeNull();
  expect(document.querySelector('[data-revoke="nik"]')).toBeNull();
  document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  expect(document.querySelector<HTMLElement>(".zoom-people")!.hidden).toBe(true); expect(document.activeElement).toBe(trigger);
  people.show("cc/board");
  expect(document.querySelector<HTMLDetailsElement>('[data-seat="cc/board"] details')!.open).toBe(true);
  document.querySelector("textarea")!.focus();
  expect(document.querySelector<HTMLElement>(".zoom-people")!.hidden).toBe(true);
});

test("failed membership reads preserve observed people and never offer unauthorized actions", async () => {
  const trigger = document.createElement("button"); document.body.append(trigger);
  vi.stubGlobal("fetch", vi.fn(async () => ({ ok: false, json: async () => ({ error: "Membership unavailable" }) })));
  people = mountPeople({ trigger, record: "notes", seat: "julian", evidence: () => ({ present: [{ agent: "cc/board", since: 0 }], working: [], availability: null, answers: new Map() }) });
  people.show();
  await vi.waitFor(() => expect(document.querySelector('[role="status"]')?.textContent).toBe("Membership unavailable"));
  expect(document.querySelector('[data-seat="cc/board"]')?.textContent).toContain("Here now");
  expect(document.querySelector<HTMLFormElement>(".zoom-people form")!.hidden).toBe(true);
  expect(document.querySelector("[data-revoke]")).toBeNull();
});
