// tools/newsprint/web/reply-editor.ts
//
// ONE PLACE A REPLY SURFACE IS BORN.
//
// Two surfaces carry `REPLY_FEATURES`: the composer (a new reply) and the in-turn editor (an
// existing one, opened for edit). They mounted their editors with byte-identical options and no
// shared constructor, which is how the first cut of "bound every door" gated one of them and not
// the other -- and it gated the INERT one. The composer cannot type a list until Task 10 opens
// its block vocabulary; the in-turn editor seeds directly from saved reply blocks, so a list
// arrives as a real list and Tab could otherwise nest it into a shape the builder refuses.
//
// The lesson was not "check the other file". A checklist would have to be re-run every time a
// fourth reply surface is written. So this is the house law instead: DELEGATE SO ABSENCE IS
// UNCONSTRUCTIBLE, DON'T GUARD. A reply editor that has not been told what it may build can no
// longer be constructed, because there is nowhere left to construct one.
//
// It stays out of `surfaces.ts` on purpose: that module is PURE (it builds no DOM, constructs no
// editor, registers no listener), and that purity is what makes it cheap to gate. This module is
// the impure counterpart -- it constructs -- and it registers nothing, because who registers,
// with which host, and for how long is still each surface's own business (the composer registers
// once for the page's life; the in-turn editor churns per edit).
import { createEditor, type Editor } from "@zettel/editor";
import type { Allocator, Doc } from "@zettel/model";
import { REPLY_FEATURES, capabilitiesFor } from "./surfaces.ts";

/**
 * Mount a draft editor for a reply, into `host`.
 *
 * `doc` seeds it (the in-turn editor's structured local clone, or a composer draft restored on a
 * thread switch); omitted, the editor starts on its own empty paragraph.
 *
 * The draft doc is LOCAL-ONLY on both surfaces. Its ids are temporary source ids; the durable
 * builder clone-and-remints every run. A caller supplying structural commands shares a fresh
 * local allocator with the editor and keeps it alive across draft restores.
 */
export const createReplyEditor = (host: HTMLElement, doc?: Doc, alloc?: Allocator): Editor =>
  createEditor({
    ...(alloc === undefined ? {} : { agent: alloc.agent, alloc }),
    ...(doc === undefined ? {} : { doc }),
    // Neither reply surface renders islands: a reply's content is inline prose, and the
    // built-in table/figure types would only add registrations nothing can reach.
    registerBuiltinIslands: false,
    // No native `window.prompt` on a page that has no other browser chrome.
    promptFor: (current) => current ?? "https://",
    // WHAT THIS SURFACE MAY BUILD, derived from what a reply may HOLD. The toolbar and the input
    // rules already read `REPLY_FEATURES`; the three gestures `mount` owns itself -- Tab, paste's
    // block-context inheritance, and Enter's quote fold -- could not, because view-dom has no
    // feature table and must not gain one. `capabilitiesFor` is the translation, and this is the
    // only call site of it in the reply half of the app.
    capabilities: capabilitiesFor(REPLY_FEATURES),
  }).mount(host);
