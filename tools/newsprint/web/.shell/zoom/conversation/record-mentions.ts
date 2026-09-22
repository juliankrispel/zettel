import { pid } from "@zettel/model";
import { CLASS_FOR, linksInBlock, outcomeFor } from "../../../../../zettel-cli/src/links.ts";
import { refusalFor, resolve, type Shelf } from "../../../../../zettel-cli/src/shelf-names.ts";

/** Decorate the escaped reply HTML, so marks and block wrappers keep their existing renderer. */
export const renderRecordMentions = (body: HTMLElement, shelf: Shelf): void => {
  const doc = body.ownerDocument;
  for (const block of body.querySelectorAll("p, h1, h2, h3, li, blockquote, pre, .margin-option, .margin-ruling")) {
    const walker = doc.createTreeWalker(block, NodeFilter.SHOW_TEXT);
    const runs: { node: Text; from: number; to: number; object: boolean }[] = [];
    let text = "";
    while (walker.nextNode()) {
      const node = walker.currentNode as Text;
      const from = text.length;
      text += node.data;
      runs.push({ node, from, to: text.length,
        object: node.parentElement?.closest(".mention, a, button, .margin-option-recommended") !== null });
    }
    // These are view-local coordinates: every DOM code unit maps to itself. Seat chips and
    // existing controls are objects to the scanner, so a name cannot bridge across one.
    const links = linksInBlock({
      handle: "reply-view", markerId: pid("reply-view", 0), blockType: block.tagName,
      text, rendered: text, author: "", textOnly: runs.every(run => !run.object),
      markerOffset: 0, from: 0, to: text.length, parent: undefined,
      inlineSegments: runs.map(run => ({ object: run.object, displayFrom: run.from,
        displayTo: run.to, recordFrom: run.from, recordTo: run.to })),
    });
    const rangeFor = (from: number, to: number): Range => {
      const first = runs.find(run => run.from <= from && from < run.to)!;
      const last = runs.find(run => run.from < to && to <= run.to)!;
      const range = doc.createRange();
      range.setStart(first.node, from - first.from);
      range.setEnd(last.node, to - last.from);
      return range;
    };
    // Work backwards so removing brackets never shifts a later occurrence's coordinates.
    for (const link of links.toReversed()) {
      if (link.site.kind !== "block") continue;
      const outcome = outcomeFor(shelf, link.name);
      const { from, to } = link.site;
      const range = rangeFor(from, to);
      // Only a single answer earns a door. Refusals keep the author's brackets and the editor's
      // hover explanation, without turning a click into a guess (or an offer to create).
      if (outcome.kind !== "resolved") {
        const literal = doc.createElement("span");
        literal.className = CLASS_FOR[outcome.kind];
        literal.title = outcome.kind === "dangling" ? "no record by this name"
          : refusalFor(resolve(shelf, link.name)) ?? "";
        literal.style.cursor = "text";
        literal.append(range.extractContents());
        range.insertNode(literal);
        continue;
      }
      const mention = doc.createElement("button");
      mention.type = "button";
      mention.className = "record-link";
      mention.dataset["record"] = outcome.doc.name;
      mention.title = outcome.doc.name;
      mention.style.cssText = "border: 0; background: none; padding: 0; font: inherit; cursor: pointer; color: var(--ink); text-decoration-line: underline; text-decoration-color: var(--ink-muted); text-decoration-thickness: 1px";
      // Keep the whole range alive while removing its brackets. Cloning only the name loses a
      // mark whose boundary sits between the name and a bracket (e.g. <strong>[[name</strong>]]).
      const opening = rangeFor(from, from + 2);
      const closing = rangeFor(to - 2, to);
      closing.deleteContents();
      opening.deleteContents();
      mention.append(range.extractContents());
      range.insertNode(mention);
    }
  }
};
