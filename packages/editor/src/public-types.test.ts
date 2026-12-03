// Every type a public signature of `@zettel/editor` names is one a host can import from it.
//
// TypeScript's own checker (its API, `typescript/unstable/sync`) reads `index.ts`. The signatures
// are each exported value's type (a function's parameters and result, a constant's type) and the
// `Editor` interface's members, read through unions, intersections, type arguments and anonymous
// object and function types. A NAMED type found there (an interface, type alias, class or enum
// declared in this repo) must be exported, and so must each named type ITS members name: one
// level, not all the way down (a `Doc`'s `RunStore` is named; the `RunStore`'s own chunks are not).
//
// What it does not see: a type reached only through a generic's constraint or default, an index
// signature's value, a conditional, mapped or indexed type the checker leaves unresolved, a type
// two named types away from a signature, and the members of an exported type no exported value
// or `Editor` member names.
import { test, expect } from "vitest";
import { API, ObjectFlags, SignatureKind, SymbolFlags, type Symbol, type Type } from "typescript/unstable/sync";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const PACKAGES = resolve(HERE, "../..");

test("every type a public signature names is exported from @zettel/editor", () => {
  const api = new API({ cwd: PACKAGES });
  try {
    const config = resolve(HERE, "../tsconfig.json");
    const { checker, program } = api.updateSnapshot({ openProjects: [config] }).getProject(config)!;
    const real = (s: Symbol): Symbol => s.flags & SymbolFlags.Alias ? checker.getAliasedSymbol(s) : s;
    const exports = checker.getExportsOfModule(checker.getSymbolAtLocation(program.getSourceFile(resolve(HERE, "index.ts"))!)!).map(real);
    const exported = new Set(exports.map((s) => s.id));
    expect(exports.length, "the walk read the index").toBeGreaterThan(100);

    const NAMED = SymbolFlags.Interface | SymbolFlags.TypeAlias | SymbolFlags.Class | SymbolFlags.Enum;
    // Declared in this repo's packages: the TypeScript and Node libraries live in node_modules.
    const ours = (s: Symbol): boolean => (s.flags & NAMED) !== 0 && s.declarations.every((d) => !d.path.includes("/node_modules/"));
    const missing = new Map<string, string>();
    const seen = new Set<string>();
    // `level` 0: a type an exported value's signature names; 1: one a level-0 type's members name.
    const walk = (type: Type | undefined, from: string, level: number): void => {
      if (type === undefined || seen.has(`${type.id}:${level}`)) return;
      seen.add(`${type.id}:${level}`);
      const objectFlags = type.isObjectType() ? type.objectFlags : 0;
      const named = type.getAliasSymbol() ?? (objectFlags & (ObjectFlags.Interface | ObjectFlags.Class | ObjectFlags.Reference) ? type.getSymbol() : undefined);
      if (named !== undefined && ours(named)) {
        if (!exported.has(named.id) && !missing.has(named.name)) missing.set(named.name, from);
        if (level === 0) members(type, named.name, 1);
        return;
      }
      for (const arg of type.getAliasTypeArguments()) walk(arg, from, level);
      if (type.isUnionType() || type.isIntersectionType()) for (const t of type.getTypes()) walk(t, from, level);
      if (type.isTypeReference()) for (const t of checker.getTypeArguments(type)) walk(t, from, level);
      // Another library's named type (an Array, a Map, the DOM's) is read for its type arguments only.
      if (named === undefined && type.isObjectType()) members(type, from, level);
    };
    const members = (type: Type, from: string, level: number): void => {
      for (const kind of [SignatureKind.Call, SignatureKind.Construct]) {
        for (const sig of checker.getSignaturesOfType(type, kind)) {
          for (const p of sig.getParameters()) walk(checker.getTypeOfSymbol(p), from, level);
          walk(checker.getReturnTypeOfSignature(sig), from, level);
        }
      }
      for (const p of checker.getPropertiesOfType(type)) walk(checker.getTypeOfSymbol(p), from, level);
    };
    for (const s of exports) {
      if (s.flags & SymbolFlags.Value) walk(checker.getTypeOfSymbol(s), s.name, 0);
      // The editor's members are signatures a host calls, as an exported function's are.
      if (s.name === "Editor") members(checker.getDeclaredTypeOfSymbol(s), s.name, 0);
    }
    expect([...missing].map(([name, from]) => `${name} (named by ${from})`).sort()).toEqual([]);
  } finally {
    api.close();
  }
});
