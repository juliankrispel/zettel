import { buildWeb } from "./build.mjs";
import { createNewsprintServer } from "./static-server.ts";

// Bundle once, then static-serve web/ + the committed chrome.html (the design template the
// browser fills from the record). Point the page at a butler with ?butler=... &agent=...
await buildWeb();

const PORT = Number(process.env.PORT ?? 5174);
const server = createNewsprintServer("web", process.env.ZETTEL_ASSET_DIR);
// Same two properties the bundled server has (tools/zettel-cli/src/newsprint-server.ts): a bind
// failure is a sentence rather than a stack, and the host is bound EXPLICITLY to the one the URL
// below names — a wildcard bind can succeed while another process owns 127.0.0.1:<port>, which
// makes the printed address a claim about somebody else's software. NARROW ON PURPOSE
// (2026-07-30, accepted): no longer reachable from another machine; that wants an explicit
// `--host` if it is ever wanted, not a silent revert to `listen(PORT)`.
server.on("error", (err) => {
  console.error(
    err.code === "EADDRINUSE"
      ? `newsprint: port ${PORT} is already in use — the editor surface is not serving`
      : `newsprint: could not listen on port ${PORT}: ${err.message}`,
  );
  process.exit(1);
});
server.listen(PORT, "127.0.0.1", () => console.log(`newsprint surface on http://127.0.0.1:${server.address().port}  (default butler http://127.0.0.1:4321)`));
