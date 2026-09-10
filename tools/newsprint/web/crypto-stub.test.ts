import { expect, test } from "vitest";
import * as esbuild from "esbuild";
import { fileURLToPath } from "node:url";
import { runInNewContext } from "node:vm";

test("the newsprint bundle resolves every node:crypto name the collaboration barrel imports", async () => {
  const stub = fileURLToPath(new URL("./crypto-stub.ts", import.meta.url));
  const entry = fileURLToPath(new URL("../../../packages/collaboration/src/index.ts", import.meta.url));
  const result = await esbuild.build({
    entryPoints: [entry], bundle: true, write: false, platform: "browser", format: "iife", logLevel: "silent",
    alias: { "node:crypto": stub },
  });
  expect(result.errors).toEqual([]);
  expect(() => runInNewContext(result.outputFiles[0]!.text)).not.toThrow();
});

test("every stub export throws rather than computing", async () => {
  const stub = await import("./crypto-stub.ts");
  for (const [name, fn] of Object.entries(stub)) {
    expect(typeof fn, name).toBe("function");
    expect(() => (fn as (...a: unknown[]) => unknown)(), name).toThrow(/host's job/);
  }
});
