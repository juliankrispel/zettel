// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { presenceWithWorking, recordCommands, recordDisplayName, renderRecordPresence, renderRecordTools, shellQuote } from "./record-tools.tsx";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
  });

  test("recordDisplayName shows only the filename", () => {
    expect(recordDisplayName("/tmp/my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName("C:\\tmp\\my rec.zettel")).toBe("my rec.zettel");
    expect(recordDisplayName(null)).toBe("record path unavailable");
  });

  test("the record tool copies an agent-neutral watch brief for the current record", () => {
    const commands = recordCommands({
      docDir: "/tmp/my rec.zettel",
      butler: "http://127.0.0.1:4321",
    });

    expect(commands.map((c) => c.label)).toEqual(["Invite agent"]);
    expect(commands[0]?.command)
      .toBe("zettel --agent AGENT-SEAT watch '/tmp/my rec.zettel' --butler 'http://127.0.0.1:4321' --next --json");
    expect(commands[0]?.tooltip).toContain("agent watcher");
    expect(commands[0]?.copyText).toContain("Choose the assigned seat for this exact session");
    expect(commands[0]?.copyText).toContain("agent/session-7f3a");
    expect(commands[0]?.copyText).toContain("Reuse an existing seat only when explicitly resuming that same session");
    expect(commands[0]?.copyText).toContain("Use the zettel CLI only");
    expect(commands[0]?.copyText).toContain("answer --butler 'http://127.0.0.1:4321' '/tmp/my rec.zettel' WAKE-FILE");
    expect(commands[0]?.copyText).toContain("Use the file field from the wake JSON as WAKE-FILE");
    expect(commands[0]?.copyText).toContain("A wake is the start of a turn");
    expect(commands[0]?.copyText).toContain("report progress and completion back on the same thread");
    expect(commands[0]?.copyText).toContain("resume watch only when idle");
    expect(commands[0]?.copyText).not.toMatch(/cc\/codex|advisor\/claude|claude/i);
  });

  test("the rendered start-agent button copies the watch brief", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Invite agent")!;
    const buttonTooltipId = button.getAttribute("aria-describedby");
    expect(host.querySelector(`#${buttonTooltipId}`)?.textContent).toBe("");
    expect(host.querySelector(`#${buttonTooltipId}`)?.getAttribute("data-label")).toContain("Copy a terminal-ready brief");
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("zettel --agent AGENT-SEAT watch '/tmp/r.zettel' --butler 'http://127.0.0.1:4321' --next --json")));
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent).toBe("copied invite agent"));
    expect(host.textContent).toContain("r.zettel");
    expect(host.textContent).not.toContain("/tmp/r.zettel");
    const path = host.querySelector(".record-path")!;
    expect(host.querySelector(`#${path.getAttribute("aria-describedby")}`)?.getAttribute("data-label")).toBe("/tmp/r.zettel");
    expect(host.textContent).not.toContain("Editing");
    expect(host.querySelectorAll("button")).toHaveLength(2);
    expect(path.getAttribute("title")).toBe("/tmp/r.zettel");
  });

  test("an unavailable record path never offers a placeholder agent command", () => {
    const host = document.createElement("div");
    document.body.append(host);

    const commands = recordCommands({ docDir: null, butler: "http://127.0.0.1:4321" });
    expect(commands).toHaveLength(1);
    expect(commands[0]?.disabled).toBe(true);
    expect(commands[0]?.command).toBe("");
    expect(commands[0]?.copyText).toBe("");

    renderRecordTools(host, { docDir: null, butler: "http://127.0.0.1:4321" });
    const button = host.querySelector<HTMLButtonElement>("button[aria-label='Invite agent']")!;
    expect(button.disabled).toBe(true);
    expect(button.getAttribute("aria-describedby")).toBeTruthy();
    expect(host.textContent).not.toContain("RECORD-DIR");
    expect(host.querySelector(`[id='${button.getAttribute("aria-describedby")}']`)?.getAttribute("data-label"))
      .toContain("reopen with zettel edit");
  });

  test("keyboard guidance is focusable, complete, and dismissible with Escape", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });
    const trigger = host.querySelector<HTMLButtonElement>("[aria-label='Keyboard shortcuts']")!;

    trigger.focus();
    trigger.click();
    await vi.waitFor(() => expect(host.querySelector("[aria-label='Keyboard shortcuts']")?.getAttribute("aria-expanded")).toBe("true"));
    expect(host.querySelector("[role=dialog]")?.textContent).toContain("F6 / Shift+F6");
    expect(host.querySelector("[role=dialog]")?.textContent).toContain("Alt+F10");
    expect(host.querySelector("[role=dialog]")?.textContent).toContain("Cmd/Ctrl+Shift+M");

    let escapedToDocument = false;
    const onDocumentKeyDown = (): void => { escapedToDocument = true; };
    document.addEventListener("keydown", onDocumentKeyDown);
    const escape = new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true });
    trigger.dispatchEvent(escape);
    document.removeEventListener("keydown", onDocumentKeyDown);
    await vi.waitFor(() => expect(host.querySelector("[role=dialog]")).toBeNull());
    expect(escape.defaultPrevented).toBe(true);
    expect(escapedToDocument).toBe(false);
    expect(document.activeElement?.getAttribute("aria-label")).toBe("Keyboard shortcuts");

    document.activeElement?.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    await vi.waitFor(() => expect(host.querySelector("[role=dialog]")).not.toBeNull());
    host.querySelector<HTMLButtonElement>("[aria-label='Invite agent']")?.focus();
    await vi.waitFor(() => expect(host.querySelector("[role=dialog]")).toBeNull());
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
