// agentColor moved down into @zettel/marginalia (the package renders mention chips and may not
// import from tools/). This file stays as the tools-side name so every existing call-site —
// panel.ts, presence.ts, and their tests — keeps its import path unchanged.
export { agentColor } from "@zettel/marginalia";
