import { readAvatar, seatAvatarsOf, type TxnFile } from "@zettel/collaboration";
import { initialOf } from "./mention-menu.ts";

// A SEAT'S PICTURE, AS THIS PAGE'S RECORD SAYS IT (ADR 030). The picture travels in the record as a
// `meta.avatar` claim on the seat's own transaction, so every replica draws the same face; the
// files handed to the browser are already unsealed views, so a sealed record reads like any other.
// One provider per page -- the record the page is showing -- bound where its `Client` is built.
// Read at paint time rather than pushed: every surface that draws a seat already repaints when a
// write arrives, and a stamp only ever arrives with a write.

let source: () => readonly TxnFile[] = () => [];
let cacheKey: string | null = null;
let cached: ReadonlyMap<string, string> = new Map();

/** Bind the files of the record this page is showing. A record swap binds its own. */
export const bindSeatAvatars = (files: () => readonly TxnFile[]): void => {
  source = files;
  cacheKey = null;
};

/** The seat's picture as a drawable data uri, or null (none, cleared, or not drawable). */
export const avatarOf = (seat: string): string | null => {
  const files = source();
  // Files only ever arrive, so the count plus the newest name is a sufficient change key.
  const key = `${files.length}\0${files.at(-1)?.name ?? ""}`;
  if (key !== cacheKey) {
    cached = seatAvatarsOf(files);
    cacheKey = key;
  }
  return readAvatar(cached.get(seat));
};

/**
 * Fill a seat's mark: its picture when one reads, its initial otherwise. An image that fails to
 * decode falls back to the initial. `<img>` never runs SVG script; the page CSP admits `data:`.
 * The mark's own square, colour and status decorations are the caller's and stay untouched.
 */
export const paintSeatInitial = (el: HTMLElement, seat: string, avatar: string | null = avatarOf(seat)): void => {
  const initial = initialOf(seat);
  const fallBack = (): void => {
    el.textContent = initial;
    delete el.dataset["avatar"];
  };
  if (avatar === null) { fallBack(); return; }
  const img = el.ownerDocument.createElement("img");
  img.className = "seat-avatar";
  img.alt = "";
  img.draggable = false;
  img.addEventListener("error", fallBack, { once: true });
  img.src = avatar;
  el.replaceChildren(img);
  el.dataset["avatar"] = "";
};
