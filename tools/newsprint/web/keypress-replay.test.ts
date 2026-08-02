// @vitest-environment jsdom
// tools/newsprint/web/keypress-replay.test.ts
//
// THE MENTION-REPLAY GATE. Before the envelope-index fix, every editor keypress ran
// `paintPane` → `composer.setThread(same handle)` → `refreshMentions` → `mentionableSeats()`
// → `seatsInDoc(client.doc)` → Store.getDoc() → `apply`/`applyOp` × N txns — quadratic
// typing on a lived-in record. This gate spies `applyOp` and asserts the PAINT seam (the
// `onRepaint` callback boot.ts fires after every commit) replays ZERO history; the edit
// itself may apply a handful of ops, but the repaint must not.
//
// Manual scaling walk (add to your acceptance habit): type into a record with a few thousand
// txns — latency must stay flat with history, not grow with every keystroke.
import { test, expect, vi, afterEach } from "vitest";
import * as model from "@zettel/model";
import { doc, marker, pid, text, serialize, type Doc } from "@zettel/model";
import { seatsFromEnvelopes } from "../../../packages/marginalia/src/mentions.ts";
import type { Editor } from "@zettel/editor";
import { Client } from "../../collab-proto/src/client-core.ts";
import { txnFromJson, txnOf } from "../../collab-proto/src/txn-io.ts";
import { mountConversation } from "./boot.ts";
import { createComposer } from "./composer.ts";
import { classify } from "./threads.ts";
import { renderPane } from "./pane.ts";
import { mentionableFrom } from "./mention-menu.ts";

const PROSE = "Zettel is a rich text editing framework that is different.";

type ApplyOpSpy = typeof model.applyOp & {
  readonly mock: { readonly calls: readonly unknown[] };
  mockClear(): void;
};

const applyOpSpy = (): ApplyOpSpy => model.applyOp as ApplyOpSpy;

const corpusWithManyTxns = (n: number) => {
  const base = serialize(doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE)));
  const files: { name: string; json: string }[] = [];
  const julian = new Client("julian", base);
  const { handle } = julian.comment(1, 7, 1_785_000_000_000);
  for (const f of julian.files()) files.push({ name: f.name, json: f.json });
  for (let i = 0; i < n; i++) {
    const agent = `peer/${i}`;
    const peer = new Client(agent, base, files);
    const reply = peer.reply(handle, `reply ${i}`, 1_785_000_000_001 + i);
    files.push({ name: reply.name, json: reply.json });
  }
  return { base, files, handle };
};

const mountLikeMain = (docSeed: Doc, files: readonly { name: string; json: string }[]) => {
  const client = new Client("julian", serialize(docSeed), files);
  const seatsInRecord = new Set<string>(files.map((f) => txnFromJson(f.json).agent));
  seatsInRecord.add("julian");
  let rosterSeats: readonly string[] = [];
  let cachedMentionable: readonly string[] = [];
  let cachedMenuSeats = mentionableFrom(rosterSeats, seatsFromEnvelopes(seatsInRecord), "julian");
  cachedMentionable = [...new Set([...rosterSeats, ...seatsFromEnvelopes(seatsInRecord)])].sort();

  const recomputeMentionSeats = (): void => {
    const inDoc = seatsFromEnvelopes(seatsInRecord);
    cachedMentionable = [...new Set([...rosterSeats, ...inDoc])].sort();
    cachedMenuSeats = mentionableFrom(rosterSeats, inDoc, "julian");
    composer.refreshMentions();
  };

  const composer = createComposer({
    seats: () => cachedMenuSeats,
    mentionableSeats: () => cachedMentionable,
    onSend: () => {},
  });

  const editorHost = document.createElement("div");
  const railEl = document.createElement("aside");
  const paneEl = document.createElement("aside");
  document.body.append(editorHost, railEl, paneEl, composer.el);

  let ed: Editor | null = null;
  let activeHandle: string | null = null;
  let replayOpsDuringPaint = 0;

  const paintPane = (): void => {
    if (!ed) return;
    const before = applyOpSpy().mock.calls.length;
    composer.setThread(activeHandle);
    const { open, group } = classify(ed.doc);
    const view = activeHandle === null
      ? null
      : (open.find((v) => v.thread.handle === activeHandle)
        ?? group.find((v) => v.thread.handle === activeHandle)
        ?? null);
    renderPane({ view, paneEl, onResolve: () => {}, onReopen: () => {}, onClose: () => { activeHandle = null; paintPane(); } });
    replayOpsDuringPaint += applyOpSpy().mock.calls.length - before;
  };

  ed = mountConversation({
    agent: "julian",
    doc: client.doc,
    editorHost,
    railEl,
    onOpen: (handle) => {
      activeHandle = handle;
      recomputeMentionSeats();
    },
    onRepaint: paintPane,
  });

  return {
    ed,
    client,
    composer,
    editorHost,
    railEl,
    paneEl,
    setActiveHandle: (h: string | null) => { activeHandle = h; },
    repaint: paintPane,
    getReplayOpsDuringPaint: () => replayOpsDuringPaint,
    resetReplayCounter: () => { replayOpsDuringPaint = 0; },
  };
};

afterEach(() => {
  vi.restoreAllMocks();
});

test("the paint seam replays zero history ops when the open thread is unchanged, even with hundreds of txns", () => {
  vi.spyOn(model, "applyOp");
  const { base, files, handle } = corpusWithManyTxns(150);
  const seed = doc(marker(pid("julian", 0), "paragraph"), text(pid("julian", 1), PROSE));
  void base;

  const { ed, editorHost, railEl, paneEl, composer, setActiveHandle, repaint, getReplayOpsDuringPaint, resetReplayCounter } = mountLikeMain(
    seed,
    files,
  );

  try {
    applyOpSpy().mockClear();
    resetReplayCounter();
    const replayBefore = getReplayOpsDuringPaint();

    // Open the Study pane (same effect as a rail click: composer bound to a thread).
    setActiveHandle(handle);
    repaint();
    expect(getReplayOpsDuringPaint() - replayBefore, "opening the pane must not replay history").toBe(0);

    applyOpSpy().mockClear();
    resetReplayCounter();

    // A doc-change repaint with the SAME open thread — exactly what every body keypress
    // triggers through boot.ts's single `editor.subscribe` → `onRepaint` → `paintPane`.
    repaint();

    expect(getReplayOpsDuringPaint(), "paintPane must not replay the txn log when the thread is unchanged").toBe(0);
    expect(composer.el.querySelector("textarea")?.value ?? "", "composer draft untouched by a body repaint").toBe("");
  } finally {
    ed.destroy();
    editorHost.remove();
    railEl.remove();
    paneEl.remove();
    composer.el.remove();
  }
});
