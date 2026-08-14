// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { presenceWithWorking, recordDisplayName, renderRecordPresence, renderRecordTools, shellQuote } from "./record-tools.tsx";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
  });

  test("recordDisplayName shows only the filename", () => {
    expect(recordDisplayName("/tmp/my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName("C:\\tmp\\my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName(null)).toBe("record path unavailable");
  });

  // THE MASTHEAD CARRIES WHAT HAS AN ADDRESSEE, and nothing else.
  //
  // Four tests stood here: the INVITE AGENT brief, its rendered button, its disabled form when
  // the record path is unavailable, and the keyboard-help popover. None of them lapsed. The
  // brief moved WITH ITS ASSERTIONS to `mention-brief.test.ts`, where it is generated per record
  // AND per seat -- the placeholder `AGENT-SEAT` those tests checked for was the whole problem,
  // because chrome has no addressee and a mention does. The keyboard list moved to
  // `shortcuts.test.ts`, where GATE 8 checks something stronger than that a popover contains the
  // strings: that each key is named by the control that performs its action.
  //
  // What is left here is the assertion those four cannot make once they have moved -- that the
  // controls are actually GONE, rather than merely untested.
  test("the record toolbar holds the record's name and its seats, and offers no commands", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });

    expect(host.textContent).toContain("r.zettel");
    expect(host.querySelector("[aria-label='Invite agent']")).toBeNull();
    expect(host.querySelector("[aria-label='Keyboard shortcuts']")).toBeNull();
    expect(host.querySelector(".record-commands")).toBeNull();
    expect(host.querySelector(".keyboard-help")).toBeNull();
    expect(host.querySelector("[role=dialog]")).toBeNull();
    // Cardinality, not absence-by-selector: a button that survived under a new name would slip
    // past every `toBeNull` above.
    expect(host.querySelectorAll("button")).toHaveLength(0);
  });

  test("presence renders active seats as avatars", () => {
    const host = document.createElement("div");
    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });

    renderRecordPresence(host, [
      { agent: "julian-krispel", since: 1_785_000_000_000 },
      { agent: "advisor/claude", since: 1_785_000_060_000 },
    ], 1_785_000_120_000);

    expect(host.querySelector(".record-presence")?.getAttribute("aria-label")).toBe("active seats: julian-krispel, advisor/claude");
    expect([...host.querySelectorAll(".record-seat-avatar")].map((el) => el.textContent)).toEqual(["J", "C"]);
    const firstSeat = host.querySelector<HTMLElement>(".record-seat-avatar [aria-describedby]");
    expect(host.querySelector(`#${firstSeat?.getAttribute("aria-describedby")}`)?.getAttribute("role")).toBe("tooltip");
    expect(host.querySelector(`#${firstSeat?.getAttribute("aria-describedby")}`)?.getAttribute("data-label")).toContain("julian-krispel");
    expect(host.querySelectorAll(".record-presence [title]")).toHaveLength(0);
    expect(host.querySelector(".record-presence-empty")).toBeNull();
  });

  test("a working seat remains in the masthead and opens the thread where it is working", () => {
    const host = document.createElement("div");
    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });
    const selected: string[] = [];
    const seats = presenceWithWorking(
      [{ agent: "connected/peer", since: 1_785_000_000_000 }],
      [
        { seat: "connected/peer", thread: "12.cGVlcg", since: 1_785_000_010_000 },
        { seat: "agent/doing-work", thread: "34.d29yaw", since: 1_785_000_020_000 },
      ],
    );

    expect(seats).toEqual([
      { agent: "connected/peer", since: 1_785_000_000_000, connected: true, workingThread: "12.cGVlcg" },
      { agent: "agent/doing-work", since: 1_785_000_020_000, connected: false, workingThread: "34.d29yaw" },
    ]);
    renderRecordPresence(host, seats, 1_785_000_030_000, (thread) => selected.push(thread));

    const controls = [...host.querySelectorAll<HTMLButtonElement>(".record-seat-presence-action")];
    expect(controls).toHaveLength(2);
    expect(host.querySelectorAll(".record-seat-working-marker")).toHaveLength(2);
    expect(controls[1]?.getAttribute("aria-label")).toContain("agent/doing-work");
    controls[1]?.click();
    expect(selected).toEqual(["34.d29yaw"]);
    const tooltip = host.querySelector(`[id='${controls[1]?.getAttribute("aria-describedby")}']`);
    expect(tooltip?.getAttribute("data-label")).toContain("watcher not connected");
  });
});
