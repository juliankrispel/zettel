// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createPassageHashCoordinator } from "./passage-hash.ts";

afterEach(() => {
  history.replaceState(null, "", "/");
});

test("a direct hash is decoded and delivered as a deliberate arrival", () => {
  history.replaceState(null, "", "/#12%2EYWdlbnQ");
  const arrivals: Array<{ handle: string; source: string }> = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle, source) => arrivals.push({ handle, source }),
    restore: () => {},
  });

  coordinator.start();

  expect(arrivals).toEqual([{ handle: "12.YWdlbnQ", source: "hash" }]);
  coordinator.destroy();
});

test("a changed hash is a new deliberate arrival", () => {
  const arrivals: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle, source) => arrivals.push(`${source}:${handle}`),
    restore: () => {},
  });
  coordinator.start();

  history.replaceState(null, "", "/#19%2EcGVlcg");
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  expect(arrivals).toEqual(["hash:19.cGVlcg"]);
  coordinator.destroy();
});

test("an instrumented link owns history and arrival without a native hashchange", () => {
  const arrivals: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle, source) => arrivals.push(`${source}:${handle}`),
    restore: () => {},
  });
  coordinator.start();

  coordinator.followLink("23.bG9jYWw");
  expect(arrivals).toEqual(["in-page-link:23.bG9jYWw"]);
  expect(location.hash, "controlled links still create a native history entry").toBe("#23.bG9jYWw");

  history.replaceState(null, "", "/#29.cGVlcg");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(arrivals).toEqual(["in-page-link:23.bG9jYWw", "hash:29.cGVlcg"]);
  coordinator.destroy();
});

test("a malformed fragment is ignored without disabling later hash arrivals", () => {
  history.replaceState(null, "", "/#%E0%A4%A");
  const arrivals: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle) => arrivals.push(handle),
    restore: () => {},
  });

  expect(() => coordinator.start()).not.toThrow();
  expect(arrivals).toEqual([]);

  history.replaceState(null, "", "/#47.dmFsaWQ");
  window.dispatchEvent(new HashChangeEvent("hashchange"));
  expect(arrivals).toEqual(["47.dmFsaWQ"]);
  coordinator.destroy();
});

test("a popstate is not this coordinator's to answer: it cannot know which record is mounted", () => {
  const restored: string[] = [];
  const arrived: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle) => { arrived.push(handle); },
    restore: (handle) => { restored.push(handle); },
  });
  window.location.hash = "#12.anVsaWFu";
  coordinator.start();
  arrived.length = 0;

  window.dispatchEvent(new PopStateEvent("popstate"));

  // A HANDLE CAN BE LIVE IN TWO RECORDS. `offset.agent-b64` is not record-scoped, so restoring on
  // a bare popstate scrolls whatever is mounted to a block that resolves and is the wrong one.
  // The arbitration needs the mounted record's name, which this file has no way to learn.
  expect(restored, "popstate belongs to the navigator, which knows which record is mounted")
    .toEqual([]);
  expect(arrived, "arrive is also silent on a bare popstate").toEqual([]);
  coordinator.destroy();
});

test("the suppression protocol: the navigator arms it when it takes popstate, and hashchange respects it", () => {
  const arrivals: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle) => { arrivals.push(handle); },
    restore: () => {},
  });
  coordinator.start();

  // A history back fires popstate and then hashchange. The navigator sees popstate and armed the
  // suppression; this hashchange should not fire an arrival.
  history.replaceState(null, "", "/#31.aGlzdG9yeQ");
  coordinator.suppressNextHashChange("31.aGlzdG9yeQ");
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  expect(arrivals, "armed suppression swallows the hashchange").toEqual([]);

  // A later, unarmed hashchange still arrives.
  history.replaceState(null, "", "/#47.dmFsaWQ");
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  expect(arrivals, "unarmed hashchange arrives").toEqual(["47.dmFsaWQ"]);
  coordinator.destroy();
});
