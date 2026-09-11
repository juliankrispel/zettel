import { expect } from "@playwright/test";
import { zettel, type Session } from "./harness.ts";

/** Two independent conversations on exactly the same passage, plus one long branch. */
export const seedWalkPassage = (session: Session) => {
  const run = (seat: string, ...args: string[]) => {
    const result = zettel(["--agent", seat, ...args], session.home);
    expect(result.status, result.stderr || result.stdout).toBe(0);
    return result.stdout;
  };
  const passage = "A passage with two independent conversations.";
  run(session.seat, "append", session.rec,
    [passage, ...Array.from({ length: 30 }, (_, i) => `Reading paragraph ${i}. ${"Some context. ".repeat(12)}`)].join("\n\n"));
  const lines = run(session.seat, "read", session.rec, "--handles").split("\n");
  const matches = lines.filter(line => line.includes(passage));
  expect(matches).toHaveLength(1);
  const block = matches[0]!.trim().split(/\s+/)[0]!;
  const first = /thread (\S+)/.exec(run(session.seat, "comment", session.rec, block, "First question."))![1]!;
  const second = /thread (\S+)/.exec(run(session.seat, "comment", session.rec, block, "Second question."))![1]!;
  const threads = run(session.seat, "read", session.rec, "--comments", "--json").trim().split("\n").map(line => JSON.parse(line));
  const root = threads.find(row => row.handle === first).replies[0].handle as string;
  for (let i = 0; i < 5; i++) {
    const body = `Turn ${i}. ${"The passage deserves a considered answer. ".repeat(35)}`;
    run("archivist/claude", "reply", session.rec, first, body);
    run("nik", "reply", session.rec, `reply=${root}`, body);
  }
  return { passage, block, first, second, root };
};
