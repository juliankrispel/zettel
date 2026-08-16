// `revise --batch`'s own input shape. PURE SHAPE VALIDATION ONLY -- no record access, no reading,
// no doc. Everything that needs the record (resolving `block`/`old`/`at` against a live document)
// happens in index.ts's `cmdBatchRevise`, against the ONE reading the batch call takes -- this
// module never sees it, so it cannot be tempted to mint a second one.
//
// A batch entry carries no `op` field (task-8-brief.md): every entry is the same act -- replace
// `old` with `new` -- so there is nothing to discriminate on. It also carries no per-entry
// `reading`: the whole point of a batch is ONE snapshot for every entry (structured-writes.ts's
// `bodyReadings` memo lives on `doc.store` + `doc.markOps`, so N entries resolved against one
// frozen `reading.doc` share it; a fresh reading per entry would miss it and cost a
// whole-document reading each time).
export interface BatchEntry {
  readonly block?: string;
  readonly old?: string;
  readonly at?: string;
  readonly new: string;
  readonly expect?: string;
}

export const parseBatch = (json: string): readonly BatchEntry[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch (err) {
    throw new Error(`zettel revise --batch: could not parse JSON — ${(err as Error).message}. Nothing was written.`);
  }
  if (!Array.isArray(parsed)) {
    throw new Error("zettel revise --batch: expected a JSON array of entries. Nothing was written.");
  }
  if (parsed.length === 0) {
    throw new Error("zettel revise --batch: no entries. Nothing was written.");
  }

  return parsed.map((raw, index) => {
    const n = index + 1;
    const fail = (msg: string): never => {
      throw new Error(`entry ${n} ${msg}. Nothing was written.`);
    };
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      return fail("must be an object");
    }
    const o = raw as Record<string, unknown>;
    const str = (field: string): string | undefined => {
      const v = o[field];
      if (v === undefined) return undefined;
      if (typeof v !== "string") return fail(`has a non-string '${field}'`);
      return v;
    };

    const block = str("block");
    const old = str("old");
    const at = str("at");
    const expect = str("expect");
    const newRaw = o["new"];
    if (typeof newRaw !== "string") fail("needs 'new', a string");
    const newText = newRaw as string;

    // EXACTLY ONE ADDRESSING FORM. `{block, old}` (quoted, matched against the shared reading)
    // or `{at}` (a span token, self-addressing) -- never neither, never both. Two present-but-
    // incomplete quoted fields (`block` with no `old`, or vice versa) also refuse below, rather
    // than silently resolving against half an address.
    const hasAt = at !== undefined;
    const hasQuoted = block !== undefined || old !== undefined;
    if (hasAt === hasQuoted) {
      fail("choose exactly one of {block, old} or {at}");
    }
    if (hasQuoted && (block === undefined || old === undefined)) {
      fail("the quoted form needs both 'block' and 'old'");
    }
    if (hasQuoted && expect !== undefined) {
      fail("'expect' belongs to the 'at' form, not 'block'/'old'");
    }

    return {
      ...(block !== undefined ? { block } : {}),
      ...(old !== undefined ? { old } : {}),
      ...(at !== undefined ? { at } : {}),
      new: newText,
      ...(expect !== undefined ? { expect } : {}),
    };
  });
};
