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
<div id="editor"><p>Prose around <span class="zthread zthread-t1" data-conversation>a discussed passage</span> in a line.</p></div>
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
test("nothing in zoom.css spends time it did not get from a token", () => {
  const code = zoomCss.replace(/\/\*[\s\S]*?\*\//g, "");
  const literals = [...code.matchAll(/(?:^|[\s,(])(\d+(?:\.\d+)?m?s)\b/g)].map((m) => m[1]);
  expect(literals, "durations come from --travel, --settle and --tint, or not at all").toEqual([]);

  for (const property of ["transition", "animation"]) {
    for (const [, value] of code.matchAll(new RegExp(`\\b${property}:\\s*([^;]+);`, "g"))) {
      expect(value, `every ${property} must name a duration token`)
        .toMatch(/var\(--(travel|settle|tint)\)/);
    }
  }
});

// Page arrival is one rise of the permanent body, not a cascade of historical turns.
// Wind the CSS clocks: a top-of-document flight can be just five pixels and still read as zoom.
const descent = async (preference: "reduce" | "no-preference") => {
  const page = await browser.newPage({ reducedMotion: preference });
  try {
    await page.setContent(`<style>${tokens}</style><style>${zoomCss}</style>
      <div id="editor" hidden data-falling style="--fall-left: 20px; --fall-top: 129px; --fall-width: 600px">Everything else in the document.</div>
      <div id="zoom-frame" data-zoom-arrival>
      <header id="zoom-topbar"><div class="zoom-crumb"><span>Insulin</span></div></header>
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
      const crumb = document.querySelector<HTMLElement>(".zoom-crumb")!;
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
          crumb: frame(crumb),
          top: outgoing.getBoundingClientRect().top,
        };
      };
      return { first: at(0), middle: at(120), landing: at(240), waiting: at(299), rising: at(340), end: at(600) };
    });
  } finally { await page.close(); }
};

// RENAMED FROM "dims in place". It no longer does, deliberately: the document drifts LEFT by
// `--drift` as it fades, and the arriving level comes in from the right, so a reader can tell
// which direction they moved. Without it the descent and the climb look identical. What has NOT
// changed is the clause that matters -- it holds its VERTICAL position, so the prose the reader is
// looking at does not slide up or down under them while it goes.
test("the outgoing document drifts left and holds its line, even when the passage barely travels", async () => {
  const run = await descent("no-preference");
  expect(run.first.outgoing.display).not.toBe("none");
  expect(run.first.outgoing.opacity).toBe("1");
  expect(Number(run.middle.outgoing.opacity)).toBeGreaterThan(0);
  expect(Number(run.middle.outgoing.opacity)).toBeLessThan(1);
  expect(run.middle.top, "it holds its line: no vertical movement at all").toBe(129);

  // DRIFTING LEFT, AND PART-WAY THERE. Reading `matrix(...)` rather than a class or a variable is
  // what makes this a fact about the pixels: a `translateX` that never applied, or one applied at
  // full distance instantly, both fail here. The x is negative (leftward) and short of the full
  // --drift, because this frame is mid-flight.
  const midX = Number(run.middle.outgoing.transform.match(/matrix\(1, 0, 0, 1, (-?[\d.]+), 0\)/)![1]);
  expect(midX, "the document is on its way out to the left").toBeLessThan(0);
  expect(midX, "and has not arrived yet").toBeGreaterThan(-24);
  expect(run.landing.outgoing.opacity).toBe("0");
  expect(run.landing.outgoing.transform, "it lands a full --drift to the left")
    .toBe("matrix(1, 0, 0, 1, -24, 0)");
});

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
test("nothing of the arriving level is on screen while the document is still fading", async () => {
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
test("the crumb settles after the level, not with it", async () => {
  const run = await descent("no-preference");
  expect(Number(run.first.crumb.opacity), "nothing while the document fades").toBe(0);
  expect(Number(run.waiting.crumb.opacity), "still nothing as the level arrives").toBe(0);
  // The level is on its way in by 340ms; the crumb has not started.
  expect(Number(run.rising.body.opacity), "the level is arriving here").toBeGreaterThan(0);
  expect(Number(run.rising.crumb.opacity), "and the crumb is still holding").toBe(0);
  expect(Number(run.end.crumb.opacity), "but it does arrive").toBe(1);
  expect(run.end.crumb.transform, "and leaves no transform behind").toBe("none");
});
