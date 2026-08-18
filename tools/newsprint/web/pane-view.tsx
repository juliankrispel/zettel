import { agentColor, blocksToHtml } from "@zettel/marginalia";
import { useRef } from "preact/hooks";
import type { AgentWorkView } from "./agent-work.ts";
import { initialOf } from "./mention-menu.ts";
import { ReactionRow } from "./reactions-view.tsx";
import { ORPHAN_SENTENCE, type ThreadView } from "./threads.ts";
import type { RenderPaneOpts } from "./pane.ts";
import { Button } from "./ui.tsx";

export const TURN_EDIT_HOST_CLASS = "turn-edit-host";

type PaneIconName = "close" | "edit" | "locate" | "reopen" | "resolve" | "retract";

const iconPaths: Record<PaneIconName, readonly string[]> = {
  close: ["M18 6 6 18", "M6 6l12 12"],
  edit: ["M12 20h9", "M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z"],
  locate: ["M3 7V5a2 2 0 0 1 2-2h2", "M17 3h2a2 2 0 0 1 2 2v2", "M21 17v2a2 2 0 0 1-2 2h-2", "M7 21H5a2 2 0 0 1-2-2v-2", "M7 8h10", "M7 12h7", "M7 16h10"],
  reopen: ["M3 12a9 9 0 1 0 3-6.7", "M3 3v5h5"],
  resolve: ["M20 11.4v.6a8 8 0 1 1-4.7-7.3", "m8.8 11.8 2.3 2.3 7-7"],
  retract: ["M3 6h18", "M8 6V4h8v2", "M19 6l-1 14H6L5 6", "M10 11v5", "M14 11v5"],
};

const PaneIcon = ({ name }: { readonly name: PaneIconName }) =>
  <svg className="pane-control-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {iconPaths[name].map((d) => <path d={d} key={d} />)}
  </svg>;

let nextTooltipId = 0;

const IconButton = ({
  label,
  icon,
  className,
  disabled,
  onClick,
}: {
  readonly label: string;
  readonly icon: PaneIconName;
  readonly className: string;
  readonly disabled?: boolean;
  readonly onClick?: () => void;
}) => {
  const id = useRef(`pane-tooltip-${++nextTooltipId}`).current;
  return <span className="pane-tooltip-root">
    <button
      type="button"
      className={className}
      aria-label={label}
      aria-describedby={id}
      title={label}
      disabled={disabled}
      onClick={(event) => {
        event.stopPropagation();
        onClick?.();
      }}
    ><PaneIcon name={icon} /></button>
    <span id={id} className="pane-control-tooltip" role="tooltip">{label}</span>
  </span>;
};

/**
 * The thread's own controls, for the pane stack's header slot.
 *
 * Live workers, go-to-anchor, and resolve/reopen belong to the THREAD as opposed to the pane
 * showing it -- which is exactly why they belong in a slot rather than in a header of their own:
 * the header is one component, and a frame contributes to it.
 *
 * `Close thread` is NOT here. Leaving a thread is `back` now, and the stack draws that: a control
 * labelled "close" beside one labelled "close the pane", doing different things, is the two-closes
 * confusion this slot exists to end.
 */
export interface ThreadActionOpts {
  readonly onGoToAnchor?: (handle: string) => void;
  readonly onResolve: (handle: string) => void;
  readonly onReopen: (handle: string) => void;
  readonly onAgentWorkAction?: (seat: string) => void;
}

const respondingTooltip = (seat: string, detail: string): string =>
  `${seat} is responding to “${detail}”`;

const ThreadWorkers = ({ work, onAction }: {
  readonly work: AgentWorkView | null | undefined;
  readonly onAction?: (seat: string) => void;
}) => {
  if (work?.state !== "working") return null;
  return <>
    {work.seats.map((seat) => {
      const label = respondingTooltip(seat, work.detail);
      return <Button
        key={seat}
        type="button"
        className="pane-worker-avatar"
        style={{ "--agent-color": agentColor(seat) }}
        aria-label={`Steer ${seat}`}
        tooltip={label}
        onClick={() => onAction?.(seat)}
      >{initialOf(seat)}</Button>;
    })}
  </>;
};

export const PaneThreadActions = ({ view, work, opts }: {
  readonly view: ThreadView;
  readonly work?: AgentWorkView | null;
  /** NARROW on purpose: header controls receive only their own handlers, not the pane opts bag. */
  readonly opts: ThreadActionOpts;
}) => <>
  <ThreadWorkers work={work} onAction={opts.onAgentWorkAction} />
  <IconButton
    className="pane-locate"
    label={view.orphaned ? "Go to where the quoted text was removed" : "Go to quoted text"}
    icon="locate"
    disabled={opts.onGoToAnchor === undefined}
    onClick={opts.onGoToAnchor === undefined ? undefined : () => opts.onGoToAnchor?.(view.thread.handle)}
  />
  <IconButton
    className="pane-action"
    label={view.resolved ? "Reopen thread" : "Resolve thread"}
    icon={view.resolved ? "reopen" : "resolve"}
    onClick={() => view.resolved
      ? opts.onReopen(view.thread.handle)
      : opts.onResolve(view.thread.handle)}
  />
</>;

const workLabel = (state: AgentWorkView["state"]): string => {
  switch (state) {
    case "waiting": return "Waiting";
    case "working": return "Working now";
    case "needs-input": return "Needs you";
  }
};

const AgentWork = ({ work, onAction }: {
  readonly work: AgentWorkView;
  readonly onAction?: (seat: string) => void;
}) => {
  const actionSeats = work.seats.length > 0 ? work.seats : [""];
  return <section
    className={`pane-agent-work is-${work.state}`}
    data-state={work.state}
    aria-labelledby="pane-agent-work-title"
    aria-live={work.state === "working" ? "polite" : undefined}
  >
    <div className="pane-agent-work-state">{workLabel(work.state)}</div>
    <h3 id="pane-agent-work-title" className="pane-agent-work-title">{work.title}</h3>
    <p className="pane-agent-work-detail">{work.detail}</p>
    <div className="pane-agent-work-footer">
      <span className="pane-agent-work-next">{work.nextMove}</span>
      {onAction !== undefined && actionSeats.map((seat) => <button
        type="button"
        className="pane-agent-work-action"
        key={seat}
        onClick={() => onAction(seat)}
      >{work.seats.length > 1 ? `${work.action} ${seat}` : work.action}</button>)}
    </div>
  </section>;
};

export const PaneContextView = ({ view, opts }: {
  readonly view: ThreadView;
  readonly opts: RenderPaneOpts;
}) => <>
  {view.orphaned && <p className="pane-note">{ORPHAN_SENTENCE}</p>}
  {opts.agentWork != null && opts.agentWork.state !== "working" && (
    <AgentWork work={opts.agentWork} onAction={opts.onAgentWorkAction} />
  )}
</>;

type Reply = ThreadView["thread"]["replies"][number];

export const replyRevision = (reply: Reply): string =>
  JSON.stringify([reply.author, reply.blocks, reply.reactions]);

export const replyRenderKey = (reply: Reply, editingHandle?: string | null): string =>
  `${reply.handle}:${reply.handle === editingHandle ? "editing" : replyRevision(reply)}`;

const TextControl = ({ label, children, onClick }: {
  readonly label: string;
  readonly children: string;
  readonly onClick: () => void;
}) => <button
  type="button"
  className="turn-control"
  aria-label={label}
  title={label}
  onClick={(event) => {
    event.stopPropagation();
    onClick();
  }}
>{children}</button>;

const TurnView = ({ reply, opts, arriving }: {
  readonly reply: Reply;
  readonly opts: RenderPaneOpts;
  readonly arriving: boolean;
}) => {
  const editing = reply.handle === opts.editingHandle;
  return <div
    className={`turn${arriving ? " is-arriving" : ""}`}
    data-reply={reply.handle}
    data-rev={replyRevision(reply)}
    data-editing={editing ? "true" : undefined}
  >
    <div className="turn-byline">{reply.author}</div>
    {editing ? <>
      <div className={TURN_EDIT_HOST_CLASS} />
      <div className="turn-controls is-editing">
        <TextControl label="Save reply" onClick={() => opts.onSaveEdit?.(reply.handle)}>Save</TextControl>
        <TextControl label="Cancel edit" onClick={() => opts.onCancelEdit?.()}>Cancel</TextControl>
      </div>
    </> : <>
      <div className="turn-bodies" dangerouslySetInnerHTML={{ __html: blocksToHtml(reply.blocks) }} />
      {opts.agent !== undefined && opts.onReact !== undefined && <ReactionRow
        agent={opts.agent}
        target={reply.handle}
        summaries={reply.reactions}
        onReact={opts.onReact}
      />}
      {opts.agent !== undefined && reply.author === opts.agent && <div className="turn-controls">
        <IconButton
          className="turn-control is-icon"
          label="Edit reply"
          icon="edit"
          onClick={() => opts.onEdit?.(reply.handle)}
        />
        <IconButton
          className="turn-control is-icon"
          label="Retract reply"
          icon="retract"
          onClick={() => opts.onRetractReply?.(reply.handle)}
        />
      </div>}
    </>}
  </div>;
};

export const PaneRepliesView = ({
  replies,
  opts,
  existingHandles,
  animateNew,
}: {
  readonly replies: ThreadView["thread"]["replies"];
  readonly opts: RenderPaneOpts;
  readonly existingHandles: ReadonlySet<string>;
  readonly animateNew: boolean;
}) => <>
  {replies.filter((reply) => !reply.deleted).map((reply) => <TurnView
    reply={reply}
    opts={opts}
    arriving={animateNew && !existingHandles.has(reply.handle)}
    key={replyRenderKey(reply, opts.editingHandle)}
  />)}
</>;
