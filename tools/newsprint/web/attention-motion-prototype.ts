// PROTOTYPE — two attention gestures on the existing Newsprint page, switchable with
// `?prototype=attention&variant=svg|stroke`. Delete after choosing a direction.

export type AttentionMotionVariant = "svg" | "stroke";

const variants: readonly AttentionMotionVariant[] = ["svg", "stroke"];

const names: Readonly<Record<AttentionMotionVariant, string>> = {
  svg: "Pressure zigzag",
  stroke: "Natural SVG sweep",
};

const letters: Readonly<Record<AttentionMotionVariant, string>> = {
  svg: "B",
  stroke: "C",
};

const isVariant = (value: string | null): value is AttentionMotionVariant =>
  value !== null && variants.includes(value as AttentionMotionVariant);

const prototypeRequested = (): boolean => {
  const params = new URLSearchParams(location.search);
  return params.get("prototype") === "attention"
    && (location.hostname === "127.0.0.1" || location.hostname === "localhost");
};

const replaceVariant = (variant: AttentionMotionVariant): void => {
  const url = new URL(location.href);
  url.searchParams.set("variant", variant);
  history.replaceState(null, "", url);
};

interface LineRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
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

/** Glyph-run geometry, merged into one snug stroke per rendered line. */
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
    const existing = lines.find((line) =>
      Math.abs((line.top + line.bottom) / 2 - (rect.top + rect.bottom) / 2) <= 3,
    );
    if (existing === undefined) {
      lines.push({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom });
      continue;
    }
    const index = lines.indexOf(existing);
    lines[index] = {
      left: Math.min(existing.left, rect.left),
      top: Math.min(existing.top, rect.top),
      right: Math.max(existing.right, rect.right),
      bottom: Math.max(existing.bottom, rect.bottom),
    };
  }
  return lines;
};

const markerLayer = document.createElement("div");
markerLayer.className = "attention-marker-prototype-layer";

const svgNamespace = "http://www.w3.org/2000/svg";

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

const resetMarkerLayer = (): void => {
  markerLayer.replaceChildren();
};

const beginMarkerLayer = (): void => {
  resetMarkerLayer();
  if (!markerLayer.isConnected) document.body.append(markerLayer);
};

interface PressureSegment {
  readonly from: { readonly x: number; readonly y: number };
  readonly to: { readonly x: number; readonly y: number };
  readonly pressure: number;
  readonly delay: number;
  readonly duration: number;
}

interface PressureGesture {
  readonly segments: readonly PressureSegment[];
  readonly duration: number;
}

const driftPressure = (pressure: number, random: () => number): number =>
  Math.max(0.45, Math.min(0.98, pressure * 0.74 + 0.18 + (random() - 0.5) * 0.17));

const pressureDuration = (
  from: { readonly x: number; readonly y: number },
  to: { readonly x: number; readonly y: number },
  pressure: number,
  random: () => number,
): number => {
  // Pressure creates drag: the same force that lays down more pigment also slows the hand.
  const speed = Math.max(0.62, 1.28 - pressure * 0.5 + (random() - 0.5) * 0.08);
  return Math.hypot(to.x - from.x, to.y - from.y) / speed;
};

const pressureZigzag = (
  width: number,
  height: number,
  random: () => number,
  horizontalInset: number,
): PressureGesture => {
  let x = horizontalInset;
  const endX = width - horizontalInset;
  let y = height * (0.72 + random() * 0.1);
  let pressure = 0.62 + random() * 0.15;
  let advanceRhythm = 0.47 + random() * 0.12;
  let movingUp = true;
  let elapsed = 0;
  const segments: PressureSegment[] = [];
  while (x < endX) {
    pressure = driftPressure(pressure, random);
    pressure = Math.max(0.43, Math.min(1, pressure + (random() - 0.5) * 0.08));
    // Tight, slightly irregular horizontal steps make the gesture read like filling an area,
    // rather than drawing a row of separate chevrons.
    advanceRhythm = Math.max(0.38, Math.min(0.66,
      advanceRhythm * 0.66 + 0.16 + (random() - 0.5) * 0.16));
    const nibWidth = height * (0.34 + pressure * 0.2);
    const remaining = endX - x;
    const naturalAdvance = nibWidth * advanceRhythm;
    let advance = Math.min(remaining, naturalAdvance);
    // Never let a downward stroke close the gesture: split its remaining travel so the
    // final stroke, like the first, rises towards the right.
    if (!movingUp && advance >= remaining * 0.75) {
      advance = remaining * (0.4 + random() * 0.1);
    } else if (movingUp && remaining <= naturalAdvance * 1.25) {
      advance = remaining;
    }
    if (advance <= 0) break;
    const next = {
      x: x + advance,
      y: height * (movingUp ? 0.18 + random() * 0.12 : 0.7 + random() * 0.12),
    };
    const from = { x, y };
    const duration = pressureDuration(from, next, pressure, random)
      * (0.52 + random() * 0.12);
    segments.push({ from, to: next, pressure, delay: elapsed, duration });
    // A tiny temporal overlap hides scheduling seams while preserving one visible nib motion.
    elapsed += duration * 0.92;
    x = next.x;
    y = next.y;
    movingUp = !movingUp;
  }
  return { segments, duration: elapsed };
};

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
  const segments: PressureSegment[] = [];
  while (x < endX) {
    pressure = driftPressure(pressure, random);
    drift = Math.max(-1.5, Math.min(1.5, drift * 0.76 + (random() - 0.5) * 0.95));
    const nextX = Math.min(endX, x + 5 + random() * 4.5);
    const next = {
      x: nextX,
      // A quiet rise across the whole gesture, plus small correlated hand drift.
      y: height * (0.59 - 0.15 * ((nextX - endInset) / travel)) + drift,
    };
    const from = { x, y };
    // A broad horizontal marker is pushed more slowly than the narrow zigzag nib.
    const duration = pressureDuration(from, next, pressure, random) * 1.35;
    segments.push({ from, to: next, pressure, delay: elapsed, duration });
    elapsed += duration * 0.94;
    x = next.x;
    y = next.y;
  }
  return { segments, duration: elapsed };
};

const appendPressureNibs = (
  svg: SVGSVGElement,
  gesture: PressureGesture,
  lineDelay: number,
  nibDepth: number,
  widthFor: (pressure: number) => number,
  random: () => number,
): void => {
  const track = document.createElementNS(svgNamespace, "g");
  track.classList.add("attention-marker-prototype-pressure-track");
  const baseTilt = -8 + (random() - 0.5) * 7;
  let previousTilt = baseTilt;
  let previousPressure = gesture.segments[0]?.pressure ?? 0.65;
  gesture.segments.forEach((segment, segmentIndex) => {
    const dx = segment.to.x - segment.from.x;
    const dy = segment.to.y - segment.from.y;
    const length = Math.hypot(dx, dy);
    const sampleCount = Math.max(2, Math.ceil(length / (nibDepth * 0.16)));
    const firstSample = segmentIndex === 0 ? 0 : 1;
    // A small, correlated wrist drift adds life without letting the nib snap to the path angle.
    const segmentTilt = Math.max(baseTilt - 3.2, Math.min(baseTilt + 3.2,
      previousTilt * 0.7 + baseTilt * 0.3 + (random() - 0.5) * 2.8));
    for (let sample = firstSample; sample <= sampleCount; sample += 1) {
      const progress = sample / sampleCount;
      const easedPressure = progress * progress * (3 - 2 * progress);
      const pressure = previousPressure
        + (segment.pressure - previousPressure) * easedPressure;
      const x = segment.from.x + dx * progress;
      const y = segment.from.y + dy * progress;
      const width = widthFor(pressure);
      const tilt = previousTilt + (segmentTilt - previousTilt) * easedPressure;
      const group = document.createElementNS(svgNamespace, "g");
      // Direction changes sharply, while the physical chisel angle only drifts with the wrist.
      group.setAttribute("transform", `translate(${x} ${y}) rotate(${tilt})`);
      const nib = document.createElementNS(svgNamespace, "rect");
      nib.classList.add("attention-marker-prototype-pressure-nib");
      nib.setAttribute("x", String(-nibDepth / 2));
      nib.setAttribute("y", String(-width / 2));
      nib.setAttribute("width", String(nibDepth));
      nib.setAttribute("height", String(width));
      const corner = Math.min(nibDepth, width) * 0.16;
      nib.setAttribute("rx", String(corner));
      nib.setAttribute("ry", String(corner));
      nib.style.animationDelay = `${lineDelay + segment.delay + segment.duration * progress}ms`;
      nib.style.animationDuration = `${Math.max(12, segment.duration / sampleCount * 3.5)}ms`;
      group.append(nib);
      track.append(group);
    }
    previousPressure = segment.pressure;
    previousTilt = segmentTilt;
  });
  svg.append(track);
};

const smoothRibbonPath = (gesture: PressureGesture, height: number): string => {
  const first = gesture.segments[0];
  if (first === undefined) return "";
  const centres = [
    { ...first.from, pressure: first.pressure },
    ...gesture.segments.map((segment) => ({ ...segment.to, pressure: segment.pressure })),
  ];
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
  const bottomForward = centres.map((point, index) => ({
    x: point.x - slant,
    y: point.y + height * (0.26 + smoothedPressure[index]! * 0.32),
  }));
  const bottom = [...bottomForward].reverse();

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

const animateRibbonReveal = (
  svg: SVGSVGElement,
  gesture: PressureGesture,
  lineDelay: number,
): void => {
  if (matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  // One uninterrupted reveal reads as a single swish; the ribbon itself carries the pressure
  // variation, so the animation does not need a separate clock for every sampled point.
  svg.animate([
    { clipPath: "inset(0 100% 0 0)" },
    { clipPath: "inset(0 0 0 0)" },
  ], {
    duration: Math.max(150, Math.min(300, gesture.duration * 0.27)),
    delay: lineDelay,
    easing: "cubic-bezier(0.2, 0.72, 0.25, 1)",
    fill: "both",
  });
};

/** Variant B: pressure-linked zigzag, beginning with an upward stroke. */
const paintSvgUpDown = (target: HTMLElement): void => {
  beginMarkerLayer();
  const replaySeed = Math.floor(performance.now() * 10);
  textLines(target).forEach((line, lineIndex) => {
    const lineHeight = line.bottom - line.top;
    const width = line.right - line.left + 4;
    const height = Math.max(10, lineHeight * 0.68);
    const nibDepth = height * 0.55;
    const host = document.createElement("span");
    host.className = "attention-marker-prototype-svg-host";
    host.style.left = `${line.left + scrollX - 2}px`;
    host.style.top = `${line.top + scrollY + lineHeight * 0.16}px`;
    host.style.width = `${width}px`;
    host.style.height = `${height}px`;
    const svg = document.createElementNS(svgNamespace, "svg");
    svg.classList.add("attention-marker-prototype-updown");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");

    const lineDelay = Math.min(lineIndex * 70, 240);
    const random = randomSource(replaySeed + lineIndex * 7_919 + Math.round(width * 17));
    const gesture = pressureZigzag(width, height, random, nibDepth * 0.5);
    appendPressureNibs(svg, gesture, lineDelay, nibDepth, (pressure) =>
      height * (0.16 + pressure * 0.74), random);
    host.append(svg);
    markerLayer.append(host);
  });
};

/** Variant C: a broad, pressure-linked SVG sweep. It holds; there is no fade-out animation. */
const paintSvgNaturalSweep = (target: HTMLElement): void => {
  beginMarkerLayer();
  const replaySeed = Math.floor(performance.now() * 10);
  textLines(target).forEach((line, lineIndex) => {
    const lineHeight = line.bottom - line.top;
    const height = Math.max(15, lineHeight * 1.08);
    const textWidth = line.right - line.left;
    const random = randomSource(replaySeed + lineIndex * 10_007 + Math.round(textWidth * 19));
    // Each pass starts and lifts off at a slightly different distance beyond the glyph run.
    const leftOvershoot = height * (0.28 + random() * 0.14);
    const rightOvershoot = height * (0.3 + random() * 0.16);
    const width = textWidth + leftOvershoot + rightOvershoot;
    const endInset = Math.min(height * 0.32, width * 0.2);
    const host = document.createElement("span");
    host.className = "attention-marker-prototype-svg-host";
    host.style.left = `${line.left + scrollX - leftOvershoot}px`;
    host.style.top = `${line.top + scrollY - lineHeight * 0.04}px`;
    host.style.width = `${width}px`;
    host.style.height = `${height}px`;
    const svg = document.createElementNS(svgNamespace, "svg");
    svg.classList.add("attention-marker-prototype-natural-sweep");
    svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
    svg.setAttribute("preserveAspectRatio", "none");
    const lineDelay = Math.min(lineIndex * 90, 280);
    const gesture = pressureSweep(width, height, random, endInset);
    const ribbon = document.createElementNS(svgNamespace, "path");
    ribbon.classList.add("attention-marker-prototype-ribbon");
    ribbon.setAttribute("d", smoothRibbonPath(gesture, height));
    svg.append(ribbon);
    host.append(svg);
    markerLayer.append(host);
    animateRibbonReveal(svg, gesture, lineDelay);
  });
};

interface AttentionPrototypeTarget {
  readonly element: HTMLElement;
  readonly index: number;
  readonly total: number;
}

/** Mounts only for an explicit local prototype URL; the ordinary page remains untouched. */
export const mountAttentionMotionPrototype = (
  selectTarget: (delta: number) => AttentionPrototypeTarget | null,
): void => {
  if (!prototypeRequested()) return;

  const requested = new URLSearchParams(location.search).get("variant");
  let current: AttentionMotionVariant = isVariant(requested) ? requested : "svg";

  const shell = document.createElement("aside");
  shell.className = "attention-motion-prototype";
  shell.setAttribute("aria-label", "Attention motion prototype");

  const previous = document.createElement("button");
  previous.type = "button";
  previous.textContent = "←";
  previous.setAttribute("aria-label", "Previous attention motion");

  const label = document.createElement("button");
  label.type = "button";
  label.className = "attention-motion-prototype-label";
  label.title = "Replay this motion";

  const next = document.createElement("button");
  next.type = "button";
  next.textContent = "→";
  next.setAttribute("aria-label", "Next attention motion");

  const previousTarget = document.createElement("button");
  previousTarget.type = "button";
  previousTarget.className = "attention-motion-prototype-target-previous";
  previousTarget.textContent = "↑";
  previousTarget.setAttribute("aria-label", "Previous text block");

  const targetPosition = document.createElement("span");
  targetPosition.className = "attention-motion-prototype-target-position";
  targetPosition.setAttribute("aria-live", "polite");
  targetPosition.textContent = "text —";

  const nextTarget = document.createElement("button");
  nextTarget.type = "button";
  nextTarget.textContent = "↓";
  nextTarget.setAttribute("aria-label", "Next text block");

  const replay = document.createElement("button");
  replay.type = "button";
  replay.className = "attention-motion-prototype-replay";
  replay.textContent = "replay";

  shell.append(previous, label, next, previousTarget, targetPosition, nextTarget, replay);
  document.body.append(shell);

  const replayCurrent = (targetDelta = 0): void => {
    resetMarkerLayer();
    const target = selectTarget(targetDelta);
    if (target === null) {
      targetPosition.textContent = "text 0/0";
      return;
    }
    targetPosition.textContent = `text ${target.index + 1}/${target.total}`;
    requestAnimationFrame(() => {
      if (current === "svg") paintSvgUpDown(target.element);
      else paintSvgNaturalSweep(target.element);
    });
  };

  const paint = (variant: AttentionMotionVariant): void => {
    current = variant;
    document.body.dataset["attentionMotion"] = variant;
    label.textContent = `${letters[variant]} — ${names[variant]}`;
    replaceVariant(variant);
    replayCurrent();
  };

  const cycle = (delta: number): void => {
    const index = variants.indexOf(current);
    paint(variants[(index + delta + variants.length) % variants.length]!);
  };

  previous.addEventListener("click", () => cycle(-1));
  next.addEventListener("click", () => cycle(1));
  previousTarget.addEventListener("click", () => replayCurrent(-1));
  nextTarget.addEventListener("click", () => replayCurrent(1));
  label.addEventListener("click", () => replayCurrent());
  replay.addEventListener("click", () => replayCurrent());
  document.addEventListener("keydown", (event) => {
    if (!(["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"] as const).includes(
      event.key as "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown",
    )) return;
    const target = event.target;
    if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement
      || (target instanceof HTMLElement && target.isContentEditable)) return;
    event.preventDefault();
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      cycle(event.key === "ArrowLeft" ? -1 : 1);
    } else {
      replayCurrent(event.key === "ArrowUp" ? -1 : 1);
    }
  });

  paint(current);
};
