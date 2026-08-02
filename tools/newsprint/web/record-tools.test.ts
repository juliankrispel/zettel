// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { recordCommands, renderRecordPresence, renderRecordTools, shellQuote } from "./record-tools.tsx";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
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
    expect(commands[0]?.copyText).toContain("Choose an agent seat for this session, replace AGENT-SEAT with it");
    expect(commands[0]?.copyText).toContain("Use the zettel CLI only");
    expect(commands[0]?.copyText).toContain("answer --butler 'http://127.0.0.1:4321' '/tmp/my rec.zettel' WAKE-FILE");
    expect(commands[0]?.copyText).toContain("Use the file field from the wake JSON as WAKE-FILE");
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
    expect(button.title).toContain("Copy a terminal-ready brief");
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("zettel --agent AGENT-SEAT watch '/tmp/r.zettel' --butler 'http://127.0.0.1:4321' --next --json")));
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent).toBe("copied invite agent"));
    expect(host.textContent).toContain("/tmp/r.zettel");
    expect(host.textContent).not.toContain("Editing");
    expect(host.querySelectorAll("button")).toHaveLength(1);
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
    expect(host.querySelector(".record-seat-avatar")?.getAttribute("title")).toContain("julian-krispel");
    expect(host.querySelector(".record-presence-empty")).toBeNull();
  });
});
