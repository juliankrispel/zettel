import { groupLine, type ThreadView } from "./threads.ts";

export interface MarginaliaViewProps {
  readonly open: readonly ThreadView[];
  readonly group: readonly ThreadView[];
  readonly counts: { readonly resolved: number; readonly orphaned: number };
  readonly activeHandle: string | null;
  readonly unreadByThread: ReadonlyMap<string, number>;
  readonly groupOpen: boolean;
  readonly groupKey: string;
  readonly onOpen: (handle: string) => void;
}

const RailCard = ({ view, activeHandle, unreadByThread, onOpen, grouped }: {
  readonly view: ThreadView;
  readonly activeHandle: string | null;
  readonly unreadByThread: ReadonlyMap<string, number>;
  readonly onOpen: (handle: string) => void;
  readonly grouped: boolean;
}) => {
  const count = unreadByThread.get(view.thread.handle) ?? 0;
  const replies = view.thread.replies.length;
  const author = view.thread.replies[0]?.author ?? "unknown seat";
  const baseLabel = `Thread by ${author}, ${replies} ${replies === 1 ? "reply" : "replies"}`;
  const active = view.thread.handle === activeHandle;
  const stateClass = grouped ? (view.resolved ? " is-resolved" : " is-orphaned") : "";
  return <button
    type="button"
    className={`rail-card${stateClass}${active ? " is-active" : ""}${count > 0 ? " is-unread" : ""}`}
    data-thread={view.thread.handle}
    data-reply-count={String(replies)}
    data-base-label={baseLabel}
    data-unread-count={count > 0 ? String(count) : undefined}
    aria-label={count > 0 ? `${baseLabel}, ${count} unread` : baseLabel}
    aria-current={active ? "true" : undefined}
    onClick={(event) => {
      event.currentTarget.focus();
      onOpen(view.thread.handle);
    }}
  >
    <span className="rail-kind">Thread</span>
    <span className="rail-meta">{author} · {replies} {replies === 1 ? "reply" : "replies"}</span>
    <span className="rail-unread" hidden={count === 0} aria-hidden="true">
      {count > 0 ? `${count} new` : ""}
    </span>
  </button>;
};

/** Preact owns card identity, unread/active state, and the expandable group. */
export const MarginaliaView = ({
  open,
  group,
  counts,
  activeHandle,
  unreadByThread,
  groupOpen,
  groupKey,
  onOpen,
}: MarginaliaViewProps) => <>
  {open.map((view) => <RailCard
    view={view}
    activeHandle={activeHandle}
    unreadByThread={unreadByThread}
    onOpen={onOpen}
    grouped={false}
    key={view.thread.handle}
  />)}
  {group.length > 0 && <details
    className="rail-group"
    id="rail-resolved-group"
    open={groupOpen}
    key={groupKey}
  >
    <summary aria-label={groupLine(counts)}>{groupLine(counts)}</summary>
    {group.map((view) => <RailCard
      view={view}
      activeHandle={activeHandle}
      unreadByThread={unreadByThread}
      onOpen={onOpen}
      grouped
      key={view.thread.handle}
    />)}
  </details>}
</>;
