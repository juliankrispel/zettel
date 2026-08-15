// tools/newsprint/web/record-links-adapter.ts
//
// Hover and click for record links. A Decoration carries only a className, so everything richer
// than "which of three treatments" lives here — and that constraint is exactly what keeps the
// reading unable to write: the only thing this does is re-resolve a name against an in-memory
// shelf and set a title.
import { CLASS_FOR, linkMatches, outcomeFor } from "../../zettel-cli/src/links.ts";
import { refusalFor, resolve, type Shelf } from "../../zettel-cli/src/shelf-names.ts";

/**
 * What this span is a link TO — or nothing, when that question has no single answer.
 *
 * ONE SCANNER, HERE TOO. This used to run a private `/^\[\[(.*)\]\]$/su` of its own, and that
 * second definition of "what a link looks like" is what made the following possible. The renderer
 * COALESCES adjacent runs that share a class string (`buildClassAt`/`mergeInline`, pinned as
 * correct by render-decoration.test.ts), so two adjacent links of the same outcome are ONE span:
 *
 *     <span class="record-link">[[margin]][[other]]</span>
 *
 * A greedy `.*` between the outer brackets matched that whole thing and reported the name
 * `margin]][[other` — so the hover said "no record by this name" about two names that both
 * resolve, and a click OFFERED TO CREATE a record nobody had typed. An invented name is worse
 * than no name: absence refuses, it never substitutes.
 *
 * `linkMatches` is the scanner the decorations themselves were built with, so this cannot drift
 * from what is on screen. Three answers, not two, because the two refusals are not the same fact:
 * `none` is "this is not a link span", `several` is "it is, and no single name is the truth about
 * it" — and only the second is worth telling a reader about.
 */
type Held =
  | { readonly kind: "one"; readonly name: string }
  /**
   * Several links, drawn as one underline. A refusal that KNOWS WHY, so the hover can say so —
   * both names are genuinely there and genuinely underlined, and a reader deserves a sentence
   * rather than the silence a bare `null` would give them. What they do not get is a guess about
   * which one they meant.
   */
  | { readonly kind: "several"; readonly count: number }
  | { readonly kind: "none" };

const heldBy = (span: HTMLElement): Held => {
  const text = span.textContent ?? "";
  const found = linkMatches(text);
  if (found.length > 1) return { kind: "several", count: found.length };
  const only = found[0];
  if (only === undefined) return { kind: "none" };
  // The span must BE the link. A partial match would mean this element is not what the decoration
  // drew, and naming it anyway is the same guess in a different costume.
  return only.from === 0 && only.to === text.length ? { kind: "one", name: only.name } : { kind: "none" };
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
    const held = heldBy(span);
    // Silence for something that is not a link span; a sentence for one this cannot name.
    if (held.kind === "several") {
      span.title = `${held.count} record links are drawn as one underline here, so this cannot name just one`;
      return;
    }
    if (held.kind === "none") return;
    span.title = titleFor(shelf, held.name);
  };

  const onClick = (event: Event): void => {
    const span = linkUnder(event.target);
    const shelf = opts.shelf();
    if (span === null || shelf === null) return;
    // A span this cannot name is a span this cannot navigate or offer. It keeps the browser's own
    // default (nothing, for a `<span>`) rather than inventing a destination.
    const held = heldBy(span);
    if (held.kind !== "one") return;
    const name = held.name;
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
