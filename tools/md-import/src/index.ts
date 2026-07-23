#!/usr/bin/env node
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { importMarkdown } from "./import.ts";

// CLI: md-import <file.md> [--agent <id>] [--out <path>]
//   default agent: import/md   (attribution honesty — the record never claims a human typed the corpus)
//   no --out => stdout;  --out <path> => write canonical JSON there (e.g. .zettel/base.json)
const args = process.argv.slice(2);
let file: string | undefined;
let agent = "import/md";
let out: string | undefined;

for (let i = 0; i < args.length; i++) {
  const a = args[i]!;
  if (a === "--agent") agent = args[++i] ?? "";
  else if (a === "--out") out = args[++i] ?? "";
  else if (a === "-h" || a === "--help") {
    console.error("usage: md-import <file.md> [--agent <id>] [--out <path>]");
    process.exit(0);
  } else if (a.startsWith("-")) {
    console.error(`md-import: unknown flag ${JSON.stringify(a)}`);
    process.exit(1);
  } else if (file === undefined) file = a;
  else {
    console.error(`md-import: unexpected extra argument ${JSON.stringify(a)}`);
    process.exit(1);
  }
}

if (file === undefined) {
  console.error("md-import: missing <file.md>");
  process.exit(1);
}
if (agent.length === 0) {
  console.error("md-import: --agent requires a non-empty id");
  process.exit(1);
}

let src: string;
try {
  src = readFileSync(file, "utf8");
} catch {
  console.error(`md-import: cannot read ${file}`);
  process.exit(1);
}

const json = importMarkdown(src, agent);
if (out === undefined || out === "") {
  process.stdout.write(json + "\n");
} else {
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, json);
  console.error(`md-import: wrote ${out}`);
}
