import type { ReactionSummary } from "@zettel/island-comment";
import { useState } from "preact/hooks";

export const PICKER = ["👍", "🎉", "❤️", "👀", "🙏", "🚀"] as const;

/** `value` is the state to move TO: true adds the reaction, false retracts it. */
export type OnReact = (target: string, emoji: string, value: boolean) => void;

export interface ReactionRowProps {
  readonly agent: string;
  readonly target: string;
  readonly summaries: readonly ReactionSummary[];
  readonly onReact: OnReact;
}

/** Preact owns the reaction tray's structure and its local open/closed state. */
export const ReactionRowContents = ({ agent, target, summaries, onReact }: ReactionRowProps) => {
  const [trayOpen, setTrayOpen] = useState(false);
  const toggle = (emoji: string): void => {
    const present = summaries.find((summary) => summary.emoji === emoji)
      ?.agents.includes(agent) ?? false;
    onReact(target, emoji, !present);
  };
  const stop = (event: MouseEvent): void => event.stopPropagation();

  return <>
    {summaries.map((summary) => {
      const mine = summary.agents.includes(agent);
      return <button
        type="button"
        className={`chip${mine ? " mine" : ""}`}
        title={summary.agents.join(", ")}
        key={summary.emoji}
        onClick={(event) => {
          stop(event);
          onReact(target, summary.emoji, !mine);
        }}
      >
        {summary.emoji} {summary.count}
      </button>;
    })}
    <span className="rx-add">
      <button
        type="button"
        className="chip ghost"
        aria-label="add a reaction"
        onClick={(event) => {
          stop(event);
          setTrayOpen((open) => !open);
        }}
      >＋</button>
      <span className="rx-tray" hidden={!trayOpen}>
        {PICKER.map((emoji) => <button
          type="button"
          className="chip"
          key={emoji}
          onClick={(event) => {
            stop(event);
            toggle(emoji);
          }}
        >{emoji}</button>)}
      </span>
    </span>
  </>;
};

export const ReactionRow = (props: ReactionRowProps) =>
  <div className="rx-row"><ReactionRowContents {...props} /></div>;
