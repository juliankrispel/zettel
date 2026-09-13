import { renderLoading } from "./loading.ts";

// Record travel holds the real mounted page through departure. No snapshots or shared element.
type RecordDirection = "forward" | "back";

export const mountRecordTravel = (host: HTMLElement, settled = (): void => {}) => {
  const win = host.ownerDocument.defaultView!;
  const status = host.ownerDocument.createElement("p");
  host.after(status);
  status.id = "zoom-record-status";
  status.hidden = true;
  let direction: RecordDirection = "forward";
  let animations: Animation[] = [];
  let generation = 0;
  const wasInert = host.inert;
  const elements = (): HTMLElement[] => [...host.children]
    .filter((el): el is HTMLElement => el instanceof win.HTMLElement && !el.hidden);
  const cancel = (): void => {
    generation++;
    for (const animation of animations) animation.cancel();
    animations = [];
  };
  const run = (arriving: boolean): Promise<void> => {
    // Read an interrupted arrival BEFORE cancelling it; the same original nodes now depart.
    const frames = elements().map((el) => {
      const style = win.getComputedStyle(el);
      return { el, translate: style.translate, opacity: style.opacity };
    });
    cancel();
    if (win.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return Promise.resolve();
    const root = win.getComputedStyle(host.ownerDocument.documentElement);
    const ms = (token: string): number => {
      const raw = root.getPropertyValue(token).trim();
      return Number.parseFloat(raw) * (raw.endsWith("ms") ? 1 : 1000) || 0;
    };
    const duration = ms("--travel");
    if (duration === 0) return Promise.resolve();
    const fade = ms("--tint");
    const drift = Number.parseFloat(root.getPropertyValue("--drift"));
    const sign = direction === "forward" ? 1 : -1;
    for (const { el, translate, opacity } of frames) {
      animations.push(el.animate([
        { translate: arriving ? `${sign * drift}px` : translate },
        { translate: arriving ? "0px" : `${-sign * drift}px` },
      ], { duration, easing: root.getPropertyValue("--ease-travel").trim(), fill: "both" }));
      // Keep departing ink fully visible through halfway. Only the last --tint fades it away.
      animations.push(el.animate([
        { opacity: arriving ? 0 : opacity }, { opacity: arriving ? 1 : 0 },
      ], { duration: fade, delay: arriving ? 0 : duration - fade,
        easing: root.getPropertyValue("--ease").trim(), fill: "both" }));
    }
    return Promise.all(animations.map((animation) => animation.finished.catch(() => {}))).then(() => {});
  };
  return {
    async leave(name: string, nextDirection: RecordDirection): Promise<void> {
      direction = nextDirection;
      host.inert = true;
      host.setAttribute("aria-busy", "true");
      status.removeAttribute("role");
      renderLoading(status, `Opening record ${name}`);
      // A second request during the network gap only changes the destination's name.
      if (host.hasAttribute("data-record-pending")) { cancel(); return; }
      const done = run(false);
      const mine = generation;
      await done;
      if (mine !== generation) return;
      host.dataset["recordPending"] = "";
      status.hidden = false;
      cancel();
    },
    arrive(): void {
      delete host.dataset["recordPending"];
      status.hidden = true;
      const done = run(true);
      const mine = generation;
      const finish = (): void => {
        if (mine !== generation) return;
        cancel();
        host.removeAttribute("aria-busy");
        host.inert = wasInert;
        settled();
      };
      if (animations.length === 0) finish();
      else void done.then(finish);
    },
    fail(reason: string): void {
      cancel();
      host.dataset["recordPending"] = "";
      host.removeAttribute("aria-busy");
      host.inert = wasInert;
      status.hidden = false;
      status.setAttribute("role", "status");
      status.textContent = `Could not open record: ${reason}. Choose a record or go Back to try again.`;
    },
    destroy(): void {
      cancel();
      delete host.dataset["recordPending"];
      host.removeAttribute("aria-busy");
      host.inert = wasInert;
      status.remove();
    },
  };
};
