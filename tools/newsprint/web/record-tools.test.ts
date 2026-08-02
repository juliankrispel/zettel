// @vitest-environment jsdom
import { describe, expect, test, vi } from "vitest";
import { recordCommands, renderRecordTools, shellQuote } from "./record-tools.ts";

describe("record tools", () => {
  test("shellQuote preserves spaces and single quotes", () => {
    expect(shellQuote("/tmp/one two/bob's.zettel")).toBe(`'/tmp/one two/bob'"'"'s.zettel'`);
  });

  test("the record tool copies an agent-neutral watch brief for the current record", () => {
    const commands = recordCommands({
      docDir: "/tmp/my rec.zettel",
      butler: "http://127.0.0.1:4321",
    });

    expect(commands.map((c) => c.label)).toEqual(["Start agent"]);
    expect(commands[0]?.command)
      .toBe("zettel --agent AGENT-SEAT watch '/tmp/my rec.zettel' --butler 'http://127.0.0.1:4321' --next --json");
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
    const button = [...host.querySelectorAll("button")].find((b) => b.textContent === "Start agent")!;
    button.click();
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("zettel --agent AGENT-SEAT watch '/tmp/r.zettel' --butler 'http://127.0.0.1:4321' --next --json")));
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent).toBe("copied start agent"));
    expect(host.textContent).toContain("/tmp/r.zettel");
    expect(host.querySelectorAll("button")).toHaveLength(1);
  });
});
