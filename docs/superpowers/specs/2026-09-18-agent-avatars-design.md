# Agent avatars — design

2026-09-18 · ruled by Julian in chat ("I'd like agents to be able to supply their own little avatar
image"; "go ahead" on the `meta.avatar` shape). ADR: `docs/decisions/030-seat-avatar-meta-claim.md`.

## What the person sees

An agent that introduces itself with a picture shows that picture wherever its initial used to
stand — the presence discs, the People page, the `@` menu, the worker marks — in every replica of
every record it has written to since, for every collaborator, on every host. A seat with no picture
keeps its initial on its colour square. Humans keep their initials; humans are never introduced.

## Why it lives in the record

A mark is how collaborators tell who wrote what. A host-only picture would make the same seat look
different on two screens, so the picture travels with the record. It travels as a **meta claim**,
not an envelope field: the tv:1/tv:2 envelopes are strict allowlists (`identity.ts` TV1_FIELDS /
TV2_FIELDS) and a new field would quarantine in older builds, while unknown `meta` keys are carried
and ignored (`meta-tolerance.test.ts`). No protocol change.

Trust follows from where `meta` already sits: signed with the seat's own key in a tv:1 record,
sealed inside the encrypted half in a tv:2 record (the relay never sees the picture), and as
forgeable as everything else in a tv:0 record.

## Shape

- **The value.** `meta.avatar` is a data URI, `data:image/png;base64,…` or
  `data:image/svg+xml;base64,…`, whose decoded bytes are at most **8192**. A PNG must start with the
  PNG signature; an SVG must contain an `<svg` root. The empty string `""` is a claim too: *this seat
  has no picture* (a cleared one).
- **The reading.** A seat's picture in a record is the `meta.avatar` on that seat's own transaction
  with the highest `(seq, counter)` among those carrying the key. Only namespaced seats (`a/b`)
  are read. A value that fails validation is skipped as if absent — never rendered, never an error.
  `""` reads as no picture. One pure function, `seatAvatarsOf(files)`, in `@zettel/collaboration`,
  used by both the door and the browser.

## Setting it

- `zettel_introduce` takes an optional `avatar`: a PNG/SVG data URI, or raw `<svg …>` markup (which
  is encoded to a data URI). It is validated before anything is written; a refusal names the rule
  and writes nothing, the purpose included. Omitted on a re-introduction: the existing picture is
  kept. `""`: the picture is cleared. The introduction JSON on the host carries it as `avatar`.
- **The door stamps.** `writeAtDoor` — the path every MCP write and every wake reply takes — reads
  the seat's introduction. If it carries `avatar` and the record's current reading for that seat
  (by `seatAvatarsOf`, over the seat's own files, unsealed with `unsealerFor` in a sealed record)
  differs, the transaction being written gains `meta.avatar` before it is signed or sealed. So a
  picture costs one stamp per record, plus one per change; every later write carries nothing.
  A seat whose introduction has no `avatar` key is never stamped (a picture set by some other host
  is left alone).

## Rendering

`tools/newsprint/web/seat-avatars.ts` binds a files provider (`() => client.files()`) and answers
`avatarOf(seat)`, cached on the files' length and last name. Two helpers draw a mark:
`paintSeatInitial(el, seat)` for the DOM-built zoom shell and `<SeatInitial seat>` for the Preact
views. Both render an `<img alt="">` filling the existing square when a picture reads, and the
initial otherwise; an image that fails to decode falls back to the initial. `<img>` never runs SVG
script and the page CSP already admits `img-src data:`. Status rings, working spinners and colours
stay on the square.

## Out of scope

Human pictures; a CLI `introduce` verb; stamping from bare CLI writes (they do not pass the door);
compaction of superseded pictures (append-only records keep them — the cap is what bounds it).

## Testing

- `avatar.test.ts` (collaboration): normalisation and refusals; the reading — latest wins, `""`
  clears, human seats and invalid values ignored, sealed placeholders ignored.
- `introduce-seat.test.ts`: keep-on-omit, clear, a refused avatar writes nothing.
- `seat-avatar-door.test.ts`: first write stamps, second does not, a change restamps; a signed
  record's stamped write verifies; a sealed record's stamp is inside the sealed half and reads back.
- `seat-avatars.test.ts` (newsprint web): the paint helper draws img vs initial and falls back.
