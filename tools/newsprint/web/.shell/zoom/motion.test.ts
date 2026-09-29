import { buildSync } from "esbuild";
// MOTION, MEASURED IN A REAL BROWSER (spec §11, board 2DQ-0).
//
// Everything §11 rules is a fact about time, and time is the one thing jsdom does not have: it
// computes no animations, runs no transitions, and has never heard of `@starting-style`. A gate
// written there could only read a stylesheet back to itself, which is exactly the shape the brief
// for this slice calls out by name -- "a test that reads back its own CSS variable proves nothing".
// So this file drives Chromium, twice, once under each motion preference, and compares.
//
// THE REDUCED-MOTION GATE IS THE END STATE, NOT THE DURATION. `prefers-reduced-motion: reduce`
// collapses the tokens to 0ms (tokens.css), and the requirement §11 states is that "every end state
// is unchanged" -- so what is asserted is that the reduce run's FIRST frame equals the
// no-preference run's LAST frame, property for property. A duration of 0ms that landed somewhere
// else would pass a token check and fail here, which is the whole point of writing it this way.

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { chromium, type Browser } from "@playwright/test";
import { afterAll, beforeAll, expect, test } from "vitest";

const shellDir = resolve(process.cwd(), "tools/newsprint/web/.shell");
const tokens = readFileSync(resolve(shellDir, "tokens.css"), "utf8");
const zoomCss = readFileSync(resolve(shellDir, "zoom.css"), "utf8");

// The three surfaces §11 moves, and nothing else: a conversation to grow a turn into, a mark to
// light the ground under, and the door. Deliberately hand-written rather than mounted through the
// real modules -- what is under test is the stylesheet, and a mount would drag a Doc, a record and
// the whole bundle in to prove a fact about 160ms.
const scene = `<style>${tokens}</style><style>${zoomCss}</style>
<div id="editor"><p>Prose around <span class="zthread zthread-87.anVsaWFu" data-conversation>a discussed passage</span> in a line.</p></div>
<div id="convo"></div>
<div class="zoom-door" id="door" hidden><button type="button" class="zoom-door-sheet"><span class="zoom-door-label">archivist</span></button></div>`;

interface Frame { height: string; marginTop: string; opacity: string; transform: string }
interface DoorFrame { display: string; opacity: string }
interface Run {
  settleToken: string;
  tintToken: string;
  turnAtStart: Frame;
  turnMidFlight: string;
  midFlightAnimations: number;
  turnAtEnd: Frame;
  doorOnRaise: DoorFrame;
  doorRaised: DoorFrame;
  doorOnLower: DoorFrame;
  doorMidLower: string;
  doorLowered: DoorFrame;
  groundAtRest: string;
  groundOnOpen: string;
  groundOpened: string;
}

const REST = 400;

const measure = async (browser: Browser, reducedMotion: "reduce" | "no-preference"): Promise<Run> => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion });
  try {
    await page.setContent(scene);
    return await page.evaluate(async (rest) => {
      // Every measurable the motion touches, in one read.
      const frameOf = (el: Element): Frame => {
        const s = getComputedStyle(el);
        return { height: s.height, marginTop: s.marginTop, opacity: s.opacity, transform: s.transform };
      };
      const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));
      const root = getComputedStyle(document.documentElement);

      // --- a turn arriving -------------------------------------------------------------------
      const host = document.getElementById("convo")!;
      const turn = document.createElement("article");
      turn.className = "zoom-turn";
      turn.dataset["run"] = "start";
      turn.dataset["handle"] = "r-new";
      turn.dataset["arrived"] = "";
      turn.innerHTML = '<span class="zoom-disc zoom-disc-person">A</span>'
        + '<span class="zoom-turn-name">archivist</span>'
        + '<div class="zoom-turn-body"><p>A turn that arrived while you were reading.</p></div>';
      host.append(turn);
      const turnAtStart = frameOf(turn);

      // MID-FLIGHT, SAMPLED OFF THE ANIMATION'S OWN CLOCK RATHER THAN THE WALL'S. A second, identical
      // turn, its animations paused and wound to a quarter of the way through the growth. Nothing
      // here waits on a timer: `currentTime` is exact, so this cannot flake on a loaded machine,
      // and it is measured on a throwaway element so the sequence above is undisturbed.
      const probe = turn.cloneNode(true) as HTMLElement;
      host.append(probe);
      const running = probe.getAnimations();
      for (const animation of running) { animation.pause(); animation.currentTime = 24; }
      const turnMidFlight = getComputedStyle(probe).height;
      const midFlightAnimations = running.length;
      probe.remove();

      // --- the door --------------------------------------------------------------------------
      const door = document.getElementById("door")!;
      door.hidden = false;
      const raiseStyle = getComputedStyle(door);
      const doorOnRaise = { display: raiseStyle.display, opacity: raiseStyle.opacity };

      // --- the ground ------------------------------------------------------------------------
      const mark = document.querySelector<HTMLElement>(".zthread")!;
      const groundAtRest = getComputedStyle(mark).backgroundColor;
      mark.dataset["doorOpen"] = "";
      const groundOnOpen = getComputedStyle(mark).backgroundColor;

      await wait(rest);
      const turnAtEnd = frameOf(turn);
      const raisedStyle = getComputedStyle(door);
      const doorRaised = { display: raisedStyle.display, opacity: raisedStyle.opacity };
      const groundOpened = getComputedStyle(mark).backgroundColor;

      door.hidden = true;
      const lowerStyle = getComputedStyle(door);
      const doorOnLower = { display: lowerStyle.display, opacity: lowerStyle.opacity };
      // HALFWAY DOWN, on the transition's own clock -- see the turn's mid-flight probe above for
      // why this is wound rather than timed. Put back into motion straight afterwards, so the
      // reading below is of a door that really finished rather than one this probe froze.
      const lowering = door.getAnimations();
      for (const animation of lowering) { animation.pause(); animation.currentTime = 45; }
      const doorMidLower = getComputedStyle(door).opacity;
      for (const animation of lowering) animation.play();
      await wait(rest);
      const loweredStyle = getComputedStyle(door);
      const doorLowered = { display: loweredStyle.display, opacity: loweredStyle.opacity };

      return {
        settleToken: root.getPropertyValue("--settle").trim(),
        tintToken: root.getPropertyValue("--tint").trim(),
        turnAtStart, turnMidFlight, midFlightAnimations, turnAtEnd,
        doorOnRaise, doorRaised, doorOnLower, doorMidLower, doorLowered,
        groundAtRest, groundOnOpen, groundOpened,
      };
    }, REST);
  } finally {
    await page.close();
  }
};

let browser: Browser;
let moving: Run;
let still: Run;

beforeAll(async () => {
  browser = await chromium.launch();
  moving = await measure(browser, "no-preference");
  still = await measure(browser, "reduce");
}, 60_000);

afterAll(async () => { await browser?.close(); });

// THE ONE JULIAN ASKED FOR BY NAME. A turn that arrives takes its space by growing into it: on the
// first frame it is a zero-height box with no run margin, invisible, sitting 6px low.
//
// `margin-top: 0px` is asserted alongside the height and is not a spare assertion: `[data-run]`
// puts 22px above a turn that starts a run, and a 22px gap that appears whole on frame one while
// the box beneath it grows is the jolt this animation exists to prevent -- a defect that would
// leave every other assertion here green.
test("a turn arrives by growing from nothing, then rises the last 6px and inks in", () => {
  expect(moving.turnAtStart.height).toBe("0px");
  expect(moving.turnAtStart.marginTop).toBe("0px");
  expect(moving.turnAtStart.opacity).toBe("0");
  expect(moving.turnAtStart.transform, "the rise is 6px, downward at the start")
    .toBe("matrix(1, 0, 0, 1, 0, 6)");

  // AND THE GROWTH IS CONTINUOUS, WHICH THE TWO ENDS ALONE DO NOT SAY. `height: 0` -> `auto` is
  // only a real interpolation under `interpolate-size: allow-keywords`; without it Chromium falls
  // back to a DISCRETE swap at the halfway mark -- frame one is still 0px, the last frame is still
  // the full height, and every other assertion in this test stays green while the turn does not
  // grow at all, it snaps. So the middle is measured too. (Found by commenting the declaration out
  // and watching this test stay green, 2026-09-10; the assertion was added because of it.)
  expect(moving.midFlightAnimations, "two animations: the growth and the ink").toBe(2);
  const midFlight = Number.parseFloat(moving.turnMidFlight);
  expect(midFlight, "a quarter of the way through it has some height").toBeGreaterThan(0);
  expect(midFlight, "and not yet all of it").toBeLessThan(Number.parseFloat(moving.turnAtEnd.height));

  // And it gets somewhere: a real height, its run margin, full ink, no offset.
  expect(Number.parseFloat(moving.turnAtEnd.height)).toBeGreaterThan(0);
  expect(moving.turnAtEnd.marginTop).toBe("22px");
  expect(moving.turnAtEnd.opacity).toBe("1");
  expect(moving.turnAtEnd.transform).toBe("none");
});

// §11: "Reduced motion collapses all of it to 0ms … every end state is unchanged. The end states
// are the truth; the motion is only how you reach them."
//
// Stated as two assertions that cannot both be satisfied by a mistake: the reduce run is AT its end
// state on frame one, and that end state is byte-identical to the one the moving run reaches. An
// implementation that zeroed the durations but left the turn 6px low, or at zero height, or with
// `animation-fill-mode` unset so it snapped back to the from-keyframe, fails the second.
test("reduced motion arrives at the same place, immediately", () => {
  expect(still.turnAtStart, "no frame of it is anywhere but the end").toEqual(still.turnAtEnd);
  expect(still.turnAtEnd, "and the end is the same end").toEqual(moving.turnAtEnd);
});

// Supporting evidence only, and labelled as such. This is the assertion the brief warned is worth
// nothing on its own -- it reads a variable back. It earns its place under the test above, where it
// says WHY that one passes, and nowhere else.
test("the collapse is in the tokens, so every rule that spends them collapses with them", () => {
  expect(moving.settleToken).toBe("160ms");
  expect(moving.tintToken).toBe("90ms");
  expect(still.settleToken).toBe("0ms");
  expect(still.tintToken).toBe("0ms");
});

// §11: "The door — 90ms, opacity only. It never slides." The interesting half is the way DOWN:
// `[hidden]` is `display: none`, a discrete property, so without `allow-discrete` the door would
// vanish on the frame it is lowered and there would be no fade at all to see. It must keep its box
// for the length of the fade and only then leave.
test("the door fades in and out, and keeps its box for the length of the fade out", () => {
  expect(moving.doorOnRaise.display, "raised: laid out at once").toBe("block");
  expect(moving.doorOnRaise.opacity, "raised: but not yet inked").toBe("0");
  expect(moving.doorRaised.opacity).toBe("1");

  expect(moving.doorOnLower.display, "lowering: still occupying its box while it fades").toBe("block");
  // AND IT ACTUALLY FADES WHILE IT KEEPS THAT BOX. The two display readings on either side of this
  // one are satisfied by the `display` transition alone: take away the opacity half and the door
  // sits at full ink for 90ms and then vanishes -- worse than no transition at all, and green under
  // every other assertion here. (Found the same way as the turn's mid-flight gap: by commenting the
  // declaration out and watching this test pass, 2026-09-10.)
  const midLower = Number.parseFloat(moving.doorMidLower);
  expect(midLower, "halfway down it is on its way out").toBeLessThan(1);
  expect(midLower, "but not gone yet").toBeGreaterThan(0);
  expect(moving.doorLowered.display, "lowered: and only then gone").toBe("none");
});

// Same end states, reached in no time. `display: none` on the frame the door is lowered is the
// reduce reading of the clause above -- there is no fade to hold the box open for.
test("under reduced motion the door is simply there, and simply gone", () => {
  expect(still.doorOnRaise.opacity).toBe("1");
  expect(still.doorRaised).toEqual(moving.doorRaised);
  expect(still.doorOnLower.display).toBe("none");
  expect(still.doorLowered).toEqual(moving.doorLowered);
});

// §11: "The ground behind a selected passage lights on the same 90ms." Asserted as a journey, not
// as a stylesheet: the deepened colour must be a colour the ground did NOT already have, and on the
// frame the door opens the ground must still be somewhere in between rather than already arrived.
test("the ground lights rather than snapping, and lands where reduced motion starts", () => {
  expect(moving.groundOpened, "the deepening is a real change").not.toBe(moving.groundAtRest);
  expect(moving.groundOnOpen, "and it is not instant").not.toBe(moving.groundOpened);
  expect(still.groundOnOpen, "reduced motion is there on the same frame").toBe(still.groundOpened);
  expect(still.groundOpened, "at the same colour").toBe(moving.groundOpened);
});

// THE VOCABULARY IS CLOSED (§11: "Five transitions, three duration tokens and one easing … a sixth
// transition is a spec change, not an implementation detail").
//
// A source-text gate, and it is deliberately about DURATIONS rather than about counting rules: a
// count is a number to update, but a literal `180ms` appearing in this stylesheet is the exact act
// the closed vocabulary forbids, whoever writes it and for whatever reason. The tokens are minted
// in tokens.css and nowhere else, so anything spending time here must spend one of them.
//
// Comments are stripped first. This file's own prose is not the subject, but zoom.css's is -- and
// this stylesheet documents itself heavily enough that a gate reading raw text would be answering
// questions about its own explanations.
// Page arrival is one rise of the permanent body, not a cascade of historical turns.
// Wind the CSS clocks: a top-of-document flight can be just five pixels and still read as zoom.
const descent = async (preference: "reduce" | "no-preference") => {
  const page = await browser.newPage({ reducedMotion: preference });
  try {
    await page.setContent(`<style>${tokens}</style><style>${zoomCss}</style>
      <div id="editor" data-aperture inert style="--aperture-left: 20px; --aperture-top: 129px; --aperture-width: 600px; clip-path: inset(0px); transform: scale(1.1)">The real passage.</div>
      <div id="zoom-frame" data-zoom-arrival>
      <header id="zoom-topbar"><nav class="zoom-crumb"><button class="zoom-crumb-record">Insulin</button><span class="zoom-crumb-seg" data-entering><span class="zoom-crumb-sep">›</span><span class="zoom-crumb-here">peptide hormone</span></span></nav></header>
      <div id="zoom-conversation"><div id="zoom-passage"><hr class="zoom-convo-rule"></div>
        <div id="zoom-convo-body"><article class="zoom-turn">First historical turn</article><article class="zoom-turn">Second historical turn</article></div>
        <div id="zoom-level-foot">Resolve</div><div id="zoom-composer">Reply…</div>
        <div id="zoom-back">back</div><div id="zoom-passage-list">Level 1's list</div></div></div>`);
    return await page.evaluate(() => {
      const outgoing = document.querySelector<HTMLElement>("#editor")!;
      const body = document.querySelector<HTMLElement>("#zoom-convo-body")!;
      const rule = document.querySelector<HTMLElement>("hr")!;
      // THE LEVEL'S CHROME, sampled because leaving it out is what let the defect ship. The
      // composer, the foot band and the way back are siblings of the turns, not children of them,
      // so a rule written only for `#zoom-convo-body` misses all three -- and they painted at full
      // ink over a document that was still fading. Read what the reader sees, not one element of it.
      const chrome = ["#zoom-level-foot", "#zoom-composer", "#zoom-back", "#zoom-passage-list"]
        .map((sel) => document.querySelector<HTMLElement>(sel)!);
      // THE SEGMENT THAT STAYS AND THE ONE THAT ARRIVES, sampled separately -- the claim is about the
      // difference between them, so one reading of the whole crumb could not carry it.
      const kept = document.querySelector<HTMLElement>(".zoom-crumb-record")!;
      const seen = (el: Element): number => {
        let alpha = 1;
        for (let n: Element | null = el; n !== null; n = n.parentElement) alpha *= Number(getComputedStyle(n).opacity);
        return Math.round(alpha * 1000) / 1000;
      };
      const arriving = document.querySelector<HTMLElement>(".zoom-crumb-seg[data-entering]")!;
      const frame = (el: HTMLElement) => {
        const s = getComputedStyle(el);
        return { opacity: s.opacity, transform: s.transform, display: s.display, height: s.height };
      };
      const animations = document.getAnimations();
      const at = (time: number) => {
        for (const a of animations) { a.pause(); a.currentTime = time; }
        return {
          outgoing: frame(outgoing), body: frame(body), rule: frame(rule),
          chrome: chrome.map(frame),
          // EFFECTIVE OPACITY, MULTIPLIED UP THE ANCESTOR CHAIN -- NOT `getComputedStyle().opacity`.
          // Opacity is not inherited: a child of a fully transparent parent still computes its OWN
          // opacity as 1 while being entirely invisible. The first version of this gate read the
          // computed value and passed against a whole-crumb fade, because the record inside the
          // fading crumb still reported 1. What a person sees is the product.
          kept: { ...frame(kept), opacity: String(seen(kept)) },
          arriving: { ...frame(arriving), opacity: String(seen(arriving)) },
          top: outgoing.getBoundingClientRect().top,
        };
      };
      return { first: at(0), middle: at(120), landing: at(240), waiting: at(299), rising: at(340), end: at(600) };
    });
  } finally { await page.close(); }
};

test("zoomed history and the rule wait until 60ms after landing, then rise and draw together", async () => {
  const run = await descent("no-preference");
  expect(run.first.body.opacity).toBe("0");
  expect(run.first.body.height).toBe(run.end.body.height);
  expect(run.waiting.body.opacity).toBe("0");
  // THE ARRIVING LEVEL WAITS OUT TO THE RIGHT, a full --drift across and 6px down -- the rise it
  // always had, plus the lateral offset that says it came from somewhere.
  expect(run.waiting.body.transform).toBe("matrix(1, 0, 0, 1, 24, 6)");
  expect(run.waiting.rule.transform).toBe("matrix(0, 0, 0, 1, 0, 0)");
  expect(Number(run.rising.body.opacity)).toBeGreaterThan(0);
  expect(Number(run.rising.body.opacity)).toBeLessThan(1);
  expect(run.rising.rule.transform).not.toBe(run.waiting.rule.transform);
  expect(run.end.body.opacity).toBe("1");
  expect(run.end.body.transform).toBe("none");
  expect(run.end.rule.transform).toBe("none");
});

test("reduced descent reaches the moving end state on its first frame", async () => {
  const moving = await descent("no-preference");
  const still = await descent("reduce");
  expect(still.first).toEqual(moving.end);
});

// THE DEFECT THE OWNER SAW, IN ONE SENTENCE: "the thread fades in before the record has faded out
// so the transition is obfuscated." It was true, and no gate here could see it -- the arrival was
// four narrow rules covering the turns and the rule, and the composer, the foot band, the way back
// and Level 1's whole list are SIBLINGS of the turns. All four painted at full ink at t=0, on top
// of a document with 240ms of fade left to run. The level crossfaded against the record.
//
// A WEAKER GATE WOULD NOT CATCH IT, and the weaker gate is the one that already existed: "the
// history waits until 60ms after landing" passes against this bug, because the history was never
// the part that failed to wait.
test("nothing of the arriving level is on screen while the aperture is closing", async () => {
  const run = await descent("no-preference");
  for (const [i, part] of run.first.chrome.entries()) {
    expect(Number(part.opacity), `chrome ${i} is invisible at t=0`).toBe(0);
  }
  for (const [i, part] of run.middle.chrome.entries()) {
    expect(Number(part.opacity), `chrome ${i} is still invisible while the document fades`).toBe(0);
  }
  // AND IT DOES ARRIVE. Half a gate that only proved things were hidden would pass against a level
  // that never appeared at all.
  for (const [i, part] of run.end.chrome.entries()) {
    expect(Number(part.opacity), `chrome ${i} has arrived by the end`).toBe(1);
    expect(part.transform, `chrome ${i} leaves no transform behind`).toBe("none");
  }
});

// THE DRIFT SAYS WHICH DIRECTION, which is the whole reason it exists: without it the descent and
// the climb are the same picture. Read as pixels, so a drift that never applies fails here.
test("the arriving level comes in from the right, a full --drift across", async () => {
  const run = await descent("no-preference");
  // chrome[0] is `#zoom-level-foot` and it is the ONE exception, for a reason worth stating: it is
  // `position: sticky; bottom: 0`, pinned to the window rather than carried by the page, and a
  // transform on a sticky element displaces it from where sticky put it. It waits (opacity) but it
  // does not move. Asserting that here, rather than skipping it, is what stops someone folding it
  // back into the drift later.
  const [foot, ...carried] = run.waiting.chrome;
  expect(foot!.transform, "the pinned foot waits without moving").toBe("none");
  expect(Number(foot!.opacity), "but it does wait").toBe(0);
  for (const [i, part] of carried.entries()) {
    expect(part.transform, `carried chrome ${i} waits one --drift to the right, and 6px down`)
      .toBe("matrix(1, 0, 0, 1, 24, 6)");
  }
});

// THE CRUMB IS LAST, and the ORDER is the claim -- not merely that it animates. A gate asserting
// "the crumb has an animation" passes with it running first, which would announce where the reader
// has arrived before they have arrived there.
// ONLY THE SEGMENT THAT CHANGED MOVES (0.104.0), and it still moves LAST. This gate replaces one
// that sampled the whole crumb, which was the defect the owner named: "transitioning each
// breadcrumb as it enters or leaves the view". A whole-crumb fade passes every ORDER assertion
// below and fails the first one -- it re-announces "Insulin", which the reader had already seen
// and which did not change.
test("only the arriving crumb segment moves, and it settles after the level", async () => {
  const run = await descent("no-preference");
  for (const frame of [run.first, run.waiting, run.rising, run.end]) {
    expect(Number(frame.kept.opacity), "the segment that did not change never fades").toBe(1);
    expect(frame.kept.transform, "and never moves").toBe("none");
  }
  expect(Number(run.first.arriving.opacity), "the new segment is absent while the document goes").toBe(0);
  expect(Number(run.waiting.arriving.opacity), "and while the level arrives").toBe(0);
  expect(Number(run.rising.body.opacity), "the level is arriving here").toBeGreaterThan(0);
  expect(Number(run.rising.arriving.opacity), "and the new segment is still holding").toBe(0);
  expect(Number(run.end.arriving.opacity), "but it does arrive").toBe(1);
  expect(run.end.arriving.transform, "and leaves no transform behind").toBe("none");
});

// Real travel module + real cascade. Unlike the old flight spy, these readings must still
// fail if the geometry is correct but the passage is invisible or the crop has already snapped.
const travelBundle = buildSync({
  entryPoints: [resolve(shellDir, "zoom/travel.ts")], bundle: true, write: false,
  format: "iife", globalName: "apertureModule",
}).outputFiles[0]!.text;

declare global {
  interface Window {
    apertureModule: typeof import("./travel.ts");
  }
}

const apertureRun = async (preference: "reduce" | "no-preference", kind: "passage" | "conversation") => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, reducedMotion: preference });
  try {
    const documentCss = readFileSync(resolve(shellDir, "document.css"), "utf8");
    await page.setContent(`<style>${tokens}\n${documentCss}\n${zoomCss}</style>
      <div id="zoom-frame"><header id="zoom-topbar">Record</header><main id="zoom-page">
      <div id="editor"><p>Everything outside the window must leave.</p>
      <p>A line of context above.<br><span id="context">By </span><span class="zthread zthread-87.anVsaWFu" data-conversation>the actual passage</span> after.<br>A line of context below.</p>
      <p>${"The rest of this long document. ".repeat(100)}</p></div>
      <div id="zoom-conversation" hidden><div id="zoom-passage"><div class="zoom-convo-head"></div><hr class="zoom-convo-rule"></div>
      <div id="zoom-convo-body" style="height:1800px">A long conversation</div></div></main></div>`);
    await page.addScriptTag({ content: travelBundle });
    return await page.evaluate(async (kind) => {
      const editor = document.querySelector<HTMLElement>("#editor")!;
      const originalMark = editor.querySelector<HTMLElement>(".zthread")!;
      const originalText = originalMark.firstChild;
      const conversation = document.querySelector<HTMLElement>("#zoom-conversation")!;
      const slot = document.querySelector<HTMLElement>(".zoom-convo-head")!;
      const root = getComputedStyle(document.documentElement);
      const travel = window.apertureModule.mountPassageTravel({
        win: window, editorHost: editor, arrivalHost: document.querySelector("#zoom-frame")!,
        headerOf: () => conversation.hidden ? null : slot,
        duration: () => Number.parseFloat(root.getPropertyValue("--travel")),
        easing: () => root.getPropertyValue("--ease-travel").trim(),
      });
      const paint = (level: import("./levels.ts").Level) => {
        editor.hidden = level.kind !== "document";
        conversation.hidden = level.kind === "document";
      };
      const tick = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      const context = document.querySelector<HTMLElement>("#context")!;
      // Resolve modern color-mix()/srgb serialization to actual painted alpha.
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 1;
      const ctx = canvas.getContext("2d")!;
      const alpha = (color: string): number => {
        ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = color; ctx.fillRect(0, 0, 1, 1);
        return ctx.getImageData(0, 0, 1, 1).data[3]! / 255;
      };
      const frame = () => {
        const s = getComputedStyle(editor);
        const markStyle = getComputedStyle(originalMark);
        const rect = originalMark.getBoundingClientRect();
        const box = editor.getBoundingClientRect();
        const scale = s.transform === "none" ? 1 : new DOMMatrix(s.transform).a;
        const [t = 0, r = t, b = t, l = r] = s.clipPath.match(/-?[\d.]+(?=px)/g)?.map(Number) ?? [];
        const windowBox = { left: box.left + l * scale, top: box.top + t * scale,
          right: box.right - r * scale, bottom: box.bottom - b * scale };
        const containsInk = rect.left >= windowBox.left - 1 && rect.top >= windowBox.top - 1
          && rect.right <= windowBox.right + 1 && rect.bottom <= windowBox.bottom + 1;
        let opacity = 1;
        for (let el: HTMLElement | null = originalMark; el !== null; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
        return {
          clip: s.clipPath, transform: s.transform, opacity, containsInk, windowBox,
          visible: originalMark.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
          ink: markStyle.color, font: markStyle.fontFamily, size: markStyle.fontSize,
          subjectAlpha: alpha(markStyle.webkitTextFillColor), groundAlpha: alpha(markStyle.backgroundColor),
          contextAlpha: alpha(getComputedStyle(context).webkitTextFillColor),
          contextVisible: context.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
          contextInside: context.getBoundingClientRect().left >= windowBox.left - 1
            && context.getBoundingClientRect().right <= windowBox.right + 1,
          mark: { x: rect.x, y: rect.y, width: rect.width, height: rect.height },
          inert: editor.inert, hidden: editor.hidden,
        };
      };
      travel.render({ kind: "document" }, paint);
      const before = frame();
      travel.render({ kind, handle: "87.anVsaWFu" }, paint);
      window.scrollTo(0, 0);
      await tick();
      const flight = editor.getAnimations()[0];
      const at = (time: number) => {
        if (flight) { flight.pause(); flight.currentTime = time; }
        return frame();
      };
      const first = at(0), quarter = at(60), middle = at(120), end = at(240);
      flight?.finish();
      await tick();
      const landed = frame();
      window.scrollTo(0, 900);
      await tick();
      const pinned = frame();
      const slotTop = slot.getBoundingClientRect().top;
      const scroll = window.scrollY;
      // A commit updates the live document. The frame must follow that new location too.
      editor.querySelector("p")!.textContent = "Changed remotely. ".repeat(30);
      travel.refresh();
      const refreshed = frame();
      travel.render({ kind: "document" }, paint);
      window.scrollTo(0, 0); // the router's synchronous restore, before the animation's frame
      await tick();
      const climb = editor.getAnimations()[0];
      const climbDuration = climb?.effect?.getTiming().duration ?? 0;
      if (climb) { climb.pause(); climb.currentTime = 100; }
      const halfwayOut = frame();
      climb?.finish();
      await tick();
      const home = frame();
      const sameNodes = editor.querySelector(".zthread") === originalMark && originalMark.firstChild === originalText;
      travel.destroy();
      return { before, first, quarter, middle, end, landed, pinned, slotTop, scroll, refreshed, climbDuration, halfwayOut, home, sameNodes };
    }, kind);
  } finally { await page.close(); }
};

for (const kind of ["conversation", "passage"] as const) {
  test(`${kind} aperture keeps real ink visible throughout a perceptible crop and reverses in 200ms`, async () => {
    const run = await apertureRun("no-preference", kind);
    for (const frame of [run.first, run.quarter, run.middle, run.end, run.pinned, run.halfwayOut]) {
      expect(frame.opacity, "the passage must never fade out while it moves").toBe(1);
      expect(frame.visible, "neither the real mark nor an ancestor may be hidden").toBe(true);
      expect(frame.hidden).toBe(false);
      expect(frame.containsInk, "the real ink must remain inside the painted clip").toBe(true);
      expect(frame.font).toBe(run.before.font);
      expect(frame.size).toBe(run.before.size);
    }
    const topInset = (clip: string) => Number.parseFloat(clip.slice("inset(".length));
    const crop = topInset(run.middle.clip) / topInset(run.end.clip);
    expect(crop, "the aperture has visibly started closing").toBeGreaterThan(0.1);
    expect(crop, "at halfway, more than 15% of the crop is still to come").toBeLessThan(0.85);
    expect(run.middle.mark.y).toBeGreaterThan(0);
    expect(run.middle.mark.y).toBeLessThan(800);
    // NO LONGER MAGNIFIED -- a deliberate trade, stated here so it is not mistaken for a regression.
    // The aperture used to land the passage at 1.1x. Its context is now the paragraph's full column,
    // which is 112px wider than the conversation's slot, so reaching 1.1 would mean overhanging the
    // slot and colliding with the way back; fitting the slot instead would mean SHRINKING the text
    // as the reader zooms in. Neither is acceptable for text that exists to be read, so a full-width
    // crop lands at exactly document size. What is gated is the invariant, not a magic number:
    // never smaller than the document, and never past the --aperture-scale cap.
    const magnification = run.end.mark.width / run.before.mark.width;
    expect(magnification, "the landed passage is never smaller than it was in the document").toBeGreaterThanOrEqual(0.999);
    expect(magnification, "and never past the --aperture-scale cap").toBeLessThanOrEqual(1.1001);
    expect(run.end.inert).toBe(true);
    expect(run.end.windowBox.right - run.end.windowBox.left).toBeGreaterThan(run.end.mark.width + 30);
    expect(run.end.windowBox.bottom - run.end.windowBox.top).toBeGreaterThan(run.end.mark.height + 30);
    expect(run.end.contextInside).toBe(true);
    expect(run.end.contextVisible).toBe(true);
    expect(run.end.contextAlpha).toBeCloseTo(0.38, 2);
    expect(run.end.groundAlpha).toBe(0);
    expect(run.before.groundAlpha).toBeGreaterThan(0.1);
    for (const sample of [run.first, run.quarter, run.middle, run.end, run.halfwayOut]) {
      expect(sample.subjectAlpha, "fully painted subject, not just an opaque element").toBe(1);
    }
    const dimProgress = (run.before.contextAlpha - run.middle.contextAlpha)
      / (run.before.contextAlpha - run.end.contextAlpha);
    expect(dimProgress).toBeGreaterThan(0.1);
    expect(dimProgress, "the dim must remain substantially incomplete halfway through the clip").toBeLessThan(0.85);
    expect(run.middle.groundAlpha / run.before.groundAlpha).toBeGreaterThan(0.15);
    expect(run.middle.groundAlpha).toBeLessThan(run.before.groundAlpha);
    expect(run.home.contextAlpha).toBe(1);
    expect(run.home.groundAlpha).toBeCloseTo(run.before.groundAlpha, 2);
    expect(run.sameNodes).toBe(true);
    expect(run.scroll).toBeGreaterThan(500);
    expect(run.pinned.windowBox.top).toBeCloseTo(run.slotTop, 0);
    expect(run.refreshed.windowBox.top).toBeCloseTo(run.slotTop, 0);
    expect(run.climbDuration).toBe(200);
    expect(run.halfwayOut.clip).not.toBe(run.home.clip);
    expect(run.home.clip).toBe("none");
    expect(run.home.transform).toBe("none");
    expect(run.home.inert).toBe(false);
  });

  test(`${kind} reduced motion has the same clip, transform and visible text at both ends`, async () => {
    const moving = await apertureRun("no-preference", kind);
    const reduced = await apertureRun("reduce", kind);
    expect(reduced.first).toEqual(moving.end);
    expect(reduced.home).toEqual(moving.home);
    expect(reduced.climbDuration).toBe(0);
  });
}

// Exercise the real renderer too: a FLIP on a freshly built article would pass every geometry
// assertion below. Identity of the article, body AND text nodes is a separate hard requirement.
const conversationBundle = buildSync({
  entryPoints: [resolve(shellDir, "zoom/conversation/view.ts")], bundle: true, write: false,
  format: "iife", globalName: "conversationModule",
  alias: { "node:crypto": resolve(shellDir, "../crypto-stub.ts") },
}).outputFiles[0]!.text;
const backBundle = buildSync({
  entryPoints: [resolve(shellDir, "zoom/back.ts")], bundle: true, write: false,
  format: "iife", globalName: "backModule",
}).outputFiles[0]!.text;

declare global {
  interface Window {
    conversationModule: typeof import("./conversation/view.ts");
    backModule: typeof import("./back.ts");
  }
}

const branchRun = async (reducedMotion: "reduce" | "no-preference") => {
  const page = await browser.newPage({ viewport: { width: 1000, height: 800 }, reducedMotion });
  try {
    await page.setContent(`<style>${tokens}\n${zoomCss}</style><style>
      #zoom-convo-body { min-height: 1600px; }
      .zoom-turn[data-handle="89.anVsaWFu"] { min-height: 260px; }
      #editor { height: 1800px; }
    </style><div id="zoom-frame"><header id="zoom-topbar"><nav class="zoom-crumb">Record</nav></header>
      <main id="zoom-page"><div id="editor"><span class="zthread zthread-87.anVsaWFu" data-conversation>Passage</span></div>
      <div id="zoom-conversation"><div id="zoom-passage"><div class="zoom-convo-head"></div></div>
      <div id="zoom-convo-body"></div><div id="zoom-level-foot">Composer</div></div></main></div>`);
    await page.addScriptTag({ content: travelBundle + conversationBundle });
    return await page.evaluate(async () => {
      type Turn = import("./conversation/turns.ts").Turn;
      const turn = (handle: string, text: string): Turn => ({
        reply: { author: "julian" as Turn["reply"]["author"], handle, text,
          blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false },
        showName: true, startsRun: true, time: undefined, dayLabel: undefined,
      });
      const opened = turn("88.anVsaWFu", "These are the original words the reader follows into their branch.");
      const sibling = turn("89.anVsaWFu", "An earlier turn.");
      const child = turn("90.anVsaWFu", "The answer inside the branch.");
      const host = document.querySelector<HTMLElement>("#zoom-convo-body")!;
      const editor = document.querySelector<HTMLElement>("#editor")!;
      const passage = document.querySelector<HTMLElement>("#zoom-passage")!;
      const root = getComputedStyle(document.documentElement);
      const travel = window.apertureModule.mountPassageTravel({
        win: window, editorHost: editor, arrivalHost: document.querySelector("#zoom-frame")!,
        headerOf: () => passage.hidden ? null : passage.querySelector(".zoom-convo-head"),
        duration: () => Number.parseFloat(root.getPropertyValue("--travel")),
        easing: () => root.getPropertyValue("--ease-travel").trim(),
      });
      const paint = (level: import("./levels.ts").Level) => {
        const branch = level.kind === "turn";
        editor.hidden = true;
        passage.hidden = branch;
        window.conversationModule.renderConversation(host, {
          turns: branch ? [child] : [sibling, opened], self: "julian", replies: () => 1,
          open: () => {}, answer: () => {}, head: branch ? { turn: opened, date: "Today", rule: "1 reply" } : null,
        });
      };
      const tick = () => new Promise<void>((done) => requestAnimationFrame(() => done()));
      const conversation = { kind: "conversation", handle: "87.anVsaWFu" } as const;
      travel.render(conversation, paint);
      await tick();
      const original = host.querySelector<HTMLElement>('[data-handle="88.anVsaWFu"]')!;
      const body = original.querySelector<HTMLElement>(".zoom-turn-body")!;
      const text = body.firstChild!.firstChild;
      const sample = () => {
        const rect = body.getBoundingClientRect();
        let opacity = 1;
        for (let el: HTMLElement | null = body; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
        return { y: rect.y, x: rect.x, width: rect.width, opacity,
          visible: body.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
          ink: getComputedStyle(body).color, fill: getComputedStyle(body).webkitTextFillColor,
          same: host.querySelector('[data-handle="88.anVsaWFu"]') === original
            && original.querySelector(".zoom-turn-body") === body && body.firstChild!.firstChild === text,
        };
      };
      const before = sample();
      travel.render({ kind: "turn", handle: opened.reply.handle }, paint);
      window.scrollTo(0, 0);
      await tick();
      const descent = original.getAnimations()[0];
      const at = (animation: Animation | undefined, time: number) => {
        if (animation) { animation.pause(); animation.currentTime = time; }
        return sample();
      };
      const first = at(descent, 0), middle = at(descent, 120), end = at(descent, 240);
      const repliesHeld = Number(getComputedStyle(host.querySelector('[data-handle="90.anVsaWFu"]')!).opacity);
      descent?.finish();
      // Finish the page/crumb arrival too, so the climb starts from a settled branch.
      for (const animation of document.getAnimations()) animation.finish();
      await tick();
      travel.render(conversation, paint);
      window.scrollTo(0, 50); // restore the parent's remembered offset before measuring home
      await tick();
      const climb = original.getAnimations()[0];
      const outFirst = at(climb, 0), outMiddle = at(climb, 100), home = at(climb, 200);
      const durations = [descent?.effect?.getTiming().duration ?? 0, climb?.effect?.getTiming().duration ?? 0];
      climb?.finish();
      await tick();
      travel.destroy();
      return { before, first, middle, end, outFirst, outMiddle, home, durations, repliesHeld,
        clean: original.style.transform === "" && !original.hasAttribute("data-branch-subject") };
    });
  } finally { await page.close(); }
};

test("branch travel keeps the original ink visible and more than 15% of both journeys remains at halfway", async () => {
  const run = await branchRun("no-preference");
  expect(run.durations).toEqual([240, 200]);
  expect(Math.abs(run.before.y - run.end.y)).toBeGreaterThan(100);
  expect(run.first.y).toBeCloseTo(run.before.y, 1);
  expect(run.outFirst.y).toBeCloseTo(run.end.y, 1);
  for (const [start, middle, end] of [[run.first, run.middle, run.end], [run.outFirst, run.outMiddle, run.home]]) {
    const progress = (middle!.y - start!.y) / (end!.y - start!.y);
    expect(progress).toBeGreaterThan(0.1);
    expect(progress).toBeLessThan(0.85);
  }
  for (const sample of [run.first, run.middle, run.end, run.outFirst, run.outMiddle, run.home]) {
    expect(sample.same).toBe(true);
    expect(sample.visible).toBe(true);
    expect(sample.opacity).toBe(1);
    expect(sample.fill).toBe(run.before.fill);
    expect(sample.ink).toBe(run.before.ink);
    expect(sample.y).toBeGreaterThan(0);
    expect(sample.y).toBeLessThan(800);
    expect(sample.width).toBe(run.before.width);
  }
  expect(run.repliesHeld, "branch replies must wait for the shared turn").toBe(0);
  expect(run.clean).toBe(true);
});

test("reduced branch travel preserves the same original nodes and reaches both destinations immediately", async () => {
  const moving = await branchRun("no-preference");
  const reduced = await branchRun("reduce");
  expect(reduced.first).toEqual(moving.end);
  expect(reduced.outFirst).toEqual(moving.home);
  expect(reduced.durations).toEqual([0, 0]);
  expect(reduced.clean).toBe(true);
});

test("the compact back control discloses its parent on hover and keyboard focus at Levels 2 and 3", async () => {
  const page = await browser.newPage();
  try {
    await page.setContent(`<style>${tokens}\n${zoomCss}</style><main id="zoom-page"><div id="zoom-conversation" style="height:300px"><div id="zoom-back"></div></div></main>`);
    await page.addScriptTag({ content: backBundle });
    for (const trail of [["passage"], ["passage", "julian, Today"]]) {
      const parent = await page.evaluate((trail) => {
        const host = document.querySelector<HTMLElement>("#zoom-back")!;
        host.replaceChildren();
        const back = window.backModule.mountBack({ host, up: () => {} });
        const parent = window.backModule.backLabel("Record", trail)!;
        back.render(parent);
        return parent;
      }, trail);
      const button = page.getByRole("button", { name: `Back to ${parent}`, exact: true });
      expect(await button.count()).toBe(1);
      const tooltip = button.locator('[role="tooltip"]');
      expect(await tooltip.isVisible()).toBe(false);
      expect(await button.evaluate((el) => [...el.children].filter((child) => getComputedStyle(child).visibility !== "hidden")
        .map((child) => child.textContent).join(" "))).toBe("← esc");
      await button.focus();
      expect(await tooltip.isVisible()).toBe(true);
      expect(await tooltip.textContent()).toBe(`Back to ${parent}`);
      await button.evaluate((el) => (el as HTMLElement).blur());
      await button.hover();
      expect(await tooltip.isVisible()).toBe(true);
      await page.mouse.move(700, 500);
    }
  } finally { await page.close(); }
});

// A live departure, through the same seam the mounted record page uses. No copied probe:
// every frame samples the article and text nodes that were on screen before the commit.
const departureBundle = buildSync({
  entryPoints: [resolve(shellDir, "zoom/conversation/departures.ts")], bundle: true, write: false,
  format: "iife", globalName: "departureModule",
}).outputFiles[0]!.text;
declare global {
  interface Window { departureModule: typeof import("./conversation/departures.ts"); }
}

const departureRun = async (reducedMotion: "reduce" | "no-preference", multiple: boolean) => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion });
  try {
    await page.setContent(`<style>${tokens}\n${zoomCss}</style>
      <div id="zoom-convo-body" style="width:560px; margin:40px auto"></div><div style="height:1200px"></div>`);
    await page.addScriptTag({ content: conversationBundle + departureBundle });
    return await page.evaluate(async (multiple) => {
      type Turn = import("./conversation/turns.ts").Turn;
      const turn = (handle: string, text: string, dayLabel?: string): Turn => ({
        reply: { author: "julian" as Turn["reply"]["author"], handle, text,
          blocks: [{ text, marks: [], kind: "paragraph" }], reactions: [], deleted: false },
        showName: true, startsRun: true, time: undefined, dayLabel,
      });
      const first = turn("88.anVsaWFu", "The turn above stays exactly where the reader left it.");
      const removed = turn("89.anVsaWFu", "These original words leave the page before their space closes. A second sentence gives this turn a real body to follow.");
      const another = turn("90.anVsaWFu", "Another departing turn, with a day rule.", "Today");
      const last = turn("91.anVsaWFu", "The turn below waits, then follows the closing space.");
      const host = document.querySelector<HTMLElement>("#zoom-convo-body")!;
      const departure = window.departureModule.mountDepartures(host);
      const paint = (turns: Turn[]) => departure.paint(turns.map((t) => t.reply.handle), () => {
        window.conversationModule.renderConversation(host, {
          turns, self: "julian", replies: () => 0, open: () => {}, answer: () => {}, head: null,
        });
      });
      paint(multiple ? [first, removed, another, last] : [first, removed, last]);
      const original = host.querySelector<HTMLElement>('[data-handle="89.anVsaWFu"]')!;
      const above = host.firstElementChild!;
      const below = host.lastElementChild!;
      const body = original.querySelector<HTMLElement>(".zoom-turn-body")!;
      const text = body.firstChild!.firstChild;
      const sample = () => {
        const css = getComputedStyle(original);
        let opacity = 1;
        for (let el: HTMLElement | null = body; el; el = el.parentElement) opacity *= Number(getComputedStyle(el).opacity);
        return {
          same: host.contains(original) && original.querySelector(".zoom-turn-body") === body && body.firstChild!.firstChild === text,
          visible: body.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
          ink: getComputedStyle(body).color, opacity, height: original.getBoundingClientRect().height,
          above: above.getBoundingClientRect().top, below: below.getBoundingClientRect().top,
          y: original.getBoundingClientRect().top, margin: Number.parseFloat(css.marginTop),
        };
      };
      const before = sample();
      paint([first, last]);
      const animations = host.getAnimations({ subtree: true });
      const settle = Number.parseFloat(getComputedStyle(host).getPropertyValue("--settle"));
      const at = (fraction: number) => {
        for (const animation of animations) { animation.pause(); animation.currentTime = settle * fraction; }
        return sample();
      };
      const start = at(0);
      const riseHalf = at(0.2); // halfway through the movement, still full ink
      const inkGone = at(0.4); // the space must not have closed yet
      const spaceHalf = at(0.7);
      for (const animation of animations) animation.finish();
      await Promise.all(animations.map((animation) => animation.finished));
      await new Promise<void>((done) => requestAnimationFrame(() => done()));
      const end = {
        html: host.innerHTML, height: host.getBoundingClientRect().height,
        above: above.getBoundingClientRect().top, below: below.getBoundingClientRect().top,
        connected: original.isConnected, residue: host.querySelectorAll("[data-leaving], [inert]").length,
      };
      departure.reset();
      return { before, start, riseHalf, inkGone, spaceHalf, end, count: animations.length };
    }, multiple);
  } finally { await page.close(); }
};

for (const multiple of [false, true]) {
  test(`departure (${multiple ? "multiple + day rule" : "single"}) keeps visible original ink and closes space only afterwards`, async () => {
    const run = await departureRun("no-preference", multiple);
    expect(run.count).toBe(multiple ? 9 : 3);
    expect(run.start.same).toBe(true);
    expect(run.riseHalf.same).toBe(true);
    expect(run.riseHalf.visible).toBe(true);
    expect(run.riseHalf.opacity).toBe(1);
    expect(run.riseHalf.ink).not.toMatch(/rgba\([^)]*, 0\)|transparent/);
    const travelled = run.before.y - run.riseHalf.y;
    expect(travelled).toBeGreaterThan(0);
    expect((6 - travelled) / 6, "more than 15% of the visible rise remains at halfway").toBeGreaterThan(0.15);
    for (const frame of [run.start, run.riseHalf, run.inkGone]) {
      expect(frame.height).toBeCloseTo(run.before.height, 2);
      expect(frame.below).toBeCloseTo(run.before.below, 2);
      expect(frame.above).toBeCloseTo(run.before.above, 2);
    }
    expect(run.inkGone.opacity).toBe(0);
    expect(run.spaceHalf.opacity).toBe(0);
    expect(run.spaceHalf.height / run.before.height, "closure is still substantially incomplete halfway").toBeGreaterThan(0.15);
    expect(run.spaceHalf.height).toBeLessThan(run.before.height);
    expect(run.spaceHalf.below).toBeLessThan(run.before.below);
    expect(run.spaceHalf.above).toBeCloseTo(run.before.above, 2);
    expect(run.end.connected).toBe(false);
    expect(run.end.residue).toBe(0);
    expect(run.end.above).toBeCloseTo(run.before.above, 2);
    expect(run.end.below).toBeLessThan(run.before.below);
  });

  test(`departure (${multiple ? "multiple + day rule" : "single"}) reduced motion reaches the identical final reading immediately`, async () => {
    const moving = await departureRun("no-preference", multiple);
    const reduced = await departureRun("reduce", multiple);
    expect(reduced.start.same, "already removed on the first synchronous frame").toBe(false);
    expect(reduced.count).toBe(0);
    expect(reduced.end).toEqual(moving.end);
  });
}

// Both halves use their own REAL nodes. There is deliberately no continuity assertion between
// different records: the identity gate covers each half's ink from its first frame to its last.
const recordsBundle = buildSync({ entryPoints: [resolve(shellDir, "zoom/records.ts")], bundle: true,
  write: false, format: "iife", globalName: "recordsModule" }).outputFiles[0]!.text;
declare global { interface Window { recordsModule: typeof import("./records.ts") } }

const measureRecords = async (reducedMotion: "reduce" | "no-preference", direction: "forward" | "back") => {
  const page = await browser.newPage({ viewport: { width: 900, height: 700 }, reducedMotion });
  try {
    await page.setContent(`<style>${tokens}</style><style>${zoomCss}</style>
      <header id="zoom-topbar">Fixed record address</header>
      <main id="zoom-page"><div id="editor"><p>Outgoing original <span class="zthread zthread-87.anVsaWFu">visible ink</span>.</p></div></main>`);
    await page.addScriptTag({ content: recordsBundle });
    return await page.evaluate(async ({ direction, reducedMotion }) => {
      const host = document.getElementById("zoom-page")!;
      const editor = document.getElementById("editor")!;
      const original = editor.querySelector("span")!;
      const originalText = original.firstChild;
      const crumb = document.getElementById("zoom-topbar")!;
      const crumbX = crumb.getBoundingClientRect().x;
      const travel = window.recordsModule.mountRecordTravel(host);
      const duration = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--travel"));
      const drift = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--drift"));
      const snapshot = (el: HTMLElement) => ({
        x: el.getBoundingClientRect().x, width: el.getBoundingClientRect().width,
        opacity: Number(getComputedStyle(editor).opacity),
        visible: el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }),
        color: getComputedStyle(el).color, translate: getComputedStyle(editor).translate,
      });
      const start = snapshot(original);
      const departure = travel.leave("next", direction);
      const leaving = editor.getAnimations();
      for (const animation of leaving) { animation.pause(); animation.currentTime = duration / 2; }
      const half = snapshot(original);
      const departureIdentity = editor.querySelector("span") === original && original.firstChild === originalText && original.isConnected;
      for (const animation of leaving) animation.finish();
      await departure;
      const gap = {
        visible: document.getElementById("zoom-record-status")!.checkVisibility({ checkVisibilityCSS: true }),
        text: document.getElementById("zoom-record-status")!.textContent,
        label: document.querySelector("#zoom-record-status .zoom-loading")!.getAttribute("aria-label"),
        oldVisible: original.checkVisibility({ checkVisibilityCSS: true }),
        busy: host.getAttribute("aria-busy"),
      };
      const loadingAnimations = document.querySelector("#zoom-record-status .zoom-loading")!.getAnimations().length;
      // Stand in for the mount, AFTER departure has completed, just as bootShell must do.
      editor.innerHTML = '<p>Incoming record with <span>different original ink</span>.</p>';
      const incoming = editor.querySelector("span")!;
      const incomingText = incoming.firstChild;
      travel.arrive();
      const arriving = editor.getAnimations();
      for (const animation of arriving) { animation.pause(); animation.currentTime = duration / 2; }
      const arrivalHalf = snapshot(incoming);
      for (const animation of arriving) animation.finish();
      // Wait for the controller's cleanup, rather than comparing a fill-forwards animation.
      await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      const end = snapshot(incoming);
      const arrivalIdentity = editor.querySelector("span") === incoming && incoming.firstChild === incomingText && incoming.isConnected;
      const final = { opacity: end.opacity, visible: end.visible, translate: end.translate,
        busy: host.hasAttribute("aria-busy"), pending: host.hasAttribute("data-record-pending"),
        inert: host.inert, statusHidden: document.getElementById("zoom-record-status")!.hidden };
      const fixedCrumb = crumb.getBoundingClientRect().x === crumbX && crumb.getAnimations().length === 0;
      travel.destroy();
      return { direction, reducedMotion, drift, start, half, departureIdentity, gap, loadingAnimations, arrivalHalf, end, arrivalIdentity, final, fixedCrumb };
    }, { direction, reducedMotion });
  } finally { await page.close(); }
};

test.each(["forward", "back"] as const)("record %s: visible original ink and >15%% of both journeys remain halfway; reduced end states match", async (direction) => {
  const moving = await measureRecords("no-preference", direction);
  const still = await measureRecords("reduce", direction);
  const sign = direction === "forward" ? 1 : -1;
  expect(moving.departureIdentity).toBe(true);
  expect(moving.arrivalIdentity).toBe(true);
  expect(moving.half.visible).toBe(true);
  expect(moving.half.opacity).toBe(1);
  expect(moving.half.color).not.toMatch(/rgba\([^)]*, 0\)/);
  expect(moving.half.width).toBeCloseTo(moving.start.width);
  const left = (moving.start.x - moving.half.x) * sign / moving.drift;
  expect(left).toBeGreaterThan(0.15);
  expect(left).toBeLessThan(0.85);
  const remaining = (moving.arrivalHalf.x - moving.end.x) * sign / moving.drift;
  expect(remaining).toBeGreaterThan(0.15);
  expect(remaining).toBeLessThan(0.85);
  expect(moving.arrivalHalf.visible).toBe(true);
  expect(moving.arrivalHalf.opacity).toBe(1);
  expect(moving.fixedCrumb).toBe(true);
  expect(moving.gap).toEqual({ visible: true, text: "", label: "Opening record next", oldVisible: false, busy: "true" });
  expect(still.gap).toEqual(moving.gap);
  expect(moving.loadingAnimations).toBe(1);
  expect(still.loadingAnimations).toBe(0);
  expect(still.departureIdentity && still.arrivalIdentity).toBe(true);
  expect(still.final).toEqual(moving.final);
  expect(moving.final).toEqual({ opacity: 1, visible: true, translate: "none", busy: false, pending: false, inert: false, statusHidden: true });
});

// ONE RULE BETWEEN THE PASSAGE AND THE COMPOSER IN AN EMPTY CONVERSATION. The owner saw two: a thread
// whose passage was marked and never written about has no turns, so the rule under the passage and
// the rule above the composer sat 19px apart with nothing to separate. The foot's rule is the one that
// goes -- by colour, so its height (and everything the sticky slot measures) is unchanged.
test("an empty conversation shows one rule, and the foot keeps its height", async () => {
  const page = await browser.newPage();
  try {
    const read = async (turns: string) => {
      await page.setContent(`<style>${tokens}</style><style>${zoomCss}</style>
        <div id="zoom-conversation"><div id="zoom-convo-body">${turns}</div><div id="zoom-level-foot">Resolve</div></div>`);
      return page.evaluate(() => {
        const foot = getComputedStyle(document.getElementById("zoom-level-foot")!);
        return { color: foot.borderTopColor, width: foot.borderTopWidth, height: document.getElementById("zoom-level-foot")!.getBoundingClientRect().height };
      });
    };
    const empty = await read("");
    const full = await read(`<article class="zoom-turn">A turn</article>`);
    expect(empty.color, "nothing to rule off, so no visible rule").toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(full.color, "a conversation with turns keeps its rule").not.toMatch(/rgba\(0, 0, 0, 0\)|transparent/);
    expect(empty.width, "the border is still there -- only its colour changes").toBe(full.width);
    expect(empty.height, "and the foot is exactly as tall either way").toBe(full.height);
  } finally { await page.close(); }
});

test("sidebar loading never moves the list or footer, in web and desktop layouts", async () => {
  const page = await browser.newPage();
  try {
    for (const desktop of [false, true]) {
      await page.setContent(`<style>${tokens}</style><style>${zoomCss}</style>
        <aside id="zoom-sidebar">
          ${desktop ? '<div class="zoom-sidebar-titlebar"></div>' : ''}
          <button class="zoom-sidebar-search">Search…<span>⌘P</span></button>
          <p class="zoom-sidebar-status" hidden><span class="zoom-loading" role="status" aria-label="Loading records"></span></p>
          <div class="zoom-sidebar-body"><button class="zoom-doc-new">+ New record</button><button class="zoom-doc-row">A record</button></div>
          <footer class="zoom-sidebar-foot">julian</footer>
        </aside>`);
      const positions = await page.evaluate((desktop) => {
        document.documentElement.dataset.host = desktop ? 'desktop' : '';
        const status = document.querySelector<HTMLElement>('.zoom-sidebar-status')!;
        const measure = () => ['.zoom-sidebar-body', '.zoom-doc-row', '.zoom-sidebar-foot'].map(selector => {
          const { x, y, width, height } = document.querySelector(selector)!.getBoundingClientRect();
          return { x, y, width, height };
        });
        const before = measure();
        status.hidden = false;
        const during = measure();
        const visible = status.checkVisibility({ checkVisibilityCSS: true });
        const a = status.getBoundingClientRect();
        const b = document.querySelector('.zoom-sidebar-search')!.getBoundingClientRect();
        const overlapsSearch = a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
        status.hidden = true;
        return { before, during, after: measure(), visible, overlapsSearch };
      }, desktop);
      expect(positions.visible).toBe(true);
      expect(positions.overlapsSearch).toBe(false);
      expect(positions.during).toEqual(positions.before);
      expect(positions.after).toEqual(positions.before);
    }
  } finally { await page.close(); }
});
