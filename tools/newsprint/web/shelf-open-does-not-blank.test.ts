// @vitest-environment jsdom
//
// THE OPEN MUST NOT BLANK WHAT IT ALREADY KNOWS -- AND MUST PAINT ONCE.
//
// Two rulings, one file, because they are two halves of the same complaint. 0.66.2 stopped the
// pane BLANKING its arrangement and state on open, which cured the warm re-open's three flashes.
// The cold open still staged: list, then reorder under the arrangement, then a band. Spec
// 2026-09-02 §3 rules that the three reads land TOGETHER and the pane paints ONCE from them.
//
// `main.ts` cannot be imported by a test — it runs fetch/EventSource/location.search at module
// top level — so this reads its source, the same way `changes-wiring.test.ts` and
// `shelf-state-wiring.test.ts` do. Comments are stripped first: a gate about which assignments
// exist is otherwise satisfied by an assignment sitting in a comment, which is exactly how a
// sibling gate in this repo was found to be decorative (2026-09-01).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const codeOf = (src: string): string =>
  src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/.*$/gm, "$1");

const main = codeOf(readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8"));
const shelfMotionBody = /const animateShelfChange = \(change: \(\) => void\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
const openBody = /const openDocuments = \(find = false\): void => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
const readBody = /const readShelf = async \(read: number\)[\s\S]*?\n\};/.exec(main)?.[0] ?? "";
const recordOpenBody = /const openRecord = async \(base: string\): Promise<void> => \{[\s\S]*?\n\};/.exec(main)?.[0] ?? "";

describe("opening the shelf does not blank what it already knows", () => {
  test("the open body exists and is what we are reading", () => {
    expect(openBody.length).toBeGreaterThan(200);
    expect(openBody, "the open hands off to the one combined read").toMatch(/readShelf\(\+\+documentsRead\)/);
  });

  // THE BUG THIS GATES. Emptying these on open made every open a three-stage load: groups
  // cleared flipped `view` to activity and reordered the list, the arrangement reordered it
  // back, and the state dropped in a band and grew a second line on every row.
  test.each(["shelfDocs", "shelfGroups", "shelfUnreadable", "shelfStates"])(
    "%s is NOT emptied when the pane opens — it survives to be replaced wholesale",
    (slot) => {
      expect(openBody).not.toMatch(new RegExp(`${slot}\\s*=\\s*\\[\\s*\\]`));
    },
  );

  // ...but the SENTENCES must not outlive the read that produced them.
  test.each(["shelfError", "shelfArrangementError", "shelfStateError"])(
    "%s IS cleared on open, so last open's refusal cannot sit over this open's data",
    (slot) => {
      expect(openBody).toMatch(new RegExp(`${slot}\\s*=\\s*undefined`));
    },
  );

  // THE OTHER HALF OF THE OLD CLAUSE, gated: what survives must be MARKED, never shown as
  // current. Rendered, not just wired — a flag nobody paints is the blanking's cost with none of
  // its protection.
  test("a pane still re-reading marks the copy it is showing, and unmarks it on settle", async () => {
    const { documentsPaneHost, renderDocumentsPane } = await import("./documents-pane.tsx");
    const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
    const host = documentsPaneHost(left);
    const docs = [{ name: "margin", path: "/r/m.zettel", root: "/r" }];
    const states = [{ record: "margin", waiting: true,
      reason: { rule: "owed", count: 1, counterpart: "advisor/claude", others: 0 } }];

    renderDocumentsPane(host, { docs, current: null, loading: true, groups: [], unreadable: [], states } as never);
    const pane = host.querySelector(".documents-pane")!;
    expect(pane.className, "a pane re-reading what it shows says so").toContain("is-rereading");
    expect(host.querySelector(".documents-band"), "and the band stays where it was").not.toBeNull();
    expect(host.querySelector(".documents-band")?.getAttribute("aria-busy")).toBe("true");

    renderDocumentsPane(host, { docs, current: null, loading: false, groups: [], unreadable: [], states } as never);
    expect(host.querySelector(".documents-pane")!.className).not.toContain("is-rereading");
    expect(host.querySelector(".documents-band"), "the band must not blink out on settle").not.toBeNull();
  });

  // A COLD PANE IS NOT RE-READING. With nothing to show there is nothing to dim; the loading line
  // says so instead, and the dimming class stays off so the two states cannot be confused.
  test("a pane with nothing yet says it is reading, and is not dimmed", async () => {
    const { documentsPaneHost, renderDocumentsPane } = await import("./documents-pane.tsx");
    const left = document.createElement("div"); left.id = "contents"; document.body.append(left);
    const host = documentsPaneHost(left);
    renderDocumentsPane(host, { docs: [], current: null, loading: true, groups: [], unreadable: [] } as never);
    expect(host.querySelector(".documents-pane")!.className).not.toContain("is-rereading");
    expect(host.querySelector(".documents-loading")).not.toBeNull();
  });
});

describe("the shelf is read once and painted once", () => {
  test("the combined read exists and is what we are reading", () => {
    expect(readBody.length, "readShelf must be findable in main.ts").toBeGreaterThan(200);
  });

  // THE REQUESTS STAY INDEPENDENT: all three are STARTED before any is awaited, so the slowest
  // (the state sweep) never delays the others' departure -- only their shared arrival.
  test("all three reads start before any is awaited", () => {
    const awaitAt = readBody.indexOf("await Promise.all(");
    expect(awaitAt, "the three settle together, under one await").toBeGreaterThan(-1);
    for (const call of ["fetchShelfIndex(", "fetchArrangement(", "fetchShelfState("]) {
      const at = readBody.indexOf(call);
      expect(at, `${call} must be called in readShelf`).toBeGreaterThan(-1);
      expect(at, `${call} must be STARTED before the combined await`).toBeLessThan(awaitAt);
    }
    // ...and there is no second `await` that could sequence one behind another.
    expect(readBody.match(/\bawait\b/g)?.length, "exactly one await in the read").toBe(1);
  });

  // ONE PAINT, AFTER EVERYTHING. The paint per settlement was the staging. `openDocuments` paints
  // once to show the pane (dimmed, from what it knew); `readShelf` paints once when all three
  // have answered; nothing paints in between.
  test("exactly one paint, and it comes after the await", () => {
    const paints = [...readBody.matchAll(/paintDocuments\(\);/g)].map((m) => m.index!);
    expect(paints, "readShelf paints exactly once").toHaveLength(1);
    expect(paints[0]!).toBeGreaterThan(readBody.indexOf("await Promise.all("));
    // Counted from the point the pane actually opens: the early branch above it (an already-open
    // pane asked for Quick Find) repaints to reveal the field, which is not an open.
    const opening = openBody.slice(openBody.indexOf("documentsOpen = true"));
    expect(opening.match(/animateShelfChange\(paintDocuments\);/g)?.length,
      "the open itself animates one paint before the read").toBe(1);
    expect(shelfMotionBody.match(/\bchange\(\);/g)?.length, "the animation wrapper invokes that paint once").toBe(1);
    // and the open does NOT paint per fetch any more -- no continuation of its own
    expect(openBody).not.toMatch(/\.then\(/);
  });

  // THE INVARIANT THAT MAKES KEEPING STALE DATA SAFE: every slot is assigned beside its reason,
  // in one step, after the guard -- so a refusal (empty data AND a sentence) clears the stale copy
  // at the moment it reports, and a late answer assigns nothing at all.
  test("the six slots are assigned together, after the late-answer guard", () => {
    const guardAt = readBody.indexOf("if (read !== documentsRead) return;");
    expect(guardAt, "a late answer must check it is still the read it was asked for").toBeGreaterThan(-1);
    for (const assign of [
      "shelfDocs = documents.docs", "shelfError = documents.error",
      "shelfGroups = arrangement.groups", "shelfUnreadable = arrangement.unreadable", "shelfArrangementError = arrangement.error",
      "shelfStates = state.states", "shelfStateError = state.error",
    ]) {
      const at = readBody.indexOf(assign);
      expect(at, `${assign} must be assigned in readShelf`).toBeGreaterThan(-1);
      expect(at, `${assign} must come after the guard`).toBeGreaterThan(guardAt);
    }
    expect(readBody, "a refusal the reader cannot see is a refusal that did not happen").not.toMatch(/console\.warn/);
  });

  test("the record mounts from its own transport without awaiting the shelf", () => {
    expect(recordOpenBody, "openRecord must be findable in main.ts").not.toBe("");
    const beforeMount = recordOpenBody.slice(0, recordOpenBody.indexOf("editor = mountEditor"));
    expect(beforeMount).toMatch(/fetch\(`\$\{base\}\/doc`\)/);
    expect(beforeMount).not.toMatch(/fetchShelfIndex\(|fetchDocuments\(|readShelf\(/);
  });

  test("boot schedules the shelf after paint and every consumer shares one index promise", () => {
    const outsideOpen = main.replace(openBody, "").replace(readBody, "");
    expect(recordOpenBody).toMatch(/requestAnimationFrame\([\s\S]*?readShelf\(/);
    expect(outsideOpen.match(/fetchDocuments\(location\.origin\)/g), "one index fetch site per boot")
      .toHaveLength(1);
    expect(outsideOpen).toMatch(/shelfIndexRead\s*\?\?=/);
  });
});
