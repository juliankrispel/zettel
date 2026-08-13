const paths = {
  out: ["M5 12h14"],
  in: ["M12 5v14", "M5 12h14"],
  close: ["M18 6 6 18", "M6 6l12 12"],
  door: ["M11 19a8 8 0 1 1 0-16 8 8 0 0 1 0 16Z", "m21 21-4.35-4.35"],
} as const;

const Icon = ({ d }: { readonly d: readonly string[] }) =>
  <svg className="image-zoom-control-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    {d.map((path) => <path d={path} key={path} />)}
  </svg>;

const IconButton = ({ className, label, d, disabled, onClick }: {
  readonly className: string;
  readonly label: string;
  readonly d: readonly string[];
  readonly disabled?: boolean;
  readonly onClick: () => void;
}) => <button
  type="button"
  className={className}
  aria-label={label}
  title={label}
  disabled={disabled}
  onClick={onClick}
><Icon d={d} /></button>;

export interface ImageZoomSnapshot {
  readonly title: string;
  readonly caption: string;
  readonly alt: string;
  readonly src: string;
  readonly zoomIndex: number;
  readonly scale: number;
  readonly canZoomIn: boolean;
}

export const ImageZoomView = ({ snapshot, onZoomOut, onZoomIn, onReset, onClose, onImageLoad, onStageClick }: {
  readonly snapshot: ImageZoomSnapshot;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
  readonly onClose: () => void;
  readonly onImageLoad: () => void;
  readonly onStageClick: (event: MouseEvent) => void;
}) => <div className="image-zoom-shell">
  <header className="image-zoom-header">
    <span className="image-zoom-title">{snapshot.title}</span>
    <div className="image-zoom-actions">
      <IconButton className="image-zoom-control image-zoom-out" label="Zoom out" d={paths.out}
        disabled={snapshot.zoomIndex === 0} onClick={onZoomOut} />
      <button type="button" className="image-zoom-reset" aria-label="Reset image zoom"
        title="Reset image zoom" onClick={onReset}>{Math.round(snapshot.scale * 100)}%</button>
      <IconButton className="image-zoom-control image-zoom-in" label="Zoom in" d={paths.in}
        disabled={!snapshot.canZoomIn} onClick={onZoomIn} />
      <IconButton className="image-zoom-control image-zoom-close" label="Close image viewer"
        d={paths.close} onClick={onClose} />
    </div>
  </header>
  <div className="image-zoom-stage" tabIndex={0} onClick={onStageClick}>
    <div className="image-zoom-sizer">
      <div className="image-zoom-canvas">
        <img
          className={`image-zoom-image${snapshot.canZoomIn ? " can-zoom-in" : ""}`}
          draggable={false}
          alt={snapshot.alt}
          src={snapshot.src}
          onLoad={onImageLoad}
          onClick={(event) => {
            event.stopPropagation();
            if (snapshot.canZoomIn) onZoomIn();
          }}
        />
      </div>
    </div>
  </div>
  <p className="image-zoom-caption" hidden={snapshot.caption === ""}>{snapshot.caption}</p>
</div>;

export const ImageZoomDoor = ({ onOpen }: { readonly onOpen: () => void }) =>
  <button
    type="button"
    className="image-zoom-door"
    contentEditable={false}
    aria-label="Open image viewer"
    title="Open image viewer"
    onPointerDown={(event) => {
      event.preventDefault();
      event.stopPropagation();
    }}
    onClick={(event) => {
      event.preventDefault();
      event.stopPropagation();
      onOpen();
    }}
  ><Icon d={paths.door} /></button>;
