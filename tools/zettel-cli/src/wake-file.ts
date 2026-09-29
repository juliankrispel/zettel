// THE WAKE FILE, lifted verbatim from `wake-context.ts` (board row 180) so that it outlives that
// module. `answer` accepts a wake FILE — a documented argument of a surviving verb, named by the
// butler's own `mention` event — and this is how the file names its conversation. What no longer
// exists is a CLI verb that prints one.
//
// Task 3 inlined the THREAD half of this into `serve-verb.ts` as `threadTouched`, for a caller
// that is handed an already-decrypted view and wants only the thread. The two therefore share the
// thread walk (and a verbatim copy of `positionLike`) while differing in their inputs: this one
// opens the file itself, re-reads a `tv: 2` envelope through `viewsOf`, and also finds the reply
// marker. Noted rather than merged: this is a relocation, not a refactor.

import { defaultKeysRoot } from "./keystore.ts";
import { viewsOf } from "./epoch-keys.ts";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { serializePositionId, type Doc, type PositionId } from "@zettel/model";
import { readThreads } from "@zettel/marginalia";

export interface WakeContext {
  readonly thread: string | null;
  readonly reply: string | null;
}

const positionLike = (v: unknown): v is PositionId =>
  v !== null && typeof v === "object" &&
  typeof (v as Partial<PositionId>).agent === "string" &&
  typeof (v as Partial<PositionId>).counter === "number";

export const wakeContextFromFile = (dir: string, file: string, doc: Doc, viewJson?: string): WakeContext => {
  const threads = new Set(readThreads(doc, { showDeleted: true }).map((thread) => thread.handle));
  let thread: string | null = null;
  let reply: string | null = null;
  try {
    const raw = viewJson ?? readFileSync(join(dir, "txns", file), "utf8");
    const parsed = JSON.parse(raw);
    const env = parsed?.tv === 2
      ? JSON.parse(viewsOf(dir, defaultKeysRoot())?.txns.find((t) => t.name === file)?.json ?? "null")
      : parsed;
    for (const op of Array.isArray(env?.ops) ? env.ops : []) {
      const path = Array.isArray(op?.path) ? op.path : [];
      const islandId = path[0]?.islandId;
      if (thread === null && positionLike(islandId)) {
        const candidate = serializePositionId(islandId);
        if (threads.has(candidate)) thread = candidate;
      }
      const content = Array.isArray(op?.insert?.content) ? op.insert.content : [];
      for (const run of content) {
        if (reply === null && run?.kind === "marker" && run.markerType === "reply" && positionLike(run.id)) {
          reply = serializePositionId(run.id);
        }
      }
    }
  } catch {
    return { thread: null, reply: null };
  }
  return { thread, reply };
};
