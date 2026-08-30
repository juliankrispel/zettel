// @vitest-environment jsdom
// tools/newsprint/web/anchor-chip.test.ts
//
// THE ANCHOR SAYS WHOSE AND HOW DEEP (Colophon stage 1). Before this, every commented span in
// the prose looked identical: one accent underline, whoever opened it, however long it had run.
// A reader could not tell from the document that several conversations were open on the page, nor
// which of them was waiting on them -- both facts arrived only after opening the pane.
//
// Two channels, deliberately independent:
//   * COLOUR (`data-thread-turn`) -- whose turn it is.
//   * SHAPE  (`data-thread-kind`) -- person or agent.
// Colour alone would be a lie of accessibility: the accent and the working green simulate to a
// contrast ratio of 1.00 under protanopia. These tests pin the ATTRIBUTES rather than the paint,
// because the attributes are what the stylesheet and any future surface both read.
//
// NOTE ON THE FIXTURE: `Client.comment(from, to, door, time)` takes a DOOR, not text -- a bare
// comment opens a thread with no replies at all. Every turn below is an explicit `replyMarkdown`,
// which is also what makes the depth counts here mean something.
import { test, expect } from "vitest";
import { doc, marker, pid, text, serialize } from "@zettel/model";
import { Client } from "@zettel/collaboration";
import { mountConversation } from "./boot.ts";
import { anchorSummaries } from "./threads.ts";
import { decorateAnchorChips, selectorFor } from "./thread-class.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";
const at = (needle: string) => 1 + PROSE.indexOf(needle);

/**
 * One record, two seats, two threads.
 *
 *   `spoken`  -- julian opened it and spoke last. One turn.
 *   `pending` -- julian opened it, an agent answered. Two turns, and the ball is julian's.
 *
 * Both were OPENED by julian on purpose: a scheme keyed on who opened a thread would call these
 * two the same, and they are opposites.
 */
const record = () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const human = new Client("julian", base);
  const agent = new Client("agent/atlas", base);

  const spoken = human.comment(at("rich"), at("rich") + 4, "test", 1_785_000_000_000);
  const pending = human.comment(at("framework"), at("framework") + 9, "test", 1_785_000_000_001);
  const opened = human.replyMarkdown(spoken.handle, "Is rich the right word?", "test", 1_785_000_000_002);
  const asked = human.replyMarkdown(pending.handle, "Which framework?", "test", 1_785_000_000_003);
  agent.integrate([spoken.file, pending.file, opened, asked]);

  const answered = agent.replyMarkdown(pending.handle, "The editing one.", "test", 1_785_000_000_004);
  human.integrate([answered]);

  return { client: human, spoken: spoken.handle, pending: pending.handle };
};

const mounted = () => {
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const { client, spoken, pending } = record();
  const ed = mountConversation({ agent: "julian", doc: client.doc, editorHost });
  const chip = (handle: string): HTMLElement | null =>
    editorHost.querySelector<HTMLElement>(selectorFor(handle));
  return {
    ed, editorHost, client, spoken, pending, chip,
    teardown: () => { ed.destroy(); editorHost.remove(); },
  };
};

test("an anchor carries its thread's depth, so the prose says how deep the conversation runs", () => {
  const m = mounted();
  try {
    expect(m.chip(m.spoken)?.dataset["threadCount"]).toBe("1");
    expect(m.chip(m.pending)?.dataset["threadCount"]).toBe("2");
  } finally {
    m.teardown();
  }
});

test("colour answers whose turn it is, which is not the same question as who opened it", () => {
  const m = mounted();
  try {
    // julian opened BOTH. The one he also spoke last in is not waiting on him; the one the agent
    // answered is. Keyed on the opener, these two would read identically.
    expect(m.chip(m.spoken)?.dataset["threadTurn"]).toBe("theirs");
    expect(m.chip(m.pending)?.dataset["threadTurn"]).toBe("yours");
  } finally {
    m.teardown();
  }
});

test("shape answers person-or-agent, so the distinction survives without colour", () => {
  const m = mounted();
  try {
    expect(m.chip(m.spoken)?.dataset["threadKind"]).toBe("person");
    expect(m.chip(m.pending)?.dataset["threadKind"]).toBe("agent");
  } finally {
    m.teardown();
  }
});

test("the same anchor reads differently to the agent: whose turn is per-reader, not per-record", () => {
  const { client, spoken, pending } = record();
  const asJulian = anchorSummaries(client.doc, "julian");
  const asAtlas = anchorSummaries(client.doc, "agent/atlas");

  // One record, one set of facts, two readers. `pending` waits on julian and not on atlas;
  // `spoken` is the mirror image. A summary computed once and shared would get one of them wrong.
  expect(asJulian.get(pending)?.yourTurn).toBe(true);
  expect(asAtlas.get(pending)?.yourTurn).toBe(false);
  expect(asJulian.get(spoken)?.yourTurn).toBe(false);
  expect(asAtlas.get(spoken)?.yourTurn).toBe(true);
});

test("a thread that leaves the open set has its chip cleared, not left showing a stale depth", () => {
  const m = mounted();
  try {
    expect(m.chip(m.pending)?.dataset["threadCount"]).toBe("2");

    // What a resolve does to this layer is remove the thread from the summary map. Driving that
    // directly is the point: it proves the CLEAR half of clear-then-mark, which an update that
    // only wrote would silently pass while leaving a resolved thread's depth painted on the prose.
    decorateAnchorChips(m.editorHost, new Map());
    expect(m.editorHost.querySelectorAll("[data-thread-count]")).toHaveLength(0);
    expect(m.chip(m.pending)).not.toBeNull(); // the underline stays; only the chip went
  } finally {
    m.teardown();
  }
});



// ---- a thread nobody has spoken in ------------------------------------------------------------
//
// A comment exists from the moment it is opened; its first turn is written after. Between those
// two moments -- and for any thread whose turns were all retracted -- there are no replies, and
// the reading used to drop the conversation in three places at once: no chip in the prose, no
// count in the list, and no hover at all. Found on a real record, on the very first thread anyone
// looked at.
test("an open thread with nothing said in it is still marked in the prose", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const bare = client.comment(at("rich"), at("rich") + 4, "test", 1_785_000_000_000);

  const summary = anchorSummaries(client.doc, "julian").get(bare.handle);
  expect(summary, "an open conversation must not vanish for having no turns").toBeDefined();
  expect(summary!.count).toBe(0);
});

test("with no speaker there is no turn and no kind, rather than a false one", () => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const client = new Client("julian", base);
  const bare = client.comment(at("rich"), at("rich") + 4, "test", 1_785_000_000_000);

  // `lastSpeaker` is the discriminant. `yourTurn` and `agentShaped` are false because a boolean
  // has to be something -- not because the answers are "no" -- and callers must branch on the
  // speaker rather than reading two booleans that mean nothing here.
  expect(anchorSummaries(client.doc, "julian").get(bare.handle)!.lastSpeaker).toBeNull();
});

test("the empty thread's chip states no number and takes neither colour", () => {
  const editorHost = document.createElement("div");
  document.body.append(editorHost);
  const handle = "1.anVsaWFu";
  const span = document.createElement("span");
  span.className = `zthread zthread-${handle}`;
  editorHost.append(span);

  decorateAnchorChips(editorHost, new Map([[handle, {
    count: 0, yourTurn: false, agentShaped: false, lastSpeaker: null,
  }]]));

  expect(span.dataset["threadCount"]).toBe("0");
  expect(span.dataset["threadTurn"]).toBe("none");
  // Not "person": person-or-agent is unanswerable without a speaker, and a default would be a
  // guess wearing the clothes of a fact.
  expect(span.dataset["threadKind"]).toBeUndefined();

  editorHost.remove();
});
