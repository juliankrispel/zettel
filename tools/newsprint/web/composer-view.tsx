import { agentColor } from "@zettel/marginalia";
import { MentionBrief, type MentionBriefOptions } from "./mention-brief.tsx";
import { shortcutFor, shortcutTooltip } from "./shortcuts.ts";
import type { MentionableSeat } from "./mention-menu.ts";
import { SeatInitial } from "./seat-initial.tsx";

export interface MentionToken {
  readonly token: string;
  readonly seat: string | null;
}

export interface MentionMenuLayout {
  readonly below: boolean;
  readonly left: number;
  readonly top: number | null;
  readonly bottom: number | null;
  readonly maxHeight: number;
}

export interface MentionMenuSnapshot {
  readonly matches: readonly MentionableSeat[];
  readonly active: number;
  readonly layout?: MentionMenuLayout;
}

export interface ComposerViewProps {
  readonly tokens: readonly MentionToken[];
  readonly menu: MentionMenuSnapshot | null;
  readonly onPickMention: (seat: string) => void;
  readonly onSend: () => void;
  /** Absent until the surface knows which record it is on; the refusal then states the absence. */
  readonly brief?: MentionBriefOptions;
  readonly win?: Window;
  readonly onCopied?: (message: string) => void;
  /** The last copy's outcome, announced rather than silently succeeding. */
  readonly copyStatus?: string;
}

/**
 * What the composer says about the seats this reply will address.
 *
 * A MINTED token is bold and carries its seat's colour: this will summon someone. A PLAIN one
 * will not mint, and until now that was the whole message -- a muted italic word, true and
 * silent about why. `@cc/reviewer` at a seat nobody holds looked exactly like a typo, and a typo
 * looked exactly like a seat that has not been started yet.
 *
 * The refusal now says which it is and, where the record can be named, hands over the brief that
 * starts that seat. Per record, per seat, at the moment of intent -- which is what the masthead's
 * INVITE AGENT button could never be, because chrome has no addressee.
 */
const MentionPreview = ({ tokens, brief, win, onCopied }: {
  readonly tokens: readonly MentionToken[];
  readonly brief: MentionBriefOptions | undefined;
  readonly win: Window;
  readonly onCopied: (message: string) => void;
}) =>
  <div className="composer-mentions" hidden={tokens.length === 0}>
    {tokens.map((token, index) => <span
      className={`composer-mention ${token.seat === null ? "plain" : "minted"}`}
      style={token.seat === null
        ? undefined
        : { "--agent-color": agentColor(token.seat) } as Record<string, string>}
      key={`${token.token}:${index}`}
    >
      {token.token}
      {token.seat === null && brief !== undefined && (
        <MentionBrief seat={token.token.slice(1)} opts={brief} win={win} onCopied={onCopied} />
      )}
    </span>)}
  </div>;

const MentionMenu = ({ snapshot, onPick }: {
  readonly snapshot: MentionMenuSnapshot;
  readonly onPick: (seat: string) => void;
}) => {
  const layout = snapshot.layout;
  const style = layout === undefined ? undefined : {
    left: `${layout.left}px`,
    right: "auto",
    top: layout.top === null ? "auto" : `${layout.top}px`,
    bottom: layout.bottom === null ? "auto" : `${layout.bottom}px`,
    maxHeight: `${layout.maxHeight}px`,
  };
  return <div
    className={`mention-menu${layout?.below === true ? " below" : ""}`}
    role="listbox"
    aria-label="mention seats"
    style={style}
  >
    {snapshot.matches.map((seat, index) => <button
      type="button"
      className={`${index === snapshot.active ? "active " : ""}${seat.present ? "present" : ""}`.trim()}
      role="option"
      aria-selected={index === snapshot.active}
      aria-label={seat.present ? `${seat.seat} - here now` : `${seat.seat} - away`}
      key={seat.seat}
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onPick(seat.seat)}
    >
      <span
        className="monogram"
        style={seat.present
          ? { "--agent-color": agentColor(seat.seat) } as Record<string, string>
          : undefined}
      ><SeatInitial seat={seat.seat} /></span>
      <span className="name">{seat.seat}</span>
    </button>)}
  </div>;
};

/** The contenteditable host is an opaque leaf: Preact creates it but never supplies children. */
export const ComposerView = ({ tokens, menu, onPickMention, onSend, brief, win, onCopied, copyStatus }: ComposerViewProps) => <>
  <div
    className="composer-resize"
    tabIndex={0}
    role="separator"
    aria-orientation="horizontal"
    aria-label="Resize reply editor"
    aria-controls="pane-reply-input"
    key="resize-control"
  />
  <div
    id="pane-reply-input"
    className="composer-input"
    aria-label="Write a reply"
    aria-placeholder="Write a reply…"
    data-placeholder="Write a reply…"
    key="editor-host"
  />
  <MentionPreview
    tokens={tokens}
    brief={brief}
    win={win ?? window}
    onCopied={onCopied ?? (() => {})}
  />
  <span className="composer-copy-status" role="status">{copyStatus ?? ""}</span>
  <button
    type="button"
    className="composer-send"
    aria-label="Reply"
    aria-keyshortcuts={shortcutFor("send").ariaKeyShortcuts}
    title={shortcutTooltip("send", "Reply")}
    data-shortcut-home="send"
    onMouseDown={(event) => event.preventDefault()}
    onClick={onSend}
  >Reply ⌘↵</button>
  {menu !== null && <MentionMenu snapshot={menu} onPick={onPickMention} />}
</>;
