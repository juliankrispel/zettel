// THE ONE NUMBER TWO PROCESSES HAVE TO AGREE ON.
//
// One server per person, found through a discovery file, talked to by whatever `zettel` happens to
// be installed. The file is a HINT — the process it names can be a build from before a wire change,
// and the two halves of this repository are no longer installed together. This number is what lets
// a client tell "a server" from "MY server", so the client can refuse instead of degrading quietly.
//
// BUMP IT for any change to the WIRE SHAPE of:
//   `/doc`, `/txns`, `/events` (including the frame vocabulary and the `hello` payload), `/roster`,
//   `/txn`, `/seat/*`, or the park/resume tokens — anything a peer parses or re-presents.
//
// Bumping is CHEAP and a missed bump is not: a client that speaks the wrong dialect to a park it
// cannot resume loses a wake, and losing a wake is silent by nature. When it is arguable, bump.
// Adding a route nothing yet reads does not need one; changing what an existing route answers,
// removing a field, or narrowing a field's type does.
//
// There is exactly one definition, imported by both sides. Two copies would drift, and drift is
// precisely what the handshake exists to catch — a handshake comparing a number against itself
// proves nothing.
//
// v2 (2026-08-14): `/.well-known/zettel` gained `unreachableRoots` and `rootsProblem`. An addition
// rather than a removal, so this bump is the "when it is arguable, bump" rule rather than a forced
// one -- the new client insists on both fields, which a v1 server cannot supply.
//
// v3 (2026-08-28): the lifecycle — GET/POST /.well-known/zettel/records, POST /<name>/export —
// and the MCP endpoint at /.well-known/zettel/mcp (spec: 2026-08-28-zettel-host-design.md).
// New routes a v2 client never asks for, so this is again the "when it is arguable, bump" rule:
// a v3 client that asks a v2 server for the lifecycle would get a 404 it cannot tell from a
// missing document.
//
// v4 (2026-08-28): Kasten identity (spec: 2026-08-28-kasten-identity-design.md). `POST /txn`'s
// body can now be a `tv:1` signed envelope on a signed record -- the wire shape a v3 client never
// wrote and a v3 server never expected to receive verbatim (a v4 door may sign a v3-shaped
// `tv:0` post before it lands, but a v4 CLIENT posting `tv:1` bytes at a v3 server would see them
// go straight to disk unsigned-and-unverified). And the records namespace gains the grant route,
// `POST /.well-known/zettel/records/grant` -- new surface a v3 client never asks for, so on its
// own this half would be the "when it is arguable, bump" rule; the wire-shape change above is
// the half that is not arguable.
//
// v5 (2026-08-29): Kasten sync (spec: 2026-08-29-kasten-sync-design.md). The relay --
// `/.well-known/zettel/relay/records[/<id>/manifest|base|txns[/<name>]|joins|events]` -- new
// surface a v4 client never asks for, so this is again the "when it is arguable, bump" rule: a
// v5 client speaking to a v4 relay would see 404s it cannot tell from "no such mailbox."
// 6: sealed records, unsealed host views and encryption keys in joins.
export const PROTOCOL_VERSION = 6;
