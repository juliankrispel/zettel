import type { Doc } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";
import { bodyReadings } from "./reading.ts";

export type FindResult =
  | {
      readonly handle: string;
      readonly kind: "block";
      readonly snippet: string;
      readonly blockType: string;
    }
  | {
      readonly handle: string;
      readonly kind: "thread";
      readonly snippet: string;
    };

const foldWhitespace = (value: string): string => value.replace(/\s+/gu, " ").trim();

const snippetAround = (value: string, query: string, limit = 160): string => {
  const text = foldWhitespace(value);
  if (text.length <= limit) return text;
  const at = text.toLocaleLowerCase().indexOf(query.toLocaleLowerCase());
  const centre = at < 0 ? 0 : at + Math.floor(query.length / 2);
  const start = Math.max(0, Math.min(text.length - limit, centre - Math.floor(limit / 2)));
  const end = Math.min(text.length, start + limit);
  return `${start > 0 ? "…" : ""}${text.slice(start, end)}${end < text.length ? "…" : ""}`;
};

export const findReadings = (doc: Doc, rawQuery: string): readonly FindResult[] => {
  const query = foldWhitespace(rawQuery);
  if (query.length === 0) throw new Error("find: the query is empty; name the prose you want to find");
  const needle = query.toLocaleLowerCase();
  const results: FindResult[] = [];

  for (const block of bodyReadings(doc)) {
    const searchable = foldWhitespace(block.text);
    if (!searchable.toLocaleLowerCase().includes(needle)) continue;
    results.push({
      handle: block.handle,
      kind: "block",
      snippet: snippetAround(searchable, query),
      blockType: block.blockType,
    });
  }

  for (const thread of readThreads(doc)) {
    const reply = thread.replies.find((candidate) =>
      foldWhitespace(candidate.text).toLocaleLowerCase().includes(needle));
    if (reply === undefined) continue;
    results.push({
      handle: `thread=${thread.handle}`,
      kind: "thread",
      snippet: snippetAround(`${reply.author}: ${reply.text}`, query),
    });
  }

  return results;
};

export const renderFindText = (results: readonly FindResult[]): string =>
  results.map((result) => `${result.handle}\t${result.kind}\t${result.snippet}`).join("\n");

export const renderFindJson = (results: readonly FindResult[]): string =>
  results.map((result) => JSON.stringify(result)).join("\n");
