/** @jsxImportSource preact */
// tools/newsprint/web/mention-brief.tsx
//
// WHAT AN UNHELD MENTION SAYS.
//
// The ruling this file exists to satisfy (docs/roadmap.zettel, "Invitation is a mention, not a
// control", 2026-08-12) is explicit and it is CONDITIONAL:
//
//   Extend the honest-absence fix by one clause: mentioning a seat nobody holds surfaces the
//   refusal AND offers the record-bound start brief -- nobody holds this seat; copy the brief to
//   start it. Per record, per seat, at the moment of intent. The brief-generation capability
//   from record-tools.tsx survives; only its chrome affordance dissolves into the refusal path.
//
//   Remove-after-replace: the INVITE AGENT button retires only once the mention path carries the
//   brief. Until then it stays as the bridge for the cold-guest case.
//
// So this is the good door, and it is built BEFORE the bad one is removed. What the composer did
// until now was render an unminted `@token` as a muted italic chip: a signal, and a true one,
// but it never said WHY the token was inert and it offered nothing to do about it. A reader
// typing `@cc/reviewer` at a seat nobody holds got a grey word.
//
// PER RECORD, PER SEAT, AT THE MOMENT OF INTENT. The brief names this record's directory and
// this seat, because that is what makes it pasteable -- a generic brief would send the reader
// back to a form they have to fill in, which is what the masthead button was.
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
      <span className="composer-mention-why">nobody holds this seat</span>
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
