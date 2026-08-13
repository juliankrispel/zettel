import { h, render } from "preact";
import {
  PassageMarkerView,
  type PassageMarkerLineView,
} from "./passage-marker-view.tsx";

export interface PassageMarker {
  /** Replace the current arrival cue with a marker over this passage. */
  mark(target: HTMLElement): void;
  /** Remove the current cue while keeping this marker ready for reuse. */
  clear(): void;
  /** Remove the cue and its shared presentation layer. */
  destroy(): void;
}

interface LineRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

interface PressurePoint {
  readonly x: number;
  readonly y: number;
  readonly pressure: number;
}

interface PressureGesture {
  readonly points: readonly PressurePoint[];
  readonly duration: number;
}

const visualTextTarget = (target: HTMLElement): HTMLElement => {
  if (target.matches(".turn")) {
    return target.querySelector<HTMLElement>(".turn-bodies") ?? target;
  }
  if (target.matches(".pane-header")) {
    return target.querySelector<HTMLElement>(".pane-title") ?? target;
  }
  return target;
};

/** Resolve glyph runs rather than the block box, then merge fragments on the same line. */
const textLines = (target: HTMLElement): readonly LineRect[] => {
  const root = visualTextTarget(target);
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode: (node) => {
      if (!node.textContent?.trim()) return NodeFilter.FILTER_REJECT;
      const parent = node.parentElement;
      return parent?.closest("button, .ui-tooltip, .turn-controls")
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT;
    },
  });
  const fragments: DOMRect[] = [];
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    const range = document.createRange();
    range.selectNodeContents(node);
    fragments.push(...[...range.getClientRects()].filter((rect) => rect.width > 0 && rect.height > 0));
  }
  fragments.sort((a, b) => a.top - b.top || a.left - b.left);

  const lines: LineRect[] = [];
  for (const rect of fragments) {
    const index = lines.findIndex((line) =>
      Math.abs((line.top + line.bottom) / 2 - (rect.top + rect.bottom) / 2) <= 3,
    );
    if (index < 0) {
      lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      continue;
    }
    const line = lines[index]!;
    lines[index] = {
      left: Math.min(line.left, rect.left),
      top: Math.min(line.top, rect.top),
      right: Math.max(line.right, rect.right),
      bottom: Math.max(line.bottom, rect.bottom),
    };
  }
  return lines;
};

const randomSource = (seed: number): (() => number) => {
  let state = seed >>> 0;
  return () => {
    state += 0x6d2b79f5;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
};

const driftPressure = (pressure: number, random: () => number): number =>
  Math.max(0.45, Math.min(0.98, pressure * 0.74 + 0.18 + (random() - 0.5) * 0.17));

const pressureSweep = (
  width: number,
  height: number,
  random: () => number,
  endInset: number,
): PressureGesture => {
  let x = endInset;
  const endX = width - endInset;
  const travel = endX - x;
  let drift = (random() - 0.5) * 0.8;
  let y = height * (0.59 + (random() - 0.5) * 0.05);
  let pressure = 0.58 + random() * 0.16;
  let elapsed = 0;
  const points: PressurePoint[] = [{ x, y, pressure }];

  while (x < endX) {
    pressure = driftPressure(pressure, random);
    drift = Math.max(-1.5, Math.min(1.5, drift * 0.76 + (random() - 0.5) * 0.95));
    const nextX = Math.min(endX, x + 5 + random() * 4.5);
    const nextY = height * (0.59 - 0.15 * ((nextX - endInset) / travel)) + drift;
    const distance = Math.hypot(nextX - x, nextY - y);
    const speed = Math.max(0.62, 1.28 - pressure * 0.5 + (random() - 0.5) * 0.08);
    elapsed += distance / speed * 1.35 * 0.94;
    x = nextX;
    y = nextY;
    points.push({ x, y, pressure });
  }

  return { points, duration: elapsed };
};

const smoothRibbonPath = (gesture: PressureGesture, height: number): string => {
  const centres = gesture.points;
  if (centres.length === 0) return "";
  const slant = height * 0.1;
  const smoothedPressure = centres.map((point, index) => {
    const previous = centres[Math.max(0, index - 1)]!.pressure;
    const next = centres[Math.min(centres.length - 1, index + 1)]!.pressure;
    return (previous + point.pressure * 2 + next) / 4;
  });
  const top = centres.map((point, index) => ({
    x: point.x + slant,
    y: point.y - height * (0.26 + smoothedPressure[index]! * 0.32),
  }));
  const bottom = centres.map((point, index) => ({
    x: point.x - slant,
    y: point.y + height * (0.26 + smoothedPressure[index]! * 0.32),
  })).reverse();

  const path = [`M ${top[0]!.x} ${top[0]!.y}`];
  const addSmooth = (points: readonly { readonly x: number; readonly y: number }[]): void => {
    for (let index = 0; index < points.length - 1; index += 1) {
      const before = points[Math.max(0, index - 1)]!;
      const point = points[index]!;
      const next = points[index + 1]!;
      const after = points[Math.min(points.length - 1, index + 2)]!;
      path.push(`C ${point.x + (next.x - before.x) / 6} ${point.y + (next.y - before.y) / 6}`
        + ` ${next.x - (after.x - point.x) / 6} ${next.y - (after.y - point.y) / 6}`
        + ` ${next.x} ${next.y}`);
    }
  };
  addSmooth(top);
  const lastTop = top.at(-1)!;
  const lastBottom = bottom[0]!;
  path.push(`C ${lastTop.x + height * 0.22} ${lastTop.y + height * 0.05}`
    + ` ${lastBottom.x + height * 0.22} ${lastBottom.y - height * 0.1}`
    + ` ${lastBottom.x} ${lastBottom.y}`);
  addSmooth(bottom);
  const firstBottom = bottom.at(-1)!;
  const firstTop = top[0]!;
  path.push(`C ${firstBottom.x - height * 0.22} ${firstBottom.y - height * 0.06}`
    + ` ${firstTop.x - height * 0.25} ${firstTop.y + height * 0.11}`
    + ` ${firstTop.x} ${firstTop.y} Z`);
  return path.join(" ");
};

const prefersReducedMotion = (): boolean =>
  typeof window.matchMedia === "function"
  && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

/**
 * Source-neutral presentation for a deliberate passage arrival.
 * Navigation, focus, URL history, and transaction lifetime remain the caller's concern.
 */
export const createPassageMarker = (): PassageMarker => {
  const layer = document.createElement("div");
  layer.className = "passage-marker-layer";
  layer.setAttribute("aria-hidden", "true");
  let animations: Animation[] = [];
  let generation = 0;

  const clear = (): void => {
    generation += 1;
    for (const animation of animations) animation.cancel();
    animations = [];
    render(null, layer);
  };

  const mark = (target: HTMLElement): void => {
    clear();
    const markGeneration = generation;
    if (!layer.isConnected) document.body.append(layer);
    const replaySeed = Math.floor(performance.now() * 10) ^ Math.floor(Math.random() * 0x7fff_ffff);
    let entranceEnd = 0;
    const lines: PassageMarkerLineView[] = textLines(target).map((line, lineIndex) => {
      const lineHeight = line.bottom - line.top;
      const height = Math.max(15, lineHeight * 1.08);
      const textWidth = line.right - line.left;
      const random = randomSource(replaySeed + lineIndex * 10_007 + Math.round(textWidth * 19));
      const leftOvershoot = height * (0.28 + random() * 0.14);
      const rightOvershoot = height * (0.3 + random() * 0.16);
      const width = textWidth + leftOvershoot + rightOvershoot;
      const endInset = Math.min(height * 0.32, width * 0.2);
      const gesture = pressureSweep(width, height, random, endInset);
      return {
        key: `${markGeneration}:${lineIndex}`,
        left: line.left + scrollX - leftOvershoot,
        top: line.top + scrollY - lineHeight * 0.04,
        width,
        height,
        path: smoothRibbonPath(gesture, height),
        duration: Math.max(240, Math.min(420, gesture.duration * 0.38)),
        delay: Math.min(lineIndex * 72, 216),
      };
    });
    render(h(PassageMarkerView, { lines }), layer);

    if (!prefersReducedMotion()) {
      for (const line of lines) {
        const host = [...layer.querySelectorAll<HTMLElement>("[data-marker-key]")]
          .find((candidate) => candidate.dataset["markerKey"] === line.key);
        const svg = host?.querySelector<SVGElement>(".passage-marker-svg");
        if (svg === null || svg === undefined || typeof svg.animate !== "function") continue;
        animations.push(svg.animate([
          { clipPath: "inset(0 100% 0 0)" },
          { clipPath: "inset(0 0 0 0)" },
        ], {
          duration: line.duration,
          delay: line.delay,
          easing: "cubic-bezier(0.22, 1, 0.36, 1)",
          fill: "both",
        }));
        entranceEnd = Math.max(entranceEnd, line.delay + line.duration);
      }
    }

    if (
      layer.childElementCount > 0
      && !prefersReducedMotion()
      && typeof layer.animate === "function"
    ) {
      const linger = 1_800;
      const exitDuration = 420;
      const totalDuration = entranceEnd + linger + exitDuration;
      const fade = layer.animate([
        { opacity: 1, offset: 0 },
        { opacity: 1, offset: (entranceEnd + linger) / totalDuration },
        { opacity: 0, offset: 1 },
      ], {
        duration: totalDuration,
        easing: "linear",
        fill: "forwards",
      });
      fade.onfinish = () => {
        if (generation !== markGeneration) return;
        animations = [];
        render(null, layer);
      };
      animations.push(fade);
    }
  };

  return {
    mark,
    clear,
    destroy: () => {
      clear();
      layer.remove();
    },
  };
};
