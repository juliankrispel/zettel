# Attachment sync

Files and images now transfer through the relay from document blocks and replies. Sealed
records encrypt bytes under the referencing transaction's epoch; the relay sees signed packets
and opaque asset IDs. Only record-referenced assets are offered for transfer.

Live hosts transfer attachments independently of text edits, retry pending work, and reconcile
on reconnect. Downloads verify signatures, encryption and hashes before publishing complete
files locally. Neither relay packets nor local files are overwritten. Failed images recover
from local asset-arrival events in both document and reply renderers.

## Verification

- 66 CLI, relay, encrypted-sync, attachment and version checks passed. The six attachment
  scenarios cover both record regimes, document images and file islands, reply files, empty
  files, orphan exclusion, persistence, idempotency, corruption, interrupted transfers,
  unauthorized/revoked uploads, post-revocation confidentiality, old relays and symlinks.
- The live two-host test pauses and fails an upload while proving that text reaches the peer;
  the attachment then arrives automatically. HTTP checks cover editor download URLs,
  download headers and the local asset event stream.
- 54 frontend/image checks passed, including failed-image recovery and preserved captions.
- All four TypeScript projects and the CLI/editor bundle build passed. Workspace dependencies
  resolve inside this worktree. The final attachment notification checks passed again after review.

## Rollout and limits

CLI version: 0.159.0. No record migration or new dependency. The 25 MiB limit remains;
packets are buffered serially per record and sealed transfers use the existing string-sealing
format. The wire limit is 48 MiB. Host-local assets retain their existing plaintext storage.

Upgrade the relay before publishing the client. Old relays keep syncing transactions and
leave attachment bytes pending. Older clients need an update to fetch them. No production
relay, installed app or real record was changed in this task.

Protocol and rollout: [attachment sync](../docs/attachment-sync.md).
