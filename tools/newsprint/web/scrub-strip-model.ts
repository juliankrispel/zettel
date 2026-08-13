import { formatClaimedTime } from "./attribution.ts";

export interface SlipDetail {
  readonly agent: string;
  readonly kind: string;
  readonly claimedTime: number | undefined;
}

export interface StripHandlers {
  readonly onScrubTo: (count: number) => void;
  readonly onExit: () => void;
  readonly slipFor: (index: number) => SlipDetail;
}

export const slipTextFor = (kind: string, agent: string, claimedTime: number | undefined): string =>
  claimedTime === undefined
    ? `${agent} — ${kind}`
    : `${agent} — ${kind} — claimed ${formatClaimedTime(claimedTime).text}`;
