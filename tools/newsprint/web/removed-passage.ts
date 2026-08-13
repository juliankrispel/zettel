import { h, render } from "preact";
import { RemovedPassageView } from "./removed-passage-view.tsx";

export { REMOVED_PASSAGE_SENTENCE } from "./removed-passage-view.tsx";

export const createRemovedPassagePresenter = (opts: {
  readonly host: HTMLElement;
  readonly locate: (position: number) => HTMLElement | null;
}): {
  show(position: number): void;
  clear(): void;
  destroy(): void;
} => {
  const clear = (): void => {
    render(null, opts.host);
    opts.host.hidden = true;
  };
  return {
    show(position) {
      opts.locate(position)?.scrollIntoView({ behavior: "smooth", block: "center" });
      render(h(RemovedPassageView, {}), opts.host);
      opts.host.hidden = false;
    },
    clear,
    destroy: clear,
  };
};
