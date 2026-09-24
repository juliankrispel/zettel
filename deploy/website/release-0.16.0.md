# Colophon 0.16.0

Published on 2026-09-24 from `f97572ca`, with CLI `0.175.0`. `main` was **not** pushed before
publication (no push was requested for this release). 7 commits since 0.15.1's build point — the
third release of the day.

## Release notes

- A conversation is now one list of replies in the order they were written, instead of tucking some of them onto a page of their own. Replies that answered a particular message say so, with a line naming it that takes you there.
- Reply from the box at the foot of the conversation. The Reply button on each individual message is gone, along with the "3 replies ›" row that opened a separate page.
- Links to a reply still work, including ones made before this change: they open its conversation with that reply in view.

Copy checked against the changelog guard **by hand, without Jev** — the `typesafe-ai` skill was not
available in the session that prepared this, as for 0.12.1 through 0.15.1.

**Minor, not patch**: a reader has something to *unlearn*. The per-message Reply button and the
reply-count door are gone.

## Deep threads are OFF, not deleted

Owner's call, 2026-09-24: *"disable deep threads for now, regular threads will do."* A branch used
to be a second **level** — a page of its own (Level 3) behind a reply-count door, with a per-turn
`Reply` that started one. Now every reply is a turn on the thread's one list, in written order, and
what a turn answers is said in words by a reference label that opens it.

`DEEP_THREADS = false` in `tools/newsprint/web/.shell/zoom/conversation/branch.ts` selects the fold.
Level 3, the door, the `Reply` affordance and their tests are all still present, exercised through
an explicit argument (`conversationTree(t, true)`, `mountConversationPage({deepThreads: true})`,
`reviewReplies(doc, seat, true)`).

**Why a constant rather than a deletion.** The first design retired Level 3 outright and was
approved; implementing it revealed the cost — 16 tests specifying the branch feature would be
deleted or rewritten, which is the expensive and hard-to-reverse half of the change. Against
*"for now"*, that argued the other way, so the work stopped and the owner chose the constant. The
trade accepted: unreachable code in the shell, in exchange for a feature that stays specified.

**The record is not involved either way.** `in-reply-to` marks are written, read and preserved
identically in both modes, so flipping the constant restores every branch ever written — including
any written while it was off — with nothing to migrate. `zettel reply` takes the same handles and
writes the same marks; only its help text changed, because "joins that reply's branch" no longer
describes what a reader sees. **Row 177** on the task board files the eventual keep-or-delete
decision as low priority, to be made on whether anyone misses the second level rather than on the
code.

One defect flattening had to fix rather than inherit: a turn whose `pointsAt` is null **answers the
head**, which the branch said by position. Flat, position says nothing, so the head becomes that
turn's reference — otherwise the commonest case of all, a direct answer, is the one that silently
loses what it answered. Caught by a test, not by reading.

## Relay

Not updated. Nothing relay-facing changed since 0.12.0.

## Verification

- `dist-build.sh` (run by Julian, one run): Developer ID signing, notarization, stapling and
  Gatekeeper assessment passed for app and DMG. The bundled sidecar reports
  `zettel 0.175.0 (f97572ca)`.
- The bundle matches **its own per-file manifest, 56 of 56**, so nothing altered it after the build
  measured it.
- The updater archive verified against the shipped public key in-build and **again after
  download** — the fetched `Colophon.app.tar.gz` installs a host printing
  `zettel 0.175.0 (f97572ca)`.
- Uploaded to `releases/.incoming-0.16.0/` and renamed into `releases/0.16.0/` only after the three
  remote SHA-256 sums matched the local ones.
- **Checked from outside the server**: all three files fetched over HTTPS matched their local
  SHA-256 exactly. The app inside the downloaded DMG reports 0.16.0 and is accepted by Gatekeeper
  as `source=Notarized Developer ID`.
- Feed switch (run by Julian): locked atomic rename, 0.15.1 → 0.16.0. The previous feed is saved at
  `/var/lib/docker/volumes/caddy-config/_data/colophon-latest-before-0.16.0.json` and still reads
  0.15.1. The live manifest is **byte-identical** to the staged one, served `Cache-Control:
  no-store`. 0.15.0 and 0.15.1 downloads remain reachable for rollback.
- Before the build: `node scripts/typecheck-all.mjs` → `typecheck-all: clean` on merged main. Full
  vitest run compared to main **by failing test NAME**: 12 failures on both, **none new**. CLI suite
  1743/1744; the single failure (`char-answer`'s merge-base golden) fails on `main` too. 321
  conversation tests and 19 review-queue tests green.

## Signed artifacts

```text
5ceadb5e21ac4b31292cbca97cc038e5535880443e1cd16b11d86516eb4ba279  Colophon-0.16.0-arm64.dmg
91a34e92544c77b5ba67311cd98535aa7cb0509c6f179c727dc627f15395e7a7  Colophon.app.tar.gz
2fbd81dc228538bd27e16fb66523b1539ac9171b24a1dd80223eec8876df45bf  Colophon.app.tar.gz.sig
14e5a25c7fd8151d119d0dca9ab268fa062ba18ea7c3cb64f0535b5b658a3e76  latest.json
```

Installed users can choose **Colophon → Check for Updates…**. New installations can download
the [Apple silicon DMG](https://colophon.news/releases/0.16.0/Colophon-0.16.0-arm64.dmg).

## Not done, named rather than implied

- **No flattened thread has been seen in a browser.** Every assertion behind this release is jsdom:
  321 conversation tests, none of which has eyes. This release changes how *existing* conversations
  read — a branch reply written days after its neighbours now sits where it was written, not tucked
  under its head — and "different" versus "wrong" is a judgment no assertion makes. The owner was
  asked to look before the feed switch. **The check that counts is opening a conversation with
  branches in it and deciding the ordering reads correctly.** If it does not, it is a change to the
  fold, not a rewrite.
- **The reference label's appearance is untested visually**, at any width. It is new text in every
  flattened conversation and has had no browser check at 1440 or 768.
- Carried forward, unchanged by this release: the container reference-skip gap (a mount-time
  O(document) rebuild), the post-restart CPU storm and the tray's 250ms whole-library sweep, blocked
  record compaction, and 0.15.0's two unconfirmed changes (Choose on a live question card, the
  nested-bullet flicker).
- Install from the public DMG on a second Mac, and a native update-and-restart, remain not done.
