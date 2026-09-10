// Live record changes only. Navigation resets this seam; travel.ts keeps its synchronous paint.
export const mountDepartures = (host: HTMLElement) => {
  let initialized = false;
  let pending: (() => void) | null = null;
  let afterPaint: (() => void) | null = null;
  let leaving: { element: HTMLElement; inert: boolean; animations: Animation[] }[] = [];

  const cancel = (): void => {
    pending = null;
    for (const { element, inert, animations } of leaving) {
      delete element.dataset["leaving"];
      element.inert = inert;
      for (const animation of animations) animation.cancel();
    }
    leaving = [];
  };

  const paint = (handles: readonly string[], render: () => void): void => {
    const next = new Set(handles);
    // Undo or a changed parent can bring a leaving turn back before it has gone.
    if (leaving.some(({ element }) => next.has(element.dataset["handle"]!))) cancel();
    if (pending !== null) {
      pending = () => paint(handles, render);
      return;
    }
    const outgoing = initialized ? [...host.querySelectorAll<HTMLElement>(".zoom-turn[data-handle]")]
      .filter((el) => !next.has(el.dataset["handle"]!)) : [];
    initialized = true;
    if (host.ownerDocument.defaultView?.matchMedia?.("(prefers-reduced-motion: reduce)").matches !== true) {
      for (const element of outgoing) {
        // A day rule belongs to the turn immediately after it. Close that space with the turn.
        const rule = element.previousElementSibling;
        const elements = rule instanceof HTMLElement && rule.matches(".zoom-day-rule") ? [rule, element] : [element];
        for (const el of elements) {
          const inert = el.inert;
          el.inert = true;
          el.dataset["leaving"] = "";
          const animations = el.getAnimations?.() ?? [];
          leaving.push({ element: el, inert, animations });
        }
      }
    }
    const animations = leaving.flatMap((entry) => entry.animations);
    if (animations.length === 0) {
      cancel();
      render();
      const done = afterPaint;
      afterPaint = null;
      done?.();
      return;
    }
    const batch = leaving;
    pending = () => paint(handles, render);
    // Cancellation also settles the promises. Identity guards a superseded batch from painting.
    void Promise.all(animations.map((animation) => animation.finished.catch(() => {}))).then(() => {
      if (leaving !== batch) return;
      const latest = pending;
      for (const { element } of batch) element.remove();
      cancel();
      latest?.();
    });
  };

  return {
    paint,
    // Sending scrolls to the NEW last turn, which a held paint has not inserted yet.
    afterPaint: (run: () => void) => { if (pending === null) run(); else afterPaint = run; },
    reset: () => { cancel(); initialized = false; afterPaint = null; },
  };
};
