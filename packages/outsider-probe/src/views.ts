import { view } from "@zettel/editor";
import { calloutDef, highlightDef } from "./definitions.js";

export type Tone = "info" | "warn";

// `<aside class="callout" data-tone=…>` with a button that flips the tone, drawn only in an editor. The block's own text
// and its child blocks are put after the button by Zettel; naming the aside as the text's place keeps that text a line of
// its own, even when it is empty and blocks follow, so the caret can go there.
export const callout = view(calloutDef, (attrs, ctx) => {
  const tone: Tone = attrs.tone ?? "info";
  const aside = document.createElement("aside");
  aside.className = "callout";
  aside.dataset["tone"] = tone;
  if (!ctx.editable) return aside;
  ctx.text(aside);
  const flip = document.createElement("button");
  flip.type = "button";
  flip.className = "callout-tone";
  flip.textContent = tone;
  flip.addEventListener("click", () => ctx.setAttr("tone", tone === "info" ? "warn" : "info"));
  aside.append(flip);
  return aside;
}, {
  fromHtml: (el) => el.tagName === "ASIDE" && el.classList.contains("callout") ? { tone: el.dataset["tone"] } : null,
});

// `<mark data-color=…>`; a pasted `<mark>` without a colour reads as yellow.
export const highlight = view(highlightDef, (color) => {
  const mark = document.createElement("mark");
  mark.dataset["color"] = color;
  return mark;
}, {
  fromHtml: (el) => el.tagName === "MARK" ? el.dataset["color"] || "yellow" : null,
});
