# Attachment sync

Files and images referenced by shared records travel through the relay. Both document
islands and reply attachments use the same path. Existing referenced attachments are picked
up on the next reconciliation; unused uploads and unrelated files stay local.

## Transfer

The record still refers to `assets/<sha256>.<extension>`. The host uploads missing bytes and
fetches missing files after transaction reconciliation. A live host transfers attachments
independently of text, retries pending work every 15 seconds, and reconciles after relay
notifications and reconnects. Opening a missing attachment also waits for an active transfer. The local event stream
announces arriving assets so failed images in documents and replies reload automatically.

Each transfer is bounded by the existing 25 MiB upload limit. Downloads must pass signature,
decryption and content-hash checks before an atomic local install. Existing files are not
overwritten. Symlinked assets are refused. A transfer failure leaves the card in the record
and the bytes pending; it does not discard edits or publish a partial file.

## Relay protocol

- `GET records/<id>/manifest` adds `assets`, an array of available opaque IDs.
- `POST records/<id>/assets` stores a signed attachment packet.
- `GET records/<id>/assets/<asset-id>` returns that packet.

These routes live under `/.well-known/zettel/relay/`. The relay accepts uploads from current
record members only, verifies the Ed25519 signature, checks the record's encryption regime
and epoch, and enforces the size limit. Reads retain the relay's existing capability-by-record-ID
policy. A packet's signature covers its version, record ID, asset ID, epoch, seat, key and data.
Packets are stored atomically and retained with the mailbox; repeated uploads never replace them.
The existing SSE channel sends an attachment arrival as a reconciliation signal. Reconnects
recover through the manifest, so attachment events need no durable event log.

Clear records send base64 file bytes. Sealed records reuse the existing `sealContent` primitive
with the epoch of the transaction referencing the attachment and `asset/<opaque-id>` as the
file name for key derivation. The opaque ID is HMAC-SHA256 under that epoch key over the
`zettel/asset-id/v1` domain, record ID, epoch and local asset path (NUL-separated).
No original filename, plaintext content hash or file bytes are exposed on the sealed relay.
An attachment referenced in more than one epoch is stored under each needed epoch; changing
membership therefore follows the record's existing history and revocation rules.

The v1 packet uses base64 twice for sealed content, reusing the established string-sealing
format. The HTTP envelope is bounded at 48 MiB. Transfers are buffered one at a time per record;
streaming is a later option if the 25 MiB limit changes. Files already present both locally and
on the relay are not reread on every typing batch.

## Rollout

Upgrade the relay before releasing the desktop client. No record migration is needed. New hosts
recognize an old relay by the missing `assets` manifest field and report pending attachments;
transaction syncing continues. Older hosts ignore the added manifest field and continue to work,
but need an app update to fetch attachment bytes. Existing documents remain readable throughout.
