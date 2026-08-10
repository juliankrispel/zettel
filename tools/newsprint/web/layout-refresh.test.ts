import { expect, test } from "vitest";
import { createLayoutRefreshScheduler } from "./layout-refresh.ts";

test("many layout changes before a frame produce one refresh, then the next frame can refresh", () => {
  const frames: FrameRequestCallback[] = [];
  let refreshes = 0;
  const schedule = createLayoutRefreshScheduler(
    () => { refreshes += 1; },
    (callback) => { frames.push(callback); return frames.length; },
  );

  schedule();
  schedule();
  schedule();
  expect(frames).toHaveLength(1);
  expect(refreshes).toBe(0);

  frames.shift()!(0);
  expect(refreshes).toBe(1);

  schedule();
  expect(frames).toHaveLength(1);
  frames.shift()!(16);
  expect(refreshes).toBe(2);
});
