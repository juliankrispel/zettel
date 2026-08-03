import type { AddressInfo } from "node:net";
import { createNewsprintServer } from "../../newsprint/web/static-server.ts";
import { newsprintStaticDir } from "./paths.ts";

export { createNewsprintServer };

// Entrypoint for the packaged CLI. Source mode imports the same server from newsprint's
// serve.mjs, so `/assets/` cannot drift between the two execution modes again.
if (import.meta.url === `file://${process.argv[1]}`) {
  const port = Number(process.env["PORT"] ?? 5174);
  const server = createNewsprintServer(newsprintStaticDir(), process.env["ZETTEL_ASSET_DIR"]);
  server.on("error", (err: NodeJS.ErrnoException) => {
    console.error(
      err.code === "EADDRINUSE"
        ? `newsprint: port ${port} is already in use — the editor surface is not serving`
        : `newsprint: could not listen on port ${port}: ${err.message}`,
    );
    process.exit(1);
  });
  server.listen(port, "127.0.0.1", () => {
    const bound = (server.address() as AddressInfo).port;
    console.log(`newsprint surface on http://127.0.0.1:${bound}`);
  });
}
