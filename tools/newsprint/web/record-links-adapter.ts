// tools/newsprint/web/record-links-adapter.ts
//
// Hover and click for record links. A Decoration carries only a className, so everything richer
// than "which of three treatments" lives here — and that constraint is exactly what keeps the
// reading unable to write: the only thing this does is re-resolve a name against an in-memory
// shelf and set a title.
import { CLASS_FOR, outcomeFor } from "../../zettel-cli/src/links.ts";
import { refusalFor, resolve, type Shelf } from "../../zettel-cli/src/shelf-names.ts";

const NAME = /^\[\[(.*)\]\]$/su;

const nameOf = (span: HTMLElement): string | null => {
  const matched = NAME.exec(span.textContent ?? "");
  return matched === null ? null : matched[1]!.trim();
};

const titleFor = (shelf: Shelf, name: string): string => {
  const outcome = outcomeFor(shelf, name);
  if (outcome.kind === "resolved") return outcome.doc.name;
  if (outcome.kind === "dangling") return "no record by this name";
  // One refusal text, shared with the CLI and the server, so all three say the same thing.
  return refusalFor(resolve(shelf, name)) ?? "several records answer to this name";
};

export const installRecordLinks = (host: HTMLElement, opts: {
  shelf: () => Shelf | null;
  navigate: (name: string) => void;
  /** Offers to create. Never creates — birth is a deliberate act. */
  offerCreate: (offer: { name: string; sameNamedFile: string | null }) => void;
}): (() => void) => {
  const linkUnder = (target: EventTarget | null): HTMLElement | null => {
    if (!(target instanceof Element)) return null;
    return target.closest(`.${CLASS_FOR.resolved}, .${CLASS_FOR.dangling}, .${CLASS_FOR.ambiguous}`) as HTMLElement | null;
  };

  const onOver = (event: Event): void => {
    const span = linkUnder(event.target);
    const shelf = opts.shelf();
    if (span === null || shelf === null) return;
    const name = nameOf(span);
    if (name === null) return;
    span.title = titleFor(shelf, name);
  };

  const onClick = (event: Event): void => {
    const span = linkUnder(event.target);
    const shelf = opts.shelf();
    if (span === null || shelf === null) return;
    const name = nameOf(span);
    if (name === null) return;
    const outcome = outcomeFor(shelf, name);
    if (outcome.kind === "resolved") { event.preventDefault(); opts.navigate(outcome.doc.name); return; }
    // Ambiguous picks nothing, and the hover already named the candidates.
    if (outcome.kind === "ambiguous") return;
    event.preventDefault();
    opts.offerCreate({ name, sameNamedFile: null });
  };

  host.addEventListener("mouseover", onOver);
  host.addEventListener("click", onClick);
  return () => {
    host.removeEventListener("mouseover", onOver);
    host.removeEventListener("click", onClick);
  };
};
