import type { MastheadAttribution } from "./attribution.ts";

export const MastheadAttributionView = ({ masthead, revised }: {
  readonly masthead: MastheadAttribution;
  readonly revised: string;
}) => {
  const seats = masthead.seats.length === 0
    ? [{ seat: "no live hands", agentShaped: false }]
    : masthead.seats;
  return <>
    {seats.map((seat, index) => <span key={seat.seat}>
      {index > 0 ? ", " : ""}
      {seat.agentShaped
        ? <em className="zattrib-seat">{seat.seat}</em>
        : <span className="zattrib-seat">{seat.seat}</span>}
    </span>)}
    {` · revised ${revised}`}
  </>;
};
