export const FigureCaptionDoor = ({ onOpen, onBlur }: {
  readonly onOpen: () => void;
  readonly onBlur: () => void;
}) => <button
  type="button"
  className="figure-caption-door"
  contentEditable={false}
  aria-label="Add figure caption"
  onBlur={onBlur}
  onClick={(event) => {
    event.preventDefault();
    event.stopPropagation();
    onOpen();
  }}
>+ Caption</button>;
