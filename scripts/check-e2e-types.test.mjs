import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

test("e2e ratchet rejects new errors, compiler failures and baseline growth", () => {
  const repo = realpathSync(mkdtempSync(join(tmpdir(), "e2e-typecheck-gate-")));
  try {
    mkdirSync(join(repo, "scripts"));
    mkdirSync(join(repo, "tools/newsprint/e2e"), { recursive: true });
    mkdirSync(join(repo, "bin"));
    const script = join(repo, "scripts/check-e2e-types.mjs");
    const baseline = join(repo, "tools/newsprint/e2e/typecheck-baseline.json");
    copyFileSync(new URL("./check-e2e-types.mjs", import.meta.url), script);
    writeFileSync(baseline, JSON.stringify({ entries: [] }));
    // Only the compiler is a stand-in: exercise the real executable gate and exit status.
    writeFileSync(join(repo, "bin/npx"), `#!/usr/bin/env node
process.stdout.write(process.env.TSC_OUTPUT ?? "");
process.exit(Number(process.env.TSC_STATUS ?? 0));
`, { mode: 0o755 });
    const run = (output = "", status = 0) => spawnSync(process.execPath, [script], {
      encoding: "utf8",
      env: { ...process.env, PATH: `${join(repo, "bin")}:${process.env.PATH}`, TSC_OUTPUT: output, TSC_STATUS: String(status) },
    });
    assert.equal(run().status, 0);
    const diagnostic = 'tools/newsprint/e2e/new-scene.ts(1,20): error TS2322: Type \'"julian"\' is not assignable to type \'SeatBirth\'.\n';
    const fresh = run(diagnostic, 1);
    assert.equal(fresh.status, 1);
    assert.match(fresh.stdout, /1 new error\(s\), 1 total/);
    assert.match(fresh.stdout, /new-scene\.ts\(1,20\): error TS2322/);
    const config = run("error TS18003: No inputs were found.\n", 1);
    assert.equal(config.status, 1);
    assert.match(config.stdout, /error TS18003/);
    // A global diagnostic must still fail alongside a located diagnostic.
    assert.match(run(`${diagnostic}error TS18003: No inputs.\n`, 1).stdout, /2 new error\(s\), 2 total/);
    const crash = run("compiler crashed\n", 2);
    assert.equal(crash.status, 1);
    assert.match(crash.stdout, /treated as a failure, not zero errors/);
    writeFileSync(baseline, JSON.stringify({ entries: [{ file: "new-scene.ts", line: 1, code: "TS2322", note: "test growth" }] }));
    const growth = run();
    assert.equal(growth.status, 1);
    assert.match(growth.stdout, /baseline grew to 1 error\(s\), maximum 0/);
  } finally {
    rmSync(repo, { recursive: true, force: true });
  }
});
