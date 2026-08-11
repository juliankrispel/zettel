// @vitest-environment jsdom
import { afterEach, expect, test } from "vitest";
import { createPassageMarker } from "./passage-marker.ts";

afterEach(() => {
  document.body.replaceChildren();
});

test("marking a second passage removes the first passage's mark", () => {
  const firstTarget = document.createElement("p");
  firstTarget.textContent = "First passage";
  const secondTarget = document.createElement("p");
  secondTarget.textContent = "Second passage";
  document.body.append(firstTarget, secondTarget);

  const originalGetClientRects = Range.prototype.getClientRects;
  Range.prototype.getClientRects = () => [new DOMRect(24, 40, 120, 24)] as unknown as DOMRectList;
  try {
    const marker = createPassageMarker();

    marker.mark(firstTarget);
    const firstMark = document.querySelector<HTMLElement>("[data-passage-marker-line]");
    expect(firstMark).not.toBeNull();

    marker.mark(secondTarget);

    expect(firstMark?.isConnected).toBe(false);
    expect(document.querySelectorAll("[data-passage-marker-line]")).toHaveLength(1);
    marker.destroy();
  } finally {
    Range.prototype.getClientRects = originalGetClientRects;
  }
});

test("the completed swish lingers, then fades out and removes its geometry", () => {
  const target = document.createElement("p");
  target.textContent = "A marked passage";
  document.body.append(target);

  const originalGetClientRects = Range.prototype.getClientRects;
  const originalAnimate = HTMLElement.prototype.animate;
  const originalSvgAnimate = SVGElement.prototype.animate;
  const layerAnimations: Array<{
    readonly keyframes: Keyframe[];
    readonly animation: Animation;
  }> = [];
  const sweepAnimations: Array<KeyframeAnimationOptions> = [];
  Range.prototype.getClientRects = () => [new DOMRect(24, 40, 120, 24)] as unknown as DOMRectList;
  Object.defineProperty(HTMLElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: function (keyframes: Keyframe[] | PropertyIndexedKeyframes | null): Animation {
      const animation = { cancel() {}, onfinish: null } as unknown as Animation;
      if ((this as HTMLElement).classList.contains("passage-marker-layer")) {
        layerAnimations.push({ keyframes: keyframes as Keyframe[], animation });
      }
      return animation;
    },
  });
  Object.defineProperty(SVGElement.prototype, "animate", {
    configurable: true,
    writable: true,
    value: (_keyframes: Keyframe[] | PropertyIndexedKeyframes | null, options?: number | KeyframeAnimationOptions) => {
      sweepAnimations.push(options as KeyframeAnimationOptions);
      return { cancel() {} } as Animation;
    },
  });

  try {
    const marker = createPassageMarker();
    marker.mark(target);

    expect(layerAnimations).toHaveLength(1);
    expect(sweepAnimations).toHaveLength(1);
    expect(sweepAnimations[0]).toMatchObject({
      duration: 240,
      easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    });
    expect(layerAnimations[0]!.keyframes.at(-1)).toMatchObject({ opacity: 0 });
    expect(document.querySelectorAll("[data-passage-marker-line]")).toHaveLength(1);

    (layerAnimations[0]!.animation.onfinish as unknown as () => void)();
    expect(document.querySelectorAll("[data-passage-marker-line]")).toHaveLength(0);
    marker.destroy();
  } finally {
    Range.prototype.getClientRects = originalGetClientRects;
    if (originalAnimate === undefined) delete (HTMLElement.prototype as Partial<HTMLElement>)["animate"];
    else HTMLElement.prototype.animate = originalAnimate;
    if (originalSvgAnimate === undefined) delete (SVGElement.prototype as Partial<SVGElement>)["animate"];
    else SVGElement.prototype.animate = originalSvgAnimate;
  }
});
