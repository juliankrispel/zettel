// @vitest-environment jsdom
//
// THE MENTION PATH CARRIES THE BRIEF -- the precondition for retiring INVITE AGENT.
//
// The ruling (docs/roadmap.zettel, "Invitation is a mention, not a control", 2026-08-12) is
// remove-after-replace and says so in those words: *the INVITE AGENT button retires only once the
// mention path carries the brief. Until then it stays as the bridge for the cold-guest case.*
// This file is the evidence that it does, and most of its assertions are the masthead button's
// own, moved rather than dropped.
//
// What changed on the way across is the thing the button could not do: chrome has no addressee,
// so its brief carried a placeholder seat (`AGENT-SEAT`) for the reader to substitute. A mention
// has an addressee -- you typed it -- so the brief names the seat and the record together.
import { afterEach, describe, expect, test, vi } from "vitest";
import { h, render } from "preact";
import { ComposerView } from "./composer-view.tsx";
import type { MentionBriefOptions } from "./mention-brief.tsx";
import { agentBrief } from "./record-tools.tsx";

const OPTS: MentionBriefOptions = { docDir: "/tmp/my rec.zettel", butler: "http://127.0.0.1:4321/my-rec" };

afterEach(() => {
  document.body.replaceChildren();
});

/**
 * The view, repainted on `onCopied` exactly as `createComposer.paintChrome` repaints it.
 *
 * Stated here rather than assumed: the outcome of a copy is announced through a repaint, so a
 * fixture that rendered once would assert an empty status forever and read as a bug in the view.
 */
const paint = (tokens: readonly { token: string; seat: string | null }[], brief = OPTS) => {
  const host = document.createElement("div");
  document.body.append(host);
  let copyStatus = "";
  const paintChrome = (): void => {
    render(h(ComposerView, {
      tokens, menu: null, onPickMention: () => {}, onSend: () => {}, brief, win: window,
      copyStatus, onCopied: (message: string) => { copyStatus = message; paintChrome(); },
    }), host);
  };
  paintChrome();
  return host;
};

describe("the brief a mention carries", () => {
  test("names this record and this seat, with no placeholder to substitute", () => {
    const brief = agentBrief({ ...OPTS, seat: "cc/nobody" });

    expect(brief).toContain("zettel --agent cc/nobody watch '/tmp/my rec.zettel' --server 'http://127.0.0.1:4321' --next --json");
    expect(brief).not.toContain("AGENT-SEAT");
    // The covenant the masthead brief carried, unchanged -- these lines are what makes it a
    // brief rather than a command.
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

  test("an unavailable record path yields no brief at all", () => {
    // The disabled-button case, kept: a brief with a hole where the record should be is what the
    // masthead offered, and it is worse than refusing.
    expect(agentBrief({ ...OPTS, docDir: null, seat: "cc/nobody" })).toBe("");
    expect(agentBrief({ ...OPTS, docDir: "   ", seat: "cc/nobody" })).toBe("");
  });
});

describe("what an unminted mention says", () => {
  test("it explains the unlinked name and offers its brief", async () => {
    const writeText = vi.fn(async (_text: string) => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const host = paint([{ token: "@cc/nobody", seat: null }]);
    const chip = host.querySelector(".composer-mention.plain")!;
    expect(chip.textContent).toContain("@cc/nobody");
    expect(chip.textContent).toContain("this name isn't linked to a seat here");

    const copy = chip.querySelector<HTMLButtonElement>(".composer-mention-brief")!;
    expect(copy.getAttribute("aria-label")).toBe("Copy the brief to start cc/nobody");
    copy.click();

    // CONTENT, not "a click happened": the brief has to name the seat and the record, or the
    // refusal has replaced a grey word with a grey word and a button.
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith(
      expect.stringContaining("--agent cc/nobody watch '/tmp/my rec.zettel'"),
    ));
    await vi.waitFor(() => expect(host.querySelector("[role=status]")?.textContent)
      .toBe("copied the brief for cc/nobody"));
  });

  test("a minted mention offers no brief, because that seat is already reachable", () => {
    const host = paint([{ token: "@julian", seat: "julian" }]);
    expect(host.querySelector(".composer-mention.minted")).not.toBeNull();
    expect(host.querySelector(".composer-mention-brief")).toBeNull();
    expect(host.textContent).not.toContain("this name isn't linked to a seat here");
  });

  test("with no record path it explains the unlinked name without offering a brief", () => {
    const host = paint([{ token: "@cc/nobody", seat: null }], { ...OPTS, docDir: null });
    expect(host.textContent).toContain("this name isn't linked to a seat here");
    expect(host.querySelector(".composer-mention-brief")).toBeNull();
  });
});
