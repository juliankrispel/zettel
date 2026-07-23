// Strict canonical JSON. Sorted object keys (UTF-16 code-unit = JS default sort), arrays preserve order,
// finite numbers via ECMAScript Number->String, and a THROW on any non-JSON-plain value so a lossy record
// is impossible by construction (ADR 015 rule 5). This is the format's engine — DOM-free, no deps.
export const canonicalJson = (value: unknown): string => {
  const out: string[] = [];
  write(value, out);
  return out.join("");
};

const write = (v: unknown, out: string[]): void => {
  if (v === null) { out.push("null"); return; }
  const t = typeof v;
  if (t === "string") { out.push(JSON.stringify(v)); return; }
  if (t === "boolean") { out.push(v ? "true" : "false"); return; }
  if (t === "number") {
    if (!Number.isFinite(v)) throw new Error(`canonicalJson: non-finite number ${String(v)}`);
    out.push(String(v)); // finite Number::toString === JSON number production
    return;
  }
  if (Array.isArray(v)) {
    out.push("[");
    for (let i = 0; i < v.length; i++) { if (i) out.push(","); write(v[i], out); }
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
      if (!first) out.push(","); first = false;
      out.push(JSON.stringify(k), ":"); write(val, out);
    }
    out.push("}");
    return;
  }
  throw new Error(`canonicalJson: non-JSON-plain value of type ${t}`); // undefined, function, symbol, bigint
};
