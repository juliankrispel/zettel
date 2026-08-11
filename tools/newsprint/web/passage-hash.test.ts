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

test("history restoration navigates without replay and suppresses its following hashchange", () => {
  const arrivals: string[] = [];
  const restorations: string[] = [];
  const coordinator = createPassageHashCoordinator({
    browser: window,
    arrive: (handle, source) => arrivals.push(`${source}:${handle}`),
    restore: (handle) => restorations.push(handle),
  });
  coordinator.start();

  history.replaceState(null, "", "/#31.aGlzdG9yeQ");
  window.dispatchEvent(new PopStateEvent("popstate"));
  window.dispatchEvent(new HashChangeEvent("hashchange"));

  expect(restorations).toEqual(["31.aGlzdG9yeQ"]);
  expect(arrivals).toEqual([]);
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
