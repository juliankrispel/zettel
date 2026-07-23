// Strict canonical JSON — a standalone re-implementation of @zettel/model's
// canonical-json.ts, kept byte-for-byte compatible with ADR 015's rules so the
// importer's output is a canonical fixpoint the model round-trips unchanged:
//   1. object keys emitted in ascending UTF-16 code-unit order (JS default sort)
//   2. arrays preserve order
//   4. finite numbers via ECMAScript Number->String; NaN/Infinity rejected
//   5. only null|boolean|string|finite-number|plain-object|array emittable;
//      undefined/functions/symbols/non-plain objects rejected (no lossy record).
export const canonicalJson = (value: unknown): string => {
  const out: string[] = [];
  write(value, out);
  return out.join("");
};

const write = (v: unknown, out: string[]): void => {
  if (v === null) return void out.push("null");
  const t = typeof v;
  if (t === "string") return void out.push(JSON.stringify(v));
  if (t === "boolean") return void out.push(v ? "true" : "false");
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number ${String(v)}`);
    return void out.push(String(v));
  }
  if (Array.isArray(v)) {
    out.push("[");
    for (let i = 0; i < v.length; i++) {
      if (i) out.push(",");
      write(v[i], out);
    }
    out.push("]");
    return;
  }
  if (t === "object") {
    const proto = Object.getPrototypeOf(v);
    if (proto !== Object.prototype && proto !== null)
      throw new Error(`canonicalJson: non-plain object (${(v as { constructor?: { name?: string } }).constructor?.name ?? "?"})`);
    const keys = Object.keys(v as object).sort(); // UTF-16 code-unit order (ADR 015 rule 1)
    out.push("{");
    let first = true;
    for (const k of keys) {
      const val = (v as Record<string, unknown>)[k];
      if (val === undefined) throw new Error(`canonicalJson: undefined value at key ${JSON.stringify(k)}`);
      if (!first) out.push(",");
      first = false;
      out.push(JSON.stringify(k), ":");
      write(val, out);
    }
    out.push("}");
    return;
  }
  throw new Error(`canonicalJson: non-JSON-plain value of type ${t}`); // undefined, function, symbol, bigint
};
