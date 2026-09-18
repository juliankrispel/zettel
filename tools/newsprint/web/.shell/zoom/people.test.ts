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

test("People grants an introduced agent through the record door", async () => {
  const trigger = document.createElement("button"); document.body.append(trigger);
  let granted = false;
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    if (url.endsWith("/staff")) return { ok: true, json: async () => ({ runners: [], running: [], runs: [], records: [], introduced: [{ seat: "cc/door-silences", purpose: "door silences" }] }) };
    if (url.endsWith("/records/grant")) { granted = true; return { ok: true }; }
    return { ok: true, json: async () => ({ regime: "sealed", canInvite: true, people: [
      { seat: "julian", state: "joined" }, ...(granted ? [{ seat: "cc/door-silences", state: "joined" }] : []),
    ] }) };
  });
  vi.stubGlobal("fetch", fetcher);
  people = mountPeople({ trigger, record: "working-here", seat: "julian", evidence: () => ({ present: [], working: [], availability: null, answers: new Map() }) });
  people.show();
  const select = await vi.waitFor(() => {
    const el = document.querySelector<HTMLSelectElement>('select[aria-label="Choose an agent"]')!;
    expect(el.options).toHaveLength(2); return el;
  });
  select.value = "cc/door-silences";
  document.querySelectorAll<HTMLFormElement>(".zoom-people form")[1]!.requestSubmit();
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/records/grant"))).toBe(false);
  expect(document.querySelector(".zoom-people-confirm p")?.textContent).toBe(
    "Grant cc/door-silences access to working-here? Agent says: door silences. Colophon has not verified its organization or working folder. They can read this record's existing history and future changes, and write here. Revoking later cannot erase what they already read.",
  );
  [...document.querySelectorAll<HTMLButtonElement>(".zoom-people-confirm button")].find(button => button.textContent === "Grant access")!.click();
  await vi.waitFor(() => expect(document.querySelector('[data-seat="cc/door-silences"]')?.textContent).toContain("cc/door-silences"));
  expect(fetcher.mock.calls.find(([url]) => url.endsWith("/records/grant"))?.[1]?.body).toBe(JSON.stringify({ record: "working-here", seat: "julian", grantee: "cc/door-silences" }));
  expect(document.querySelector(".zoom-people-status")?.textContent).toBe("cc/door-silences can now write here.");
  expect(document.querySelector<HTMLFormElement>(".zoom-people form:last-of-type")!.hidden).toBe(true);
});

test("clear-record grant review names write permission without implying private history", async () => {
  const trigger = document.createElement("button"); document.body.append(trigger);
  const fetcher = vi.fn(async (url: string) => url.endsWith("/staff")
    ? { ok: true, json: async () => ({ runners: [], running: [], runs: [], records: [], introduced: [
      { seat: "cc/helper", purpose: "helps with notes" }, { seat: "zz/higher", purpose: "cannot be granted by julian" },
    ] }) }
    : { ok: true, json: async () => ({ regime: "clear", founder: "nik", canInvite: false, canGrant: true, people: [{ seat: "julian", state: "joined" }] }) });
  vi.stubGlobal("fetch", fetcher);
  people = mountPeople({ trigger, record: "notes", seat: "julian", evidence: () => ({ present: [], working: [], availability: null, answers: new Map() }) });
  people.show();
  const select = await vi.waitFor(() => {
    const el = document.querySelector<HTMLSelectElement>('select[aria-label="Choose an agent"]')!;
    expect(el.options).toHaveLength(2); return el;
  });
  select.value = "cc/helper";
  expect(document.querySelector<HTMLFormElement>(".zoom-people form")!.hidden).toBe(true);
  document.querySelectorAll<HTMLFormElement>(".zoom-people form")[1]!.requestSubmit();
  expect(document.querySelector(".zoom-people-confirm")?.textContent).toContain("already readable in clear text; granting lets them write here");
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/records/grant"))).toBe(false);
  [...document.querySelectorAll<HTMLButtonElement>(".zoom-people-confirm button")].find(button => button.textContent === "Cancel")!.click();
  expect(document.querySelector<HTMLElement>(".zoom-people-confirm")!.hidden).toBe(true);
  expect(fetcher.mock.calls.some(([url]) => url.endsWith("/records/grant"))).toBe(false);
});
