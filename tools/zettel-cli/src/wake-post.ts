import type { Wake } from "./dispatch.ts";

export const postWake = async (
  url: string,
  wake: Wake,
  opts: { timeoutMs?: number; log?: (line: string) => void } = {},
): Promise<void> => {
  const log = opts.log ?? ((l: string) => console.log(l));
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), opts.timeoutMs ?? 3000);
  timer.unref?.();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(wake),
      signal: ctrl.signal,
    });
    if (!res.ok) log(`wake: ${url} returned ${res.status} for ${wake.seat} (dropped)`);
  } catch (err) {
    log(`wake: POST to ${url} for ${wake.seat} failed (${(err as Error).message}); dropped`);
  } finally {
    clearTimeout(timer);
  }
};
