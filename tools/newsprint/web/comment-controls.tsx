/** @jsxImportSource preact */
import { render } from "preact";
import { Button } from "./ui.tsx";

export interface CommentControlsState {
  readonly sidebarVisible: boolean;
  readonly resolvedOpen: boolean;
  readonly resolvedCount: number;
  readonly orphanedCount: number;
  readonly hasResolvedGroup: boolean;
}

export interface CommentControlsOptions extends CommentControlsState {
  readonly onToggleSidebar: () => void;
  readonly onToggleResolved: () => void;
}

const countLabel = (resolved: number, orphaned: number): string => {
  const parts = [
    `${resolved} resolved`,
    `${orphaned} orphaned`,
  ];
  return parts.join(", ");
};

const sidebarLabel = (visible: boolean): string =>
  visible ? "Hide comments sidebar" : "Show comments sidebar";

const resolvedLabel = (opts: CommentControlsState): string => {
  const counts = countLabel(opts.resolvedCount, opts.orphanedCount);
  if (!opts.hasResolvedGroup) return `No resolved comments (${counts})`;
  return opts.resolvedOpen ? `Hide resolved comments (${counts})` : `Show resolved comments (${counts})`;
};

const Icon = ({ name }: { readonly name: "resolved" | "sidebar" }) => (
  <svg className="comment-control-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {name === "sidebar" ? (
      <>
        <path d="M4 5.5h16v13H4z" />
        <path d="M15 5.5v13" />
        <path d="M7 9h5M7 12h5M7 15h5" />
      </>
    ) : (
      <>
        <path d="M20 11.4v.6a8 8 0 1 1-4.7-7.3" />
        <path d="m8.8 11.8 2.3 2.3 7-7" />
      </>
    )}
  </svg>
);

const CommentControls = (opts: CommentControlsOptions) => (
  <div className="comment-controls" role="toolbar" aria-label="Comments">
    <Button
      className="comment-control-button"
      aria-label={sidebarLabel(opts.sidebarVisible)}
      aria-controls="rail"
      aria-pressed={opts.sidebarVisible}
      tooltip={sidebarLabel(opts.sidebarVisible)}
      onClick={opts.onToggleSidebar}
    >
      <Icon name="sidebar" />
    </Button>
    <Button
      className="comment-control-button"
      aria-label={resolvedLabel(opts)}
      aria-controls="rail-resolved-group"
      aria-pressed={opts.resolvedOpen}
      disabled={!opts.hasResolvedGroup}
      tooltip={resolvedLabel(opts)}
      onClick={opts.onToggleResolved}
    >
      <Icon name="resolved" />
    </Button>
  </div>
);

export const renderCommentControls = (host: HTMLElement, opts: CommentControlsOptions): void => {
  render(<CommentControls {...opts} />, host);
};
