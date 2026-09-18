import { parseAnyTxn } from "./identity.ts";
import type { TxnFile } from "./doc-dir.ts";

// A SEAT'S PICTURE IS A META CLAIM ON ITS OWN TRANSACTION (ADR 030). It rides in `meta`, never
// the envelope: the tv:1/tv:2 envelopes reject unknown fields, while every build carries an
// unknown meta key and ignores it -- so an older build shows the initial instead of quarantining.
// `meta` is also already where the trust is: signed by the seat's own key, sealed in a sealed
// record. This module is the one place that says what a picture may be and how a record reads one;
// the door (which stamps) and the browser (which draws) both ask it.

/** The decoded size cap. An append-only record keeps every picture a seat ever stamped. */
export const AVATAR_MAX_BYTES = 8192;

const PNG_PREFIX = "data:image/png;base64,";
const SVG_PREFIX = "data:image/svg+xml;base64,";
const PNG_SIGNATURE = "\x89PNG\r\n\x1a\n";
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/;

const refuse = (why: string): never => {
  throw new Error(`avatar: ${why}. An avatar is a png or svg data uri, or raw <svg> markup, of at most ${AVATAR_MAX_BYTES} bytes.`);
};

// Latin-1 in both directions, so bytes survive untouched and `btoa` never sees a code point above
// 255 -- raw SVG markup is UTF-8-encoded first.
const utf8ToBinary = (text: string): string => String.fromCharCode(...new TextEncoder().encode(text));

/** Why `uri` is not a drawable picture, or null when it is. `""` is never drawable. */
const defectOf = (uri: string): string | null => {
  const prefix = uri.startsWith(PNG_PREFIX) ? PNG_PREFIX : uri.startsWith(SVG_PREFIX) ? SVG_PREFIX : null;
  if (prefix === null) return "not a png or svg data uri";
  const payload = uri.slice(prefix.length);
  if (payload.length === 0 || !BASE64.test(payload)) return "the data is not base64";
  // Checked on the ENCODED length first, so an oversized claim is refused before it is decoded.
  if (payload.length > Math.ceil(AVATAR_MAX_BYTES / 3) * 4) return `larger than ${AVATAR_MAX_BYTES} bytes`;
  let bytes: string;
  try { bytes = atob(payload); } catch { return "the data is not base64"; }
  if (bytes.length > AVATAR_MAX_BYTES) return `larger than ${AVATAR_MAX_BYTES} bytes`;
  if (prefix === PNG_PREFIX && !bytes.startsWith(PNG_SIGNATURE)) return "the data is not a png";
  if (prefix === SVG_PREFIX && !bytes.includes("<svg")) return "the data has no <svg> root";
  return null;
};

/**
 * What `zettel_introduce` stores: a png/svg data uri, raw `<svg>` markup encoded into one, or `""`
 * (no picture -- a cleared one). Anything else throws, naming the rule.
 */
export const normalizeAvatar = (input: string): string => {
  const text = input.trim();
  if (text === "") return "";
  const uri = text.startsWith("<") ? `${SVG_PREFIX}${btoa(utf8ToBinary(text))}` : text;
  const defect = defectOf(uri);
  if (defect !== null) refuse(defect);
  return uri;
};

/** A value read from a record, as something a renderer may draw -- or null. Never throws. */
export const readAvatar = (value: unknown): string | null =>
  typeof value === "string" && value !== "" && defectOf(value) === null ? value : null;

const counterOf = (range: string): number => Number(range.split("-")[0]);

/** A transaction as the reading needs it: who wrote it, its order, and its (clear) meta. */
export interface AvatarClaimSource {
  readonly agent: string;
  readonly seq: number;
  readonly range: string;
  readonly meta: object;
}

/**
 * Every namespaced seat's current picture claim: the `meta.avatar` on that seat's own transaction
 * with the highest (seq, counter) among those carrying a VALID one. `""` is a valid claim (no
 * picture), so a cleared seat maps to `""`, not to its older picture. Human seats and invalid
 * values are skipped as if absent.
 */
export const seatAvatarsOfEnvelopes = (envs: Iterable<AvatarClaimSource>): Map<string, string> => {
  const best = new Map<string, { seq: number; counter: number; avatar: string }>();
  for (const env of envs) {
    if (!env.agent.includes("/")) continue;
    const claim = (env.meta as { avatar?: unknown }).avatar;
    if (claim !== "" && readAvatar(claim) === null) continue;
    const at = { seq: env.seq, counter: counterOf(env.range), avatar: claim as string };
    const held = best.get(env.agent);
    if (held === undefined || at.seq > held.seq || (at.seq === held.seq && at.counter > held.counter)) best.set(env.agent, at);
  }
  return new Map([...best].map(([seat, { avatar }]) => [seat, avatar]));
};

/** `seatAvatarsOfEnvelopes` over files as they arrive. A sealed (tv:2) file is skipped: its meta is
 *  ciphertext, so a reader that can open it hands the unsealed view instead (the browser's files
 *  already are one). */
export const seatAvatarsOf = (files: readonly TxnFile[]): Map<string, string> =>
  seatAvatarsOfEnvelopes(files.flatMap((file) => {
    try {
      const env = parseAnyTxn(file.json);
      return env.tv === 2 ? [] : [env];
    } catch { return []; }
  }));
