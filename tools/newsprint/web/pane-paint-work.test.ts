import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";

const code = readFileSync(resolve(process.cwd(), "tools/newsprint/web/main.ts"), "utf8")
  .replace(/\/\*[\s\S]*?\*\//g, "")
  .replace(/^\s*\/\/.*$/gm, "");
const bodyOf = (name: string): string =>
  new RegExp(`const ${name} = \\([^)]*\\): void => \\{[\\s\\S]*?\\n\\};`).exec(code)?.[0] ?? "";

describe("one document change paints thread chrome once", () => {
  test("the surface reaches pane buttons through the one chrome paint", () => {
    const paint = bodyOf("paintSurface");
    expect(paint).not.toBe("");
    expect(paint.match(/paintPaneChrome\(threads\)/g)).toHaveLength(1);
    expect(paint).not.toMatch(/paintPaneButtons\(\)/);
  });

  test("one pane-button paint performs one thread classification pass", () => {
    const paint = bodyOf("paintPaneButtons");
    expect(paint).not.toBe("");
    expect(paint.match(/classify\(doc\)/g)).toHaveLength(1);
    expect(paint).toMatch(/classified \?\? classify\(doc\)/);
    expect(paint).not.toMatch(/anchorSummaries\(/);
  });
});
