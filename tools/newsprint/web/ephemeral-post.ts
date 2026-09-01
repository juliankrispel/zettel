// The outbound half of the presence channel: this seat's cursor, its working claims, its
// clears. Extracted from `main.ts` so it is IMPORTABLE and therefore testable -- main.ts runs
// fetch/EventSource/location.search at module top level and no test can reach it. Same move
// `boot.ts` and `live-sync.ts` already make, for the same reason.
//
// EPHEMERAL, NEVER RECORDED: every path here reaches the butler's in-memory presence channel
// (docs/agent-presence.md § 5). Nothing in this module can write a record byte -- it posts to
// `/selection`, `/selection/clear`, `/working` and friends, none of which touch `txns/`.
//
// WHY THIS FAILS QUIETLY BUT NOT SILENTLY (ADR 021, applied to ephemera).
//
// A presence post is advisory: a cursor frame that does not land costs a cursor, and raising the
// write alarm for it would be a lie about the record's safety. So the failure is swallowed at the
// UI. But "swallowed at the UI" is not the same as "swallowed", and the difference is the whole
// of ADR 021: a seat whose cursor has quietly stopped reaching its peers is a boundary whose
// outcome is indistinguishable from success -- from inside that tab, presence looks fine.
//
// The concrete case this exists for: the selection wire moved from offsets to names, so a browser
// tab left open across that change posts frames the butler now answers with 400. Its cursor
// vanishes from every other window and it has no idea. One `console.warn` naming the status and
// the path turns a mystery into a five-second diagnosis ("reload that tab"). The whisper is the
// smallest thing that is still distinguishable from success, which is the bar -- not silence, and
// not an alarm the situation does not warrant.
export interface EphemeralPostDeps {
  /**
   * The record server this seat's presence goes to, ASKED at post time and never captured.
   *
   * This poster is built once for the page and outlives every record shown on it. A presence
   * frame is about NOW -- where this seat's caret is, in the record on screen -- so the base it
   * is addressed to has to be the record on screen too, not the one the page happened to boot in.
   */
  readonly butler: () => string;
  // Injectable so a test can drive the failure branch without a server. Defaults to the global.
  readonly fetch?: typeof globalThis.fetch;
  readonly warn?: (message: string) => void;
}

export const createEphemeralPost = (deps: EphemeralPostDeps): ((path: string, body: unknown) => void) => {
  const doFetch = deps.fetch ?? globalThis.fetch.bind(globalThis);
  const warn = deps.warn ?? ((message: string) => { console.warn(message); });
  return (path, body) => {
    void doFetch(`${deps.butler()}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }).then((res) => {
      // A REFUSAL is the interesting case and the one that used to be invisible: the butler
      // understood the request and declined it, which means this tab and this butler disagree
      // about the wire. Say so once per failed post, with the status and the path -- enough to
      // act on, and it stops the moment the tab is reloaded.
      if (!res.ok) {
        warn(`zettel: presence post ${path} refused with ${res.status}. This seat's cursor is not reaching other windows; reload the tab if the butler was restarted or upgraded.`);
      }
    }).catch(() => {
      // A TRANSPORT failure is ordinary and self-correcting (the butler restarts, the SSE
      // reconnects), and warning on every dropped frame during a restart would be noise that
      // trains the reader to ignore the channel. Deliberately quiet -- and named as deliberate,
      // because an unexplained empty catch is the shape ADR 021 exists to refuse.
    });
  };
};
