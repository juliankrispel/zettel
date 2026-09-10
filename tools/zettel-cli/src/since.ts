import type { Thread } from "@zettel/marginalia";
import { readThreads } from "@zettel/marginalia";
import { type TxnFile } from "@zettel/collaboration";
import { txnFromJson } from "@zettel/collaboration";
import { replayRecord, type ReadOpts } from "./read-record.ts";
import {
  bodyReadings, renderBody, renderThread,
  type BlockReading,
} from "./reading.ts";

export interface SinceReading {
  readonly since: number;
  readonly through: number;
  readonly changedBlocks: readonly BlockReading[];
  readonly removedBlocks: readonly BlockReading[];
  readonly changedThreads: readonly Thread[];
  readonly removedThreads: readonly Thread[];
}

const blockValue = (block: BlockReading): string => JSON.stringify({
  blockType: block.blockType,
  text: block.text,
  rendered: block.rendered,
  author: block.author,
});

const threadValue = (thread: Thread): string => renderThread(thread);

/**
 * `dir` is what a sealed record's refusal names (spec §8.2) and `keysRoot` is what unseals it.
 * Both optional because the before-image is replayed from bytes the caller already holds, and a
 * caller working on a clear record (every test in this suite, every unsigned record) legitimately
 * has neither. A sealed record read without them refuses by name rather than reading ciphertext.
 */
export const readSince = (
  baseJson: string, txns: readonly TxnFile[], since: number,
  opts: ReadOpts & { readonly dir?: string } = {},
): SinceReading => {
  const valid: { readonly file: TxnFile; readonly seq: number }[] = [];
  for (const file of txns) {
    try { valid.push({ file, seq: txnFromJson(file.json).seq }); }
    catch { /* the replay below owns the visible quarantine warning */ }
  }
  const through = valid.reduce((highest, entry) => Math.max(highest, entry.seq), 0);
  const subject = opts.dir ?? "this record";
  const beforeDoc = replayRecord(baseJson, valid.filter((entry) => entry.seq <= since).map((entry) => entry.file), subject, opts).doc;
  const currentDoc = replayRecord(baseJson, txns, subject, opts).doc;
  const beforeBlocks = bodyReadings(beforeDoc);
  const currentBlocks = bodyReadings(currentDoc);
  const oldBlocks = new Map(beforeBlocks.map((block) => [block.handle, block]));
  const newBlocks = new Map(currentBlocks.map((block) => [block.handle, block]));

  const beforeThreads = readThreads(beforeDoc);
  const currentThreads = readThreads(currentDoc);
  const oldThreads = new Map(beforeThreads.map((thread) => [thread.handle, thread]));
  const newThreads = new Map(currentThreads.map((thread) => [thread.handle, thread]));

  return {
    since,
    through,
    changedBlocks: currentBlocks.filter((block) => {
      const old = oldBlocks.get(block.handle);
      return old === undefined || blockValue(old) !== blockValue(block);
    }),
    removedBlocks: beforeBlocks.filter((block) => !newBlocks.has(block.handle)),
    changedThreads: currentThreads.filter((thread) => {
      const old = oldThreads.get(thread.handle);
      return old === undefined || threadValue(old) !== threadValue(thread);
    }),
    removedThreads: beforeThreads.filter((thread) => !newThreads.has(thread.handle)),
  };
};

const oneLine = (value: string): string => value.replace(/\s+/gu, " ").trim();

export const renderSince = (reading: SinceReading): string => {
  const lines: string[] = [`since=${reading.since} through=${reading.through}`];
  for (const block of reading.changedBlocks) lines.push(renderBody([block], { handles: true }));
  for (const thread of reading.changedThreads) lines.push(`changed thread=${thread.handle}\n${renderThread(thread)}`);
  for (const block of reading.removedBlocks) lines.push(`removed block ${block.handle}\t${oneLine(block.rendered)}`);
  for (const thread of reading.removedThreads) lines.push(`removed thread thread=${thread.handle}`);
  return lines.join("\n");
};
