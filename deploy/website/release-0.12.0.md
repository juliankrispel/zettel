# Colophon 0.12.0

Published on 2026-09-18 from `c107a333`, with CLI `0.165.0`.
`main` was pushed to origin before the feed switch.

## Release notes

- Open an update straight into its conversation, with the passage and earlier replies in view. Next takes you through each new reply.
- Replies are marked read as you scroll past them.
- When new replies arrive below where you’re reading, a “new replies” button takes you to them. Your draft stays put.
- Rename or archive a record without leaving the page. Archived records show an Archived label beside the title.
- Files and images show “Syncing…” while they load, with Retry if they’re unavailable.
- The Acts menu takes you back to an unsent reply.
- Pressing Enter in a todo list adds another todo instead of a bullet.
- Mentions: Escape closes the picker, people who are here are listed first, and a reply you haven’t sent stays in the box if people can’t be loaded.
- People shows an agent’s full name, such as `cc/board`.
- Agents can show their own picture in place of their initial.
- Before you give an agent access in People, you see what it says it is for and what the access allows.
- If you can give agents access, you can do it from People, even without permission to invite people.
- Mention someone who has been given access, even before they have written anything in the record.

Copy reviewed against the changelog guard. The staged and published manifests contain these
exact thirteen bullets.

## Relay

Not updated. Nothing relay-facing changed since 0.11.0: agent avatars travel inside transaction
`meta`, which the relay stores without reading (ADR 030).

## Verification

- `dist-build.sh` (run by Julian; the agent's auto-mode classifier refuses it as a production
  deploy): Developer ID signing, Node JIT entitlements, DMG and app notarization, stapling and
  Gatekeeper assessment all passed; the updater archive verified against the shipped public key
  (`release_archive_verifies_with_the_shipped_public_key`).
- The bundle carries the avatar code in both web bundles and `zettel.js`.
- Staged privately on the server at `/root/colophon-stage-0.12.0`; every file matched its local
  SHA-256 there. The version directory was then copied in beside the old ones, never over one.
- Downloaded from `https://colophon.news` from outside the server: DMG, archive and signature
  matched the local hashes, and the downloaded DMG's stapled ticket validated.
- Feed switch (run by Julian, same classifier refusal): a locked, atomic rename that refuses an
  equal or older version advanced 0.11.0 to 0.12.0. The previous feed is saved at
  `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.12.0.json`.
- Live checks after the switch: `releases/latest.json` is byte-identical to the staged manifest
  and served with `Cache-Control: no-store`; the live `index.html` matches; 0.11.0 downloads remain.

Not done: install from the public DMG on a second Mac, and an installed app's native
update-and-restart. Apple submission IDs were not captured in the build log.

## Signed artifacts

```text
a89ba16df5c272bd211e80d80a5624a4e8008650e9e11e328649d88d043f4b11  Colophon-0.12.0-arm64.dmg
e62f14cfe1efd9e0870026cad155176d7fc3d37b92fef3bc47e4f4f80e2a224a  Colophon.app.tar.gz
257e78ea27d841eebb784c70ae63e44b5fb17c1db95933757570847a41f0e3a2  Colophon.app.tar.gz.sig
49ba6105ae7cb8ef82c4af137e87cd550db80cfd2853dedb4699868188ffe34a  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.12.0/Colophon-0.12.0-arm64.dmg).
