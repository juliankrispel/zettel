// @vitest-environment jsdom
import { afterEach, expect, test, vi } from "vitest";
import { createPassageMarker } from "./passage-marker.ts";

interface FakeHighlight {
  readonly ranges: readonly AbstractRange[];
}

interface AnimationCall {
  readonly target: HTMLElement;
  readonly keyframes: Keyframe[];
  readonly options?: number | KeyframeAnimationOptions;
  readonly animation: Animation;
}

const restoreProperty = (owner: object, name: string, descriptor: PropertyDescriptor | undefined): void => {
  if (descriptor === undefined) delete (owner as Record<string, unknown>)[name];
  else Object.defineProperty(owner, name, descriptor);
};

const installHighlightApi = (): {
  readonly highlights: Map<string, FakeHighlight>;
  readonly restore: () => void;
} => {
  const cssDescriptor = Object.getOwnPropertyDescriptor(window, "CSS");
  const highlightDescriptor = Object.getOwnPropertyDescriptor(window, "Highlight");
  const highlights = new Map<string, FakeHighlight>();
  class Highlight {
    readonly ranges: readonly AbstractRange[];
    constructor(...ranges: AbstractRange[]) { this.ranges = ranges; }
  }
  Object.defineProperty(window, "CSS", {
    configurable: true,
    value: { highlights },
  });
  Object.defineProperty(window, "Highlight", {
    configurable: true,
    value: Highlight,
  });
  return {
    highlights,
    restore: () => {
      restoreProperty(window, "CSS", cssDescriptor);
      restoreProperty(window, "Highlight", highlightDescriptor);
    },
  };
};

const captureAnimations = (): {
  readonly calls: AnimationCall[];
  readonly restore: () => void;
} => {
  const descriptor = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "animate");
  const calls: AnimationCall[] = [];
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: function (
      keyframes: Keyframe[] | PropertyIndexedKeyframes | null,
      options?: number | KeyframeAnimationOptions,
    ): Animation {
      const animation = { cancel: vi.fn(), onfinish: null } as unknown as Animation;
      calls.push({ target: this as HTMLElement, keyframes: keyframes as Keyframe[], options, animation });
      return animation;
    },
  });
  return {
    calls,
    restore: () => restoreProperty(HTMLElement.prototype, "animate", descriptor),
  };
};

afterEach(() => {
  document.body.replaceChildren();
});

test("an element arrival animates that element through one native CSS highlight", () => {
  const api = installHighlightApi();
  const animations = captureAnimations();
  const target = document.createElement("p");
  target.textContent = "A wrapped passage needs no private drawing layer";
  document.body.append(target);

  try {
    const marker = createPassageMarker();
    marker.mark(target);

    expect(animations.calls).toHaveLength(1);
    expect(animations.calls[0]!.target).toBe(target);
    expect(animations.calls[0]!.keyframes).toEqual([
      { "--passage-highlight-alpha": "0", offset: 0 },
      { "--passage-highlight-alpha": "0.58", offset: 0.1 },
      { "--passage-highlight-alpha": "0.58", offset: 0.8 },
      { "--passage-highlight-alpha": "0", offset: 1 },
    ]);
    const highlight = api.highlights.get("passage-arrival");
    expect(highlight?.ranges).toHaveLength(1);
    expect((highlight!.ranges[0] as Range).toString()).toBe(target.textContent);
    expect(document.querySelector(".passage-marker-layer, .passage-marker-line, svg")).toBeNull();
    marker.destroy();
    expect(api.highlights.has("passage-arrival")).toBe(false);
  } finally {
    animations.restore();
    api.restore();
  }
});

test("a range arrival paints only that range without wrapping or mutating editor DOM", () => {
  const api = installHighlightApi();
  const animations = captureAnimations();
  const target = document.createElement("p");
  target.textContent = "before exact words after";
  document.body.append(target);
  const text = target.firstChild as Text;
  const range = document.createRange();
  range.setStart(text, 7);
  range.setEnd(text, 18);
  const child = target.firstChild;

  try {
    const marker = createPassageMarker();
    marker.mark(range);

    expect(animations.calls).toHaveLength(1);
    expect(animations.calls[0]!.target).toBe(target);
    expect((api.highlights.get("passage-arrival")!.ranges[0] as Range).toString()).toBe("exact words");
    expect(target.childNodes).toHaveLength(1);
    expect(target.firstChild).toBe(child);
    expect(target.innerHTML).toBe("before exact words after");
    marker.destroy();
  } finally {
    animations.restore();
    api.restore();
  }
});

test("a new arrival cancels and replaces the previous highlight", () => {
  const api = installHighlightApi();
  const animations = captureAnimations();
  const first = document.createElement("p");
  first.textContent = "First passage";
  const second = document.createElement("p");
  second.textContent = "Second passage";
  document.body.append(first, second);

  try {
    const marker = createPassageMarker();
    marker.mark(first);
    const firstAnimation = animations.calls[0]!.animation;
    const firstHighlight = api.highlights.get("passage-arrival");
    marker.mark(second);

    expect(firstAnimation.cancel).toHaveBeenCalledOnce();
    expect(api.highlights.get("passage-arrival")).not.toBe(firstHighlight);
    expect((api.highlights.get("passage-arrival")!.ranges[0] as Range).toString()).toBe("Second passage");
    expect(animations.calls.at(-1)!.target).toBe(second);
    marker.destroy();
  } finally {
    animations.restore();
    api.restore();
  }
});

test("the completed animation removes the native highlight", () => {
  const api = installHighlightApi();
  const animations = captureAnimations();
  const target = document.createElement("p");
  target.textContent = "A marked passage";
  document.body.append(target);

  try {
    const marker = createPassageMarker();
    marker.mark(target);

    expect(api.highlights.has("passage-arrival")).toBe(true);
    (animations.calls[0]!.animation.onfinish as unknown as () => void)();
    expect(api.highlights.has("passage-arrival")).toBe(false);
    marker.destroy();
  } finally {
    animations.restore();
    api.restore();
  }
});
