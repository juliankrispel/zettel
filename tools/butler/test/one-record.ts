import { after } from "node:test";

import { tmpDirMaker } from "../../../scripts/test-tmp-dir.ts";import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdirSync, mkdtempSync, realpathSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { tmpdir } from "node:os";
import { serveRoots } from "../src/serve.ts";

/** Every temp dir this file makes, removed when the file finishes. */
const tmpHere = tmpDirMaker(after);

// createButler's test seat, re-hosted: one record, served by the SAME serveRoots that owns
// production. The shelf finds a record when it is named `*.zettel` and holds a base.json
// (shelf.ts:19), so fixtures move from bare temp dirs to a root holding one `.zettel` dir;
// the base URL keeps the shape createButler used to give — `http://127.0.0.1:<port>/<name>`.

/** A `<root>/<name>.zettel` directory with `txns/`. The caller writes base.json as the test needs. */
export const recordDir = (name = "rec"): string => {
  const root = realpathSync(tmpHere("one-record-"));
  const dir = join(root, `${name}.zettel`);
  mkdirSync(join(dir, "txns"), { recursive: true });
  return dir;
};

/**
 * serveRoots over the record's parent root; addresses the record exactly as createButler did.
 *
 * `port` is 0 (the OS chooses) except for restart-shaped tests, which must come back to the SAME
 * address so an already-connected client's reconnect is the thing under test.
 */
export const serveOne = async (
  docDir: string,
  opts: Parameters<typeof serveRoots>[1] = {},
  port = 0,
): Promise<{ server: Server; base: string; stop: () => Promise<void> }> => {
  const server = serveRoots(() => ({ kind: "ok", roots: [dirname(docDir)] }), opts);
  await new Promise<void>((r) => server.listen(port, "127.0.0.1", () => r()));
  const bound = (server.address() as AddressInfo).port;
  return {
    server,
    base: `http://127.0.0.1:${bound}/${basename(docDir, ".zettel")}`,
    stop: () => new Promise<void>((r) => { server.closeAllConnections?.(); server.close(() => r()); }),
  };
};
