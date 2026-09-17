import { expect, test } from "vitest";
import { seatStatus } from "./seat-availability.ts";

const seat = "cc/board", now = 1_800_000;
const evidence = { present: [], working: [], availability: [], answers: new Map<string, number | undefined>() };
test("presence states follow observed evidence, including agents that never wait", () => {
  expect(seatStatus(seat, evidence, now)).toBe("Hasn't answered here yet");
  expect(seatStatus(seat, { ...evidence, availability: null }, now)).toBe("Status unavailable");
  const away = { ...evidence, availability: [{ seat, available: false, lastListening: 100 }] };
  expect(seatStatus(seat, away, now)).toMatch(/^Away · last listening /);
  const answered = { ...away, answers: new Map([[seat, now - 240_000]]) };
  expect(seatStatus(seat, answered, now)).toBe("Last answered 4m ago");
  expect(seatStatus(seat, { ...answered, answers: new Map([[seat, undefined]]) }, now)).toBe("Has answered here");
  const connected = { ...answered, present: [{ agent: seat, since: 0 }] };
  expect(seatStatus(seat, connected, now)).toBe("Here now");
  expect(seatStatus(seat, { ...connected, working: [{ seat }] }, now)).toBe("Answering");
  expect(seatStatus(seat, { ...connected, working: [{ seat }], present: [{ agent: seat, since: 0, status: "listening" }] }, now)).toBe("Listening");
  expect(seatStatus(seat, { ...answered, present: [{ agent: seat, since: 0, connected: false }] }, now)).toBe("Last answered 4m ago");
  expect(seatStatus(seat, { ...evidence, availability: [{ seat, available: true }] }, now)).not.toBe("Listening");
});
