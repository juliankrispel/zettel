// Extract the acting agent from argv without disturbing positional order. `--agent <id>` and
// `--agent=<id>` are both accepted; env `ZETTEL_AGENT` is the fallback, then the default. The
// agent flows into meta.agent, the id allocator, and the txn filename (client-core.ts), so this
// one choke point governs attribution for every verb (reactions keyed by agent, links `agent:counter`).
export const readAgent = (
  argv: readonly string[],
  fallback = process.env["ZETTEL_AGENT"] ?? "advisor/cli",
): { agent: string; rest: string[] } => {
  const rest: string[] = [];
  let agent = fallback;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a === "--agent") { agent = argv[++i] ?? agent; continue; }
    if (a.startsWith("--agent=")) { agent = a.slice("--agent=".length); continue; }
    rest.push(a);
  }
  return { agent, rest };
};
