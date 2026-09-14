// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { agentBrief, PLACEHOLDER_SEAT, presenceWithWorking, recordDisplayName, renderRecordPresence, renderRecordTools, shellQuote } from "./record-tools.tsx";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
  });

  test("recordDisplayName shows only the filename", () => {
    expect(recordDisplayName("/tmp/my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName("C:\\tmp\\my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName(null)).toBe("record path unavailable");
  });

  // TWO DOORS, AND THEY ARE NOT THE SAME DOOR. The mention path carries a brief for a seat you
  // have already named; this one is the cold-guest case, where you want an agent here and have
  // not decided which. Chrome has no addressee, so its brief keeps `PLACEHOLDER_SEAT` -- which is
  // the honest difference between the two, not a defect in this one.
  //
  // The keyboard-help popover, by contrast, did NOT come back: its replacement is the rule that
  // every shortcut is named by the control that performs its action, and `shortcuts.test.ts`
  // checks something stronger than that a popover contains the strings.
  test("the invite brief keeps the placeholder seat, because chrome has no addressee", () => {
    const brief = agentBrief({
      docDir: "/tmp/my rec.zettel",
      butler: "http://127.0.0.1:4321/my-rec",
      seat: PLACEHOLDER_SEAT,
    });

    expect(brief).toContain("zettel --agent AGENT-SEAT watch '/tmp/my rec.zettel' --server 'http://127.0.0.1:4321' --next --json");
    expect(brief).toContain("Choose the assigned seat for this exact session");
    expect(brief).toContain("cc/release-notes");
    expect(brief).toContain("confirm it with them before your first write");
    expect(brief).toContain("Reuse the same seat in later sessions for the same purpose");
    expect(brief).toContain("Use the zettel CLI only");
    expect(brief).toContain("answer --server 'http://127.0.0.1:4321' '/tmp/my rec.zettel' WAKE-FILE");
    expect(brief).toContain("Use the file field from the wake JSON as WAKE-FILE");
    expect(brief).toContain("A wake is the start of a turn");
    expect(brief).toContain("report progress and completion back on the same thread");
    expect(brief).toContain("settle --server 'http://127.0.0.1:4321' '/tmp/my rec.zettel'");
    expect(brief).toContain("Only stop after");
    expect(brief).not.toContain("--butler");
    expect(brief).not.toMatch(/cc\/codex|advisor\/claude|claude/i);
  });

  test("the invite control is an icon beside the record's own name", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });

    const summary = host.querySelector(".record-summary")!;
    // BESIDE THE NAME, asserted structurally rather than by eye: the control acts on this record,
    // so it sits with the thing it acts on rather than in a command strip of its own.
    const invite = summary.querySelector<HTMLButtonElement>("[aria-label='Invite agent']");
    expect(invite, "the invite control is not inside .record-summary").not.toBeNull();
    expect(invite!.querySelector("svg"), "the invite control has no icon").not.toBeNull();
    expect(invite!.textContent).toBe("");   // an icon, not a word
    expect(host.querySelectorAll("[aria-label='Invite agent']")).toHaveLength(1);

    // ...and the strip it used to live in, and the popover beside it, are still gone.
    expect(host.querySelector(".record-commands")).toBeNull();
    expect(host.querySelector("[aria-label='Keyboard shortcuts']")).toBeNull();
    expect(host.querySelector(".keyboard-help")).toBeNull();
    expect(host.querySelector("[role=dialog]")).toBeNull();
  });

  test("the copy receipt appears, and then stops being news", async () => {
    vi.useFakeTimers();
    try {
      const host = document.createElement("div");
      document.body.append(host);
      const writeText = vi.fn(async (_text: string) => {});
      Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
      renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });

      // An empty live region is not rendered at all: an always-present one announces nothing,
      // and a never-cleared one announces something that stopped being true.
      expect(host.querySelector("[role=status]")).toBeNull();

      host.querySelector<HTMLButtonElement>("[aria-label='Invite agent']")!.click();
      await vi.waitFor(() => expect(writeText)
        .toHaveBeenCalledWith(expect.stringContaining("--agent AGENT-SEAT watch '/tmp/r.zettel'")));
      await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent)
        .toBe("copied invite agent"));

      await vi.advanceTimersByTimeAsync(3000);
      expect(host.querySelector("[role=status]")).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  test("an unavailable record path disables the control rather than copying a hole", () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderRecordTools(host, { docDir: null, butler: "http://127.0.0.1:4321" });

    const invite = host.querySelector<HTMLButtonElement>("[aria-label='Invite agent']")!;
    expect(invite.disabled).toBe(true);
    expect(agentBrief({ docDir: null, butler: "http://127.0.0.1:4321", seat: PLACEHOLDER_SEAT })).toBe("");
    expect(host.textContent).not.toContain("RECORD-DIR");
    expect(host.querySelector(`[id='${invite.getAttribute("aria-describedby")}']`)?.getAttribute("data-label"))
      .toContain("reopen with zettel edit");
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
