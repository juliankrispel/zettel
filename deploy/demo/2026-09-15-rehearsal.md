# Nik demo preparation — 15 September 2026

## Built

- Apple silicon Colophon **0.5.43**, bundled CLI **0.151.1**, source **3d55418a**.
- Native executable and bundled Node are both arm64. Bundled Node reports the expected CLI version/build.
- Developer ID signature, nested signatures and Node JIT entitlements verified by `dist-build.sh`.
- Mounted the final DMG read-only: it contains Colophon.app; nested signature verification passed outside the sandbox, and its bundled CLI reports 0.151.1 / 3d55418a.
- **Not notarized yet**: `colophon-notary` is not in the login keychain. Gatekeeper currently reports `Unnotarized Developer ID`.
- Deliverables are in the task worktree's `artifacts/nik-demo/delivery/` (DMG, private invitation, guide and SHA-256). They are not committed.

## Rehearsed on the delivered server bundle

`node deploy/demo/rehearse.mjs artifacts/nik-demo/zettel-0.151.1.tgz` passed with Node 22.22.2.
Two independent npm installs, HOME and all three XDG directories were isolated. Both connected
to `https://relay.colophon.news`. Rehearsal state and host logs remain under
`/private/var/folders/r2/81ghn2kn4dl5f1cvlpdnrr6c0000gn/T/colophon-demo-check-s7LVgg`.

- Sealed record preparation, invite, join and initial history.
- Concurrent edits in both directions.
- Guest reply, remote agent mention and scripted responder answer.
- Suggestion acceptance and propagation.
- Delivery after 65 seconds idle.
- Guest stopped while the host wrote; restart caught up.
- Final full readings were identical. Both rehearsal hosts stopped cleanly.

This is two processes on one Mac, not two physical laptops. It checks the packaged server and
public relay, not native first-run UI or Gatekeeper on Nik's machine. The responder was scripted,
not an LLM. The tarball was packed without rebuilding after the app's sidecar build.

## Defect caught and fixed

The first two rehearsals delivered a guest's first text edit but failed to deliver its next reply.
A saved join binding used `/var/...`; the shelf resolved the same directory to `/private/var/...`.
The outbound notification compared paths without resolving symlinks and silently found no binding.
The first edit had crossed only because an incoming relay event also triggers reconciliation.

A focused regression test failed with zero pushes, then passed after both directory lookups reused
the existing canonical-path helper. All 20 focused relay/version checks passed, as did CLI typecheck.
The complete original public-relay rehearsal then passed. Commit: `3d55418a`.

## Real demo record

- **Nik demo 2026-09-16**, sealed, created as confirmed seat `agent/demo`.
- Julian admitted at birth; existing `archivist/claude` granted.
- Shared through the public relay before the invitation was minted.
- **Nik's invitation has not been redeemed**. It is stored privately, mode 0600.
- The actual archivist responded to a smoke-test mention and left a suggested “the” → “our” edit
  open for the meeting. This ran on Julian's existing host **0.148.2**, not the new app.

## Remaining before the meeting

1. Julian creates the `colophon-notary` profile; notarize/staple the final DMG and refresh its checksum.
2. Julian quits the old Colophon app and launches the new one. Verify host CLI **0.151.1** / build **3d55418a**.
3. Nik installs on his real Mac and uses his reserved invitation once. Check native launch,
   shared typing, the real agent response and acceptance in the editor together.

Attachments are local-only: cards sync but bytes do not. Cross-machine file downloads are outside
this meeting's demonstrated scope.
