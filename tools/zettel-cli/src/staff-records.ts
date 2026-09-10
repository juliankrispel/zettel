import { classifyRecord, type RecordClass, type TxnFile } from "@zettel/collaboration";
import { readDir } from "./doc-io.ts";
import { landedStateOf } from "./landed-state.ts";

export type StaffRecord =
  | { readonly name: string; readonly signed: false }
  | {
      readonly name: string;
      readonly signed: true;
      readonly founder: string;
      readonly regime?: "sealed" | "clear";
      readonly granted: readonly string[];
      readonly revoked: readonly string[];
    }
  | { readonly name: string; readonly signed: true; readonly error: string };

type StaffIdentity =
  | { readonly signed: false }
  | {
      readonly signed: true;
      readonly founder: string;
      readonly regime?: "sealed" | "clear";
      readonly granted: readonly string[];
      readonly revoked: readonly string[];
    }
  | { readonly signed: true; readonly error: string };

const identityFor = (cls: RecordClass): StaffIdentity => {
  if (cls.kind === "unsigned") return { signed: false };
  if (cls.kind === "malformed-signed") return { signed: true, error: cls.reason };
  return {
    signed: true,
    founder: cls.founder,
    ...(cls.regime === "sealed" ? { regime: cls.regime } : {}),
    granted: [...cls.authorized.keys()].sort(),
    revoked: [...cls.revoked.keys()].sort(),
  };
};

/** One process-local identity fold per landed record state; nothing is persisted. */
export const createStaffRecordReader = (deps: {
  readonly classify?: (txns: readonly TxnFile[]) => RecordClass;
} = {}) => {
  const classify = deps.classify ?? classifyRecord;
  const cache = new Map<string, { readonly landed: number; readonly identity: StaffIdentity }>();
  return (docs: readonly { readonly name: string; readonly path: string }[]): readonly StaffRecord[] => {
    const onShelf = new Set(docs.map((doc) => doc.path));
    for (const path of cache.keys()) if (!onShelf.has(path)) cache.delete(path);
    return docs.map(({ name, path }) => {
      const landed = landedStateOf(path);
      const hit = cache.get(path);
      if (hit !== undefined && hit.landed === landed) return { name, ...hit.identity };
      const identity = identityFor(classify(readDir(path).txns));
      cache.set(path, { landed, identity });
      return { name, ...identity };
    });
  };
};
