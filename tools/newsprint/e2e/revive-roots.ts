// Spawned by surface.e2e.ts's recovery gates: `serveRoots` on a CHOSEN port, so a page whose
// server was killed reconnects to a different PROCESS at the same ADDRESS. `zettel serve`
// deliberately cannot do this — it binds `127.0.0.1:0` (the OS chooses, the discovery note
// records) — and the gates' subject is the PAGE's recovery, not any launcher. No `staticDir`:
// the tab is already open, and a records-only relay is exactly what it reconnects to.
import { serveRoots } from "../../butler/src/serve.ts";

const [root, port] = process.argv.slice(2);
if (root === undefined || port === undefined || !Number.isInteger(Number(port))) {
  console.error("usage: revive-roots <root> <port>");
  process.exit(1);
}
serveRoots(() => ({ kind: "ok", roots: [root] })).listen(Number(port), "127.0.0.1");
