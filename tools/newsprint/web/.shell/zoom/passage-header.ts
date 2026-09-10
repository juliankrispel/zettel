// Both levels share this frame. The words remain in the inert editor; its aperture owns paint.
import type { SentenceContext } from "./conversation/context.ts";

export interface PassageHeader {
  render(context: SentenceContext | null): void;
  destroy(): void;
}

export const mountPassageHeader = (host: HTMLElement): PassageHeader => {
  host.hidden = true;
  const clear = (): void => {
    host.hidden = true;
    host.removeAttribute("aria-label");
    host.replaceChildren();
  };
  return {
    render(context) {
      if (context === null) { clear(); return; }
      if (host.children.length === 0) {
        const slot = host.ownerDocument.createElement("div");
        slot.className = "zoom-convo-head";
        slot.setAttribute("aria-hidden", "true");
        const rule = host.ownerDocument.createElement("hr");
        rule.className = "zoom-convo-rule";
        host.replaceChildren(slot, rule);
      }
      host.setAttribute("role", "region");
      host.setAttribute("aria-label", context.passage);
      host.hidden = false;
    },
    destroy: clear,
  };
};
