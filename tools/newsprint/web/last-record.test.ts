import { describe, expect, it } from "vitest";
import { LAST_RECORD_KEY, rememberLastRecord } from "./last-record.ts";

describe("rememberLastRecord", () => {
  it("writes the record name under the newsprint key", () => {
    const wrote = new Map<string, string>();
    rememberLastRecord({ setItem: (k, v) => void wrote.set(k, v) }, "roadmap");
    expect(wrote.get(LAST_RECORD_KEY)).toBe("roadmap");
    expect(LAST_RECORD_KEY).toBe("newsprint:last-record");
  });

  it("survives barred storage — a throw is absorbed, never surfaced", () => {
    expect(() => rememberLastRecord({ setItem: () => { throw new Error("QuotaExceededError"); } }, "r"))
      .not.toThrow();
  });
});
