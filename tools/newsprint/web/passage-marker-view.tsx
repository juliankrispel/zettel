export interface PassageMarkerLineView {
  readonly key: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly path: string;
  readonly duration: number;
  readonly delay: number;
}

export const PassageMarkerView = ({ lines }: { readonly lines: readonly PassageMarkerLineView[] }) => <>
  {lines.map((line) => <span
    className="passage-marker-line"
    data-passage-marker-line=""
    data-marker-key={line.key}
    style={{
      left: `${line.left}px`,
      top: `${line.top}px`,
      width: `${line.width}px`,
      height: `${line.height}px`,
    }}
    key={line.key}
  >
    <svg
      className="passage-marker-svg"
      viewBox={`0 0 ${line.width} ${line.height}`}
      preserveAspectRatio="none"
    >
      <path className="passage-marker-ribbon" d={line.path} />
    </svg>
  </span>)}
</>;
