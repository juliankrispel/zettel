// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { recordCommands, renderRecordTools, shellQuote } from "./record-tools.ts";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
  });

  test("commands are agent-agnostic zettel CLI commands for the current record", () => {
    const commands = recordCommands({
      docDir: "/tmp/my rec.zettel",
      butler: "http://127.0.0.1:4321",
    });

    expect(commands.map((c) => c.label)).toEqual([
      "Agent brief", "Read", "Comments", "Handles", "Append", "Comment", "Reply", "Watch",
    ]);
    expect(commands.find((c) => c.label === "Read")?.command).toBe("zettel read '/tmp/my rec.zettel'");
    expect(commands.find((c) => c.label === "Reply")?.command)
      .toBe("zettel reply --butler 'http://127.0.0.1:4321' '/tmp/my rec.zettel' THREAD-HANDLE 'your reply'");
    expect(commands.find((c) => c.label === "Agent brief")?.copyText).toContain("Use the zettel CLI only");
    expect(commands.find((c) => c.label === "Agent brief")?.copyText).not.toMatch(/codex|claude|cursor/i);
  });

  test("rendered command buttons copy to the clipboard", async () => {
    const host = document.createElement("div");
    document.body.append(host);
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", {
      value: { writeText },
      configurable: true,
    });

    renderRecordTools(host, { docDir: "/tmp/r.zettel", butler: "http://127.0.0.1:4321" });
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Read")!;
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith("zettel read '/tmp/r.zettel'"));
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent).toBe("copied read"));
    expect(host.textContent).toContain("/tmp/r.zettel");
  });
});
