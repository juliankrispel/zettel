// @vitest-environment jsdom
// tools/newsprint/web/record-links-adapter.test.ts
import { expect, test, vi } from "vitest";
import { shelve } from "../../zettel-cli/src/shelf-names.ts";
import { installRecordLinks } from "./record-links-adapter.ts";

const shelf = shelve(["/r/margin.zettel", "/r/left/dup.zettel", "/r/right/dup.zettel"]);
const hostWith = (html: string) => {
  const host = document.createElement("div");
  host.innerHTML = html;
  document.body.append(host);
  return host;
};

test("hovering a resolved link titles it with the record it names", () => {
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toContain("margin");
});

test("hovering a dangling link says no record answers to the name — not a 404", () => {
  const host = hostWith('<span class="record-link-dangling">[[nowhere]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link-dangling") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toMatch(/no record by this name/i);
  expect(span.title).not.toMatch(/404/);
});

test("hovering an ambiguous link names the candidates", () => {
  const host = hostWith('<span class="record-link-ambiguous">[[dup]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  const span = host.querySelector(".record-link-ambiguous") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toContain("left/dup");
  expect(span.title).toContain("right/dup");
});

test("GATE 2 negative arm: clicking a dangling link OFFERS, and creates nothing on its own", () => {
  const offerCreate = vi.fn();
  const host = hostWith('<span class="record-link-dangling">[[nowhere]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate });
  (host.querySelector(".record-link-dangling") as HTMLElement).click();

  expect(offerCreate).toHaveBeenCalledTimes(1);
  expect(offerCreate.mock.calls[0]![0]).toMatchObject({ name: "nowhere" });
  // Birth is a deliberate act: the adapter's job ends at the offer.
});

test("clicking an ambiguous link does nothing — the hover is the answer", () => {
  const navigate = vi.fn(); const offerCreate = vi.fn();
  const host = hostWith('<span class="record-link-ambiguous">[[dup]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate, offerCreate });
  (host.querySelector(".record-link-ambiguous") as HTMLElement).click();
  expect(navigate).not.toHaveBeenCalled();
  expect(offerCreate).not.toHaveBeenCalled();
});

test("clicking a resolved link navigates to the record it names, and prevents the default", () => {
  const navigate = vi.fn();
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate, offerCreate: () => {} });
  const span = host.querySelector(".record-link") as HTMLElement;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  span.dispatchEvent(event);
  expect(navigate).toHaveBeenCalledTimes(1);
  expect(navigate).toHaveBeenCalledWith("margin");
  expect(event.defaultPrevented).toBe(true);
});

test("teardown removes both listeners — a repaint that outlives the mount leaks nothing", () => {
  const navigate = vi.fn();
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  const teardown = installRecordLinks(host, { shelf: () => shelf, navigate, offerCreate: () => {} });
  teardown();
  (host.querySelector(".record-link") as HTMLElement).click();
  expect(navigate).not.toHaveBeenCalled();
});

test("a span replaced by a re-render still resolves — the listener is delegated on the host", () => {
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  installRecordLinks(host, { shelf: () => shelf, navigate: () => {}, offerCreate: () => {} });
  // Simulate a repaint swapping the span for a fresh node with no listener of its own.
  host.innerHTML = '<span class="record-link">[[margin]]</span>';
  const span = host.querySelector(".record-link") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toContain("margin");
});

test("a null shelf leaves hover and click inert — never a guess", () => {
  const navigate = vi.fn(); const offerCreate = vi.fn();
  const host = hostWith('<span class="record-link">[[margin]]</span>');
  installRecordLinks(host, { shelf: () => null, navigate, offerCreate });
  const span = host.querySelector(".record-link") as HTMLElement;
  span.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
  expect(span.title).toBe("");
  span.click();
  expect(navigate).not.toHaveBeenCalled();
  expect(offerCreate).not.toHaveBeenCalled();
});
