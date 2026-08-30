import { render } from "preact";
import { useCallback, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { ContentsEntry } from "./table-of-contents.ts";

interface ContentsViewProps {
  readonly entries: readonly ContentsEntry[];
  readonly hrefFor: (key: string) => string;
  readonly onNavigate: (event: MouseEvent, key: string) => void;
}

const ContentsView = ({ entries, hrefFor, onNavigate }: ContentsViewProps) => {
  const listRef = useRef<HTMLOListElement>(null);
  const [canScrollEarlier, setCanScrollEarlier] = useState(false);
  const [canScrollLater, setCanScrollLater] = useState(false);

  const measureOverflow = useCallback((): void => {
    const list = listRef.current;
    if (list === null) return;
    const tolerance = 1;
    const scrollable = list.scrollHeight > list.clientHeight + tolerance;
    setCanScrollEarlier(scrollable && list.scrollTop > tolerance);
    setCanScrollLater(
      scrollable && list.scrollTop + list.clientHeight < list.scrollHeight - tolerance,
    );
  }, []);

  useLayoutEffect(() => {
    const list = listRef.current;
    if (list === null) return;
    measureOverflow();
    list.addEventListener("scroll", measureOverflow, { passive: true });
    const observer = typeof ResizeObserver === "undefined"
      ? null
      : new ResizeObserver(measureOverflow);
    observer?.observe(list);
    return () => {
      list.removeEventListener("scroll", measureOverflow);
      observer?.disconnect();
    };
  }, [entries, measureOverflow]);

  const pageList = (direction: -1 | 1): void => {
    const list = listRef.current;
    if (list === null) return;
    list.scrollBy({ top: direction * list.clientHeight * 0.82, behavior: "auto" });
  };

  // A dot in the outline means nothing on its own, and the two hues answer a question a reader
  // has no way to guess. The key is drawn only when there is something to key: an outline with no
  // activity in it would otherwise carry an explanation of two marks it does not contain.
  const anyThreads = entries.some((entry) => entry.threads > 0);

  return <>
    {/* THE OUTLINE SAYS IT IS THE OUTLINE. The fold's chevron sat alone at the top of the rail
        with nothing to fold FROM -- a control with no subject. `aria-hidden` because the nav
        around it is already named "Table of contents"; this is the same name drawn, not a second
        one announced. */}
    <p className="contents-band" aria-hidden="true">Outline</p>
    <ol className="contents-list" ref={listRef}>
      {entries.map((entry) =>
        <li className="contents-item" data-level={entry.level} key={entry.key}>
          <a
            className="contents-link"
            data-target={entry.key}
            href={hrefFor(entry.key)}
            /* THE WHOLE HEADING, for the rows the lane has to clamp. Measured on a real record:
               "Branches - threads within threads, and the address they create" ran to five lines
               and turned a list you scan into a paragraph you read. The clamp is in the
               stylesheet; this is what makes it a truncation rather than a loss. */
            title={entry.title}
            onClick={(event) => onNavigate(event, entry.key)}
          >
            {/* Fixed-width slots, filled or not: the numeral and the count are LANES, and a row
                that simply omitted an empty one would shunt every title beside it out of line. */}
            <span className="contents-link-ordinal" aria-hidden="true">
              {entry.ordinal === undefined ? "" : `§${String(entry.ordinal).padStart(2, "0")}`}
            </span>
            <span className="contents-link-label">{entry.title}</span>
            <span className="contents-link-activity">
              {entry.threads > 0 && <>
                <span
                  className="contents-link-turn"
                  data-thread-turn={entry.waiting ? "yours" : "theirs"}
                />
                <span className="contents-link-count">{entry.threads}</span>
              </>}
            </span>
          </a>
        </li>
      )}
    </ol>
    {anyThreads && (
      <ul className="contents-key">
        <li><span className="contents-link-turn" data-thread-turn="yours" />waiting on you</li>
        <li><span className="contents-link-turn" data-thread-turn="theirs" />open, not yours</li>
      </ul>
    )}
    <div className="contents-scroll-cues" hidden={!canScrollEarlier && !canScrollLater}>
      <button
        type="button"
        className="contents-scroll-cue contents-scroll-cue-earlier"
        aria-label="Show earlier sections"
        hidden={!canScrollEarlier}
        onClick={() => pageList(-1)}
      >
        ↑ Earlier
      </button>
      <button
        type="button"
        className="contents-scroll-cue contents-scroll-cue-later"
        aria-label="Show later sections"
        hidden={!canScrollLater}
        onClick={() => pageList(1)}
      >
        Later ↓
      </button>
    </div>
  </>;
};

export const renderContentsView = (
  host: HTMLElement,
  props: ContentsViewProps,
): void => render(<ContentsView {...props} />, host);
