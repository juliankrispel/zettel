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
      readonly kind: "reply";
      readonly snippet: string;
    }
  // HISTORICAL as of 2026-08-11 (board row 37): nothing produces this arm any more. Conversation
  // matches are emitted as `reply` rows, which carry the handle of the beat that actually
  // matched. The arm is KEPT so a consumer switching on `kind` still typechecks — an arm that
  // produces nothing is a smaller sin than an arm that changed meaning — but do not build
  // against it: no `find` invocation will ever hand you one. Its removal is a separate,
  // announced change.
  | {
      readonly handle: string;
      readonly kind: "thread";
      readonly snippet: string;
    };

const foldWhitespace = (value: string): string => value.replace(/\s+/gu, " ").trim();

export const snippetAround = (value: string, query: string, limit = 160): string => {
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
    // .filter, not .find: ONE ROW PER MATCHING BEAT. The old .find() collapsed every match in a
    // thread to one row showing the OLDEST, under a thread= handle that named neither — and
    // multi-beat replies (51a4b57) turned that from a corner case into the routine one.
    for (const reply of thread.replies) {
      if (!foldWhitespace(reply.text).toLocaleLowerCase().includes(needle)) continue;
      results.push({
        handle: `reply=${reply.handle}`,
        kind: "reply",
        snippet: snippetAround(`${reply.author}: ${reply.text}`, query),
      });
    }
  }

  return results;
};

export const renderFindText = (results: readonly FindResult[]): string =>
  results.map((result) => `${result.handle}\t${result.kind}\t${result.snippet}`).join("\n");

export const renderFindJson = (results: readonly FindResult[]): string =>
  results.map((result) => JSON.stringify(result)).join("\n");
