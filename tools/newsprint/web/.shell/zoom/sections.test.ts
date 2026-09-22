// @vitest-environment jsdom
// Task 5 of the change-awareness slice-1 plan: one level of sections, read from `shelf.zettel`
// (headings open a group, `[[links]]` under one are its members), collapsible per device.
//
// A SECTION IS AN ARRANGEMENT, NOT A STATE. Collapse is a preference in localStorage, never the
// attention ledger: ONE LEDGER holds, and nothing here records what anybody has read.
import { beforeEach, describe, expect, it } from "vitest";
import type { ArrangedGroup } from "../../documents.ts";
import { collapsed, rollUp, sectionsFrom, setCollapsed } from "./sections.ts";

const group = (title: string, members: readonly [string, "resolved" | "ambiguous" | "dangling"][]): ArrangedGroup => ({
  title,
  level: 1,
  note: "",
  root: "/r",
  members: members.map(([name, outcome]) => ({ name, outcome, ...(outcome === "resolved" ? { record: name } : {}) })),
});

describe("sections · from the arrangement", () => {
  it("puts resolved members under their section and leaves the rest ungrouped", () => {
    const { sections, ungrouped } = sectionsFrom(
      [group("Rafyo", [["staff-identity", "resolved"], ["ghost", "dangling"]])],
      ["staff-identity", "scratchpad"],
    );

    expect(sections).toEqual([{ name: "Rafyo", records: ["staff-identity"] }]);
    expect(ungrouped).toEqual(["scratchpad"]);
  });

  it("keeps the shelf's order inside a section, not the arrangement's", () => {
    const { sections } = sectionsFrom(
      [group("Rafyo", [["b", "resolved"], ["a", "resolved"]])],
      ["a", "b"],
    );

    expect(sections[0]?.records).toEqual(["a", "b"]);
  });

  it("drops a section whose every member is dangling rather than drawing an empty heading", () => {
    const { sections, ungrouped } = sectionsFrom([group("Gone", [["ghost", "dangling"]])], ["notes"]);

    expect(sections).toEqual([]);
    expect(ungrouped).toEqual(["notes"]);
  });

  it("names a record once, under its first section, when two sections claim it", () => {
    const { sections, ungrouped } = sectionsFrom(
      [group("First", [["shared", "resolved"]]), group("Second", [["shared", "resolved"]])],
      ["shared"],
    );

    expect(sections.map((section) => section.records)).toEqual([["shared"], []].filter((r) => r.length > 0));
    expect(ungrouped).toEqual([]);
  });
});

describe("sections · what a collapsed one still says", () => {
  it("rolls up the strongest mark and any waiting", () => {
    expect(rollUp(["quiet", "changed", "new"], [false, true, false])).toEqual({ mark: "new", waiting: true });
  });

  it("is quiet when every member is", () => {
    expect(rollUp(["quiet", "quiet"], [false, false])).toEqual({ mark: "quiet", waiting: false });
  });

  // A LEDGER THAT CANNOT BE READ SAYS NOTHING, and a section of such rows must not invent news.
  it("never turns unknown members into new", () => {
    expect(rollUp(["unknown", "unknown"], [false, false]).mark).toBe("unknown");
  });

  it("prefers a known mark over an unknown one", () => {
    expect(rollUp(["unknown", "changed"], [false, false]).mark).toBe("changed");
  });
});

describe("sections · collapse is a preference", () => {
  beforeEach(() => localStorage.clear());

  it("remembers what was collapsed", () => {
    setCollapsed("Rafyo", true);
    expect(collapsed().has("Rafyo")).toBe(true);
    setCollapsed("Rafyo", false);
    expect(collapsed().has("Rafyo")).toBe(false);
  });

  it("treats storage it cannot use as everything expanded", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(collapsed(broken as unknown as Storage).size).toBe(0);
    expect(() => setCollapsed("Rafyo", true, broken as unknown as Storage)).not.toThrow();
  });
});
