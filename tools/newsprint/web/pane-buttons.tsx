/** @jsxImportSource preact */
// tools/newsprint/web/pane-buttons.tsx
//
// THE MASTHEAD'S THREE PANE BUTTONS -- one per root of the right pane, and the only chrome that
// decides what the pane is showing.
//
// They TOGGLE. A lit button means "showing"; pressing it again means "done". That is why the
// stack's `openRoot` closes when it is already at the root being asked for, and why nothing here
// needs a separate close: the pane's own header carries one for the reader who is looking at the
// pane rather than at the masthead.
//
// TWO BADGES, TWO MEANINGS, which is a rule this app already paid for. The bell used to sum two
// unlike things behind a parenthetical -- "2 unread, including 1 mention of you" -- and made both
// numbers unreadable, because neither could be acted on without first decomposing the other. So:
// Notifications counts OBLIGATIONS, and Changes carries a DOT. A count beside a count invites a
// comparison between things that do not measure the same way, and "something happened here" is
// not a quantity worth ranking.
import { render } from "preact";
import { Bell, FileClock, MessagesSquare } from "lucide-preact";
import { bellLabel } from "./attention-panel.tsx";
import type { PaneRoot } from "./pane-stack.tsx";
import { Button } from "./ui.tsx";

export interface PaneButtonsState {
  /** Which root the pane is showing, or null when it is closed. */
  readonly root: PaneRoot | null;
  /**
   * Whether this document has any thread at all.
   *
   * GATE 4. The Comments button is ABSENT when this is false, not disabled and not empty: a
   * control for a set that is empty is a control that teaches people it does nothing, and once
   * someone has learned that about one button they stop trusting the row it sits in.
   */
  readonly hasComments: boolean;
  /** Mentions of this reader's seat. An obligation, and therefore countable. */
  readonly unreadMentions: number;
  /** Whether anything in the whole record is unseen. A fact, not a quantity. */
  readonly unseenChanges: boolean;
}

export interface PaneButtonsHandlers {
  readonly onOpenRoot: (root: PaneRoot) => void;
}

const iconProps = { size: 16, strokeWidth: 1.9, "aria-hidden": "true" } as const;

const Buttons = ({ state, handlers }: {
  readonly state: PaneButtonsState;
  readonly handlers: PaneButtonsHandlers;
}) => (
  <div className="pane-buttons" role="group" aria-label="Panes">
    <Button
      className="pane-button"
      data-pane-button="changes"
      data-unseen={state.unseenChanges ? "" : undefined}
      // THE DOT RIDES IN THE LABEL TOO. `[data-unseen]::after` is a pseudo-element, and a
      // pseudo-element is invisible to assistive technology -- a reader who cannot see it would
      // otherwise never be told there is anything new. Carried from the glyph this button
      // replaced, where the same sentence was learned the same way.
      aria-label={state.unseenChanges ? "Changes — unseen changes" : "Changes"}
      aria-pressed={state.root === "changes" ? "true" : "false"}
      tooltip="What happened to this document"
      onClick={() => handlers.onOpenRoot("changes")}
    >
      <FileClock {...iconProps} />
    </Button>
    {/* Only when there is something to show. See `hasComments`. */}
    {state.hasComments && (
      <Button
        className="pane-button"
        data-pane-button="comments"
        aria-label="Comments"
        aria-pressed={state.root === "comments" ? "true" : "false"}
        tooltip="Every thread in this document"
        onClick={() => handlers.onOpenRoot("comments")}
      >
        <MessagesSquare {...iconProps} />
      </Button>
    )}
    <Button
      className="pane-button"
      data-pane-button="notifications"
      // The bell's own label, unchanged and still counting obligations only. It moved from the
      // popover's trigger to this button and means exactly what it meant there.
      aria-label={bellLabel({ unreadMentions: state.unreadMentions } as never)}
      aria-pressed={state.root === "notifications" ? "true" : "false"}
      tooltip="What is owed to you, and who is here"
      onClick={() => handlers.onOpenRoot("notifications")}
    >
      <Bell {...iconProps} />
      {state.unreadMentions > 0 && (
        <span className="pane-button-badge">{state.unreadMentions}</span>
      )}
    </Button>
  </div>
);

export const renderPaneButtons = (
  host: HTMLElement,
  state: PaneButtonsState,
  handlers: PaneButtonsHandlers,
): void => {
  render(<Buttons state={state} handlers={handlers} />, host);
};
