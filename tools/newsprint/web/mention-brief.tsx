/** @jsxImportSource preact */
// An unlinked name says nothing about whether its agent is connected. Offer a record-bound
// brief without claiming the seat is absent.
import { agentBrief, copyText } from "./record-tools.tsx";
import { Button } from "./ui.tsx";

export interface MentionBriefOptions {
  readonly docDir: string | null;
  readonly butler: string;
  readonly cli?: string;
}

export const MentionBrief = ({ seat, opts, win, onCopied }: {
  readonly seat: string;
  readonly opts: MentionBriefOptions;
  readonly win: Window;
  readonly onCopied: (message: string) => void;
}) => {
  // A brief needs a record path to be pasteable. Without one there is nothing honest to offer,
  // so the refusal states the absence and stops -- it does not hand over a brief with a hole in
  // it, which is the shape the disabled masthead button had.
  const dir = opts.docDir?.trim() ?? "";
  return (
    <span className="composer-mention-refusal">
      <span className="composer-mention-why">this name isn't linked to a seat here</span>
      {dir !== "" && (
        <Button
          className="composer-mention-brief"
          aria-label={`Copy the brief to start ${seat}`}
          tooltip={`Copy a terminal-ready brief that starts ${seat} on this record.`}
          onClick={() => {
            void copyText(agentBrief({ ...opts, seat }), win).then(
              () => onCopied(`copied the brief for ${seat}`),
              () => onCopied("clipboard unavailable"),
            );
          }}
        >
          copy the brief to start it
        </Button>
      )}
    </span>
  );
};
