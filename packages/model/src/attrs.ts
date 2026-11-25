export type Attrs = Readonly<Record<string, unknown>>;
export const EMPTY_ATTRS: Attrs = Object.freeze({});
export const attrsEqual = (a: Attrs, b: Attrs): boolean => {
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every((k) => Object.is(a[k], b[k]));
};
