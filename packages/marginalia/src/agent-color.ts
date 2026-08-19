// Colour IS the agent, everywhere (treatment A): the panel meta, the roster, mention chips, and
// — later — showDeleted. Known collaborators use the mockup palette; anyone else gets a stable,
// readable hue from a hash of their id (HSL at fixed S/L so every colour sits in the parchment's
// ink register).
//
// This lives in the package, not in tools/, because `blockToHtml` (reply-render.ts) colours
// mention chips and a package may never import from tools/ — the same boundary that keeps
// markdown parsing on the tools side of buildReplyRich. The original tools-level implementation
// was retired with the bespoke homepage surface; this package is now the sole source.
const KNOWN = new Map<string, string>([["julian", "#7a5a2e"], ["claude-cowork", "#4a6a5a"]]);

const hslToHex = (h: number, s: number, l: number): string => {
  const a = s * Math.min(l, 1 - l);
  const f = (n: number): string => {
    const k = (n + h / 30) % 12;
    const c = l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * c).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};

export const agentColor = (agent: string): string => {
  const known = KNOWN.get(agent);
  if (known) return known;
  let hash = 0;
  for (let i = 0; i < agent.length; i++) hash = (hash * 31 + agent.charCodeAt(i)) | 0;
  return hslToHex(Math.abs(hash) % 360, 0.32, 0.38);
};
