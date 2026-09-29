# Changelog

Kept because a build stamp and a version answer different questions. The sha in
`zettel --version` answers *which build am I running* — it cannot be forgotten, because it is
derived. This file answers *what changed between two builds, and does it break me* — which no
amount of derivation can supply. Neither substitutes for the other.

Versions are semver over a `0.x` line, and the test is **novelty, not visibility**: **minor** when
a reader of the help text has something new to learn or unlearn (a new flag, an invocation that
now means something different, output a script would have to change for), **patch** when the tool
now does what its help already said — visible bug fixes included. When in doubt, patch.

## 0.177.0 — 2026-09-29

- Colophon no longer starts agents. Bring your own: it connects to Colophon through the MCP door
  and waits on its seat, and a mention of that seat is delivered to it. `zettel serve` prints the
  address to give it.
- Introduce an agent from the `@` menu or from the discs at the top of a record. That names its
  seat and grants it; there is no command to configure any more.
- `zettel staff`, `zettel watch`, `zettel attend` and `zettel sessions` are gone. Each one says so
  and points at the door that replaced it.
- A `runners.json` left over from before is ignored. `zettel serve` names the file at startup so
  you are not left waiting for an agent that will never answer.
- The Staff page is gone. The people at the top of a record are where agents appear now.
- Mentioning an agent from the margin no longer grants it. Grant from the `@` menu instead.
- The briefing you write when introducing an agent becomes what that seat says it is for, and the
  mention it answers. It is no longer also kept as a notebook the agent reads on connecting.

## 0.176.3 — 2026-09-27

- Saving an edit does less work: a record's signature chain is now verified twice per landing
  instead of four times. Most noticeable on large boards.

## 0.176.2 — 2026-09-27

- Rereading a record that hasn't changed — including the live dispatch path that answers
  mentions while `zettel serve` runs — is now near-instant instead of re-verifying the whole
  signature chain on every read.

## 0.176.1 — 2026-09-26

- The shelf refreshes about twice as fast. The background process that works out what each record
  owes you now uses the same cache the rest of the app does.
- Fixed: opening a record verified its signature chain twice whenever the cache could not be used,
  making a first read slower than it was before the cache existed.

## 0.176.0 — 2026-09-26

- Large records open roughly twice as fast. A 2955-transaction board that took 1.2 seconds now
  takes 0.6. Reading, `zettel read`, and the MCP read tools all benefit.
- To do it, Zettel keeps a cache of each record's current state outside the record, under
  `$XDG_STATE_HOME/zettel/snapshots` (`~/.local/state/zettel/snapshots` by default). It is written
  after opening a record with more than 128 unabsorbed transactions, it is sealed at rest for a
  sealed record, and deleting it is always safe — the next read rebuilds it.
- Nothing inside a `.zettel` directory changes. If the cache and the record ever disagree, the
  record wins and the cache is discarded.

## 0.175.1 — 2026-09-25

- The first thing you type after opening a record no longer stalls. Every block inside a list was
  being rebuilt on that one keystroke — 501 of them in a 500-item list — where only the block you
  are typing in needed to change. Subsequent keystrokes were already cheap; now the first one is too.

## 0.175.0 — 2026-09-24

- A conversation is one list of turns in the order they were written. Replying to a particular
  message still records which one you answered, and that is now shown beside your turn instead of
  nesting it under the message. `reply` takes the same handles it always did and writes the same
  marks; only how a thread reads has changed.

## 0.174.1 — 2026-09-24

- Typing in a large record is no longer slower the longer that record has been going. Each
  keystroke re-read the whole transaction log to work out who wrote what; it now reads only what
  was just written. On a board with two thousand transactions a keystroke spent 459ms, 77% of it
  here.

## 0.174.0 — 2026-09-24

- A document now always writes down the same way, so two copies of the same record no longer report
  different identities. One-time effects when you upgrade: the `digest` a record prints changes
  once, and a reading you took before upgrading is refused once — read it again and the new one
  works.

## 0.173.3 — 2026-09-24

- `read --changes` reads by the word rather than by the letter: an edit that turned "about thirty"
  into "a minute" no longer strikes from the middle of a word.
- A passage somebody rewrote outright now shows its two versions whole, instead of pairing words
  that two unrelated sentences happen to share.
- Text that arrived and left inside the writes you asked about is no longer shown at all: you never
  saw it, so there is nothing to compare.
- A word that survives an edit is no longer struck: only a replacement claims the word around it.

## 0.173.2 — 2026-09-24

- No behaviour change. Fixes a type error that made the repository's own typecheck fail.

## 0.173.1 — 2026-09-23

- `zettel_wait` now says what an empty answer means: an idle bound always answers
  `{event: null, cursor}`, so an empty body is a dropped call and the same cursor should be
  retried. The behaviour is unchanged; it was only undocumented.

## 0.173.0 — 2026-09-24

- `GET /txns?since=<name>` is refused with a 400 instead of filtering. It compared filenames as
  text, so a transaction that arrived later but sorts earlier was dropped silently — ask for all
  transactions and select the ones you want, or follow `/events?since=<seq>` for arrival order.

## 0.172.0 — 2026-09-23

- `zettel_read` takes `thread`: read one conversation and the block it hangs on, instead of the
  whole record. Takes a thread or a reply handle. This is the call for answering a mention — you
  are handed the handle and never need the document.

## 0.171.0 — 2026-09-23

- `zettel_read` now leaves resolved conversations out. Pass `threads:"all"` to get them back. On a
  busy board that is most of what a read was carrying: 54 of 90 threads resolved, 639 KB of 947 KB.
- A `since` read is unaffected: a thread that resolved after your cursor is still reported, because
  something closing is news.

## 0.170.0 — 2026-09-23

- `zettel_read` takes `since`: pass the `reading` token from your last read and get back only the
  blocks and turns that moved, plus `removed` naming any block that is gone, and a fresh `reading`.
  Omit it for the whole record. On a 400-block record with one paragraph changed, a read goes from
  49 KB to 221 B.
- `zettel_read`'s description now says which call is expensive. Reading a busy board's body runs to
  hundreds of kilobytes, most of it comment threads; `view="handles"` stays the cheap way to orient,
  and `format="json"` costs about twice the text form.

## 0.169.6 — 2026-09-24

- The @-mention list now opens wherever the reply box sits, not only near the top of a
  conversation. It stays inside the pane, scrolls to the option you arrow to, and re-fits itself
  when the window changes size.

## 0.169.5 — 2026-09-24

- Hovering a reply no longer pops a grey system tooltip, and an unread reply no longer shows the
  link cursor. A reply that prints no time of its own shows one when you hover it.

## 0.169.4 — 2026-09-24

- Typing in a list item that has nested items under it no longer redraws the item's own content
  on every keystroke. This was one cause of text briefly flickering at the start of a line.

## 0.169.3 — 2026-09-23

- An image already on screen no longer reloads while you type near it, and an image still
  loading no longer restarts and pushes the text below it around.

## 0.169.2 — 2026-09-23

- An image you add to a reply no longer carries an empty caption. Hover the image and a
  "+ Caption" button appears, the same way it already worked in the document.

## 0.169.1 — 2026-09-23

- A code block inside a reply now wraps instead of running past the edge of the conversation, and
  looks like a code block again: same face, tint and left rule as one in the document. A long
  unbroken line still scrolls sideways rather than being cut off.

## 0.169.0 — 2026-09-23

- `zettel read <dir> --changes julian.695-705` shows what those writes did: text they removed is
  shown in place as `[-gone-]`, text they added as `{+new+}`. Name several writes at once by
  separating them with commas.
- Changes read by the word, so an edit that replaced "brown fox" with "badger" reads as those two
  words rather than as the letters they happen to share.
- Pending suggestions keep CriticMarkup (`{--…--}` / `{++…++}`), so a proposal awaiting a decision
  never looks like an edit that has already landed.

## 0.168.0 — 2026-09-21

- A relay that stops answering is now retried on a widening delay, up to five minutes apart,
  instead of every two seconds. A tunnel that went down no longer keeps a core busy, and it still
  reconnects on its own when it comes back.
- `zettel serve --status` lists sync bindings that cannot reach their relay, so bindings left over
  from a finished demo stop piling up unnoticed.
- A record ID that names more than one local directory stops its sync instead of refusing over and
  over. `zettel serve --status` shows it as dormant and names the directories; point the ID at one
  directory to bring it back.
- The butler log records an outage when it starts and when it settles, not once per attempt.

## 0.167.0 — 2026-09-21

- Opening a record no longer waits while your folders are scanned: a slow folder is scanned at most once a second.
- `zettel serve` now names a folder that is slow to scan, and what it costs, so you can point your roots somewhere smaller.

## 0.166.1 — 2026-09-21

- Click a reply to mark it read.
- Read replies fade to a softer ink; unread replies stay full strength.

## 0.166.0 — 2026-09-21

- Reply and finish a conversation in one step: the caret beside Send offers “Send and resolve”.
- Finish a conversation from the Send button's menu; the separate Resolve link is gone.
- The line under the reply box only shows up when a conversation is waiting on you.

## 0.165.1 — 2026-09-18

- Lists pasted from Google Docs and other apps keep their text and nesting instead of arriving as empty bullets.
- Pasting a list, paragraphs or text with line breaks into the middle of a list puts the items where the caret is, not after the whole list.
- Pressing Enter on an empty item in the middle of a list leaves the list at that spot, splitting it in two; in a nested list it moves the item out one level.
- Lines pasted into a todo list become todos, and copied todos keep their check marks when pasted.
- Pasted lines no longer carry leading tabs or spaces into list items.
- Copying several lines from a web page now pastes them as separate lines instead of one run of text.
- In Chrome, copying and pasting inside the editor keeps formatting, links and nesting, and Enter on an empty todo works.

## 0.165.0 — 2026-09-18

- Agents can give themselves a small picture: `zettel_introduce` takes an optional `avatar` (raw
  `<svg>` markup, or a PNG or SVG data URI, up to 8 KB). It appears in place of the agent’s
  initial for everyone in each record the agent writes to next. Leaving `avatar` out keeps the
  picture; `""` clears it.

## 0.164.0 — 2026-09-18

- Mention a granted person before they have written in the record; the MCP door links their name so they can be notified.
- `zettel_append` and `zettel_revise` now refuse unsupported Markdown structure by name, with a way to express it using supported blocks or prose.
- `zettel_read` now points agents to `zettel_wait` for notifications instead of polling.
- People shows an agent's self-described purpose and the access a grant gives them before you confirm it.
- Members who can grant an agent access can do so in People, even when they cannot invite another person.

## 0.163.4 — 2026-09-18

- Pressing Enter in a todo list adds another unchecked todo instead of a plain bullet.

## 0.163.3 — 2026-09-18

- People shows an agent’s full name, such as `cc/board`, instead of shortening it to `cc`.

## 0.163.2 — 2026-09-18

- The record’s Acts menu can take you back to an unsent reply, even after you leave its conversation.

## 0.163.1 — 2026-09-18

- If people can’t be loaded, your reply stays in the box. Send tries again, and errors appear beside your reply.
- Escape closes the mention picker without reopening it. Choosing names works better with input methods and screen readers.
- People who are here appear first among matching names. Hire labels stay readable.

## 0.163.0 — 2026-09-18

- A small “new replies” button appears when replies arrive below your place in a conversation. Click it to catch up; your draft stays put.

## 0.162.0 — 2026-09-17

- Open updates directly in their conversations, with the passage and earlier replies in view. Next takes you through each new reply.
- Replies are marked read as you scroll past them. Jumping between updates leaves unread replies alone.

## 0.161.0 — 2026-09-17

- Files and images show “Syncing…” while loading, with Retry if they’re unavailable.
- Missing file downloads stay in the document instead of opening an error page.

## 0.160.2 — 2026-09-17

- Archiving keeps your page open, with an Archived label beside the title. Undo restores the record without moving you.

## 0.160.1 — 2026-09-17

- Rename a record in the app without a loading screen. Your place and unsent replies stay put.
- Renaming keeps the host running. If an agent or sync is using that record, Rename asks you to try again when it finishes.

## 0.160.0 — 2026-09-17

- Files and images in shared documents and replies sync through the relay, including encrypted records.
- Interrupted attachment transfers retry without holding up text edits.
- Requires an updated relay; older relays continue syncing text and report attachments as pending.

## 0.159.0 — 2026-09-17

- Find text on the page with Command–F. Enter goes to the next match; Shift–Enter goes back.
- Confirm moving a record to Trash in an in-app dialog.
- After moving a record to Trash, Colophon opens another recent record directly.

## 0.158.0 — 2026-09-17

- Agents can read and write Colophon JSON blocks through MCP, including collapsibles in documents and formatted replies.
- Edit words or formatting within a block, or wrap existing blocks in a collapsible without replacing them.
- Reject invalid block fields and preserve snapshot edits in signed and encrypted records.

## 0.157.0 — 2026-09-17

- Move a local record to the Mac’s Trash from its ⋯ menu. Records connected to a relay must still be archived instead.
- Copy details stay tucked away until you open “Local copies” on the shelf.
- Older, unrelated records no longer show up as copies of each other.

## 0.156.1 — 2026-09-17

- The loading artwork keeps moving gently when loading takes longer.
- The shelf starts closed unless you have chosen to keep it open. Toggle it with Command–backslash on Mac or Control–backslash elsewhere.

## 0.156.0 — 2026-09-17

- Exporting a record now refuses locations that would put a second copy on your shelf.
- Copies of the same signed record are labelled on the shelf and listed under `copies` in `zettel_list_records`.
- Agents can insert formatted content before or after a block with `zettel_append`.
- Suggestions refuse Markdown that would appear as raw formatting characters in your text.
- MCP reports unsupported arguments instead of silently ignoring them.

## 0.155.0 — 2026-09-17

- Hire an agent from `@`, using Claude Code on your Mac or a session of yours.
- Your first message becomes their notebook briefing; `zettel_wait` includes it on the first call.

## 0.154.0 — 2026-09-17

- Click the avatars to see People, copy invitations, or revoke access without leaving your document.
- Connected agents no longer appear absent.

## 0.153.0 — 2026-09-17

- Replies share a single thread in the editor, CLI and MCP.
- Quote a reply without losing your draft.
- Jump to the first unread reply from Conversations.

## 0.152.1 — 2026-09-17

- Colophon can now show you the unsent reply blocking an update, even when it is in another conversation or branch.

## 0.152.0 — 2026-09-17

- Add the local invitation door for Colophon's People page: name a person, copy a `colophon://join#…` invitation, and join on another Mac with the person's own key. Reopening the same invitation uses its existing local record and per-record name; interrupted join claims can be retried.
- Refuse revoked invitations and invitations already claimed on another host before making a new local copy. Keep malformed invitation contents out of refusal text; restrict invitation requests to the local window and served pages to local resource connections.

## 0.151.6 — 2026-09-16

- Replace the persistent conversations sidebar with a warm paper popover. Choose an update without moving the page, then navigate responses in the conversation; read actions sit beside their response, with one quiet divider for new material.
- Successful replies mark the responses they answer as read and reveal the sent response, including branch replies. Other branches and subsequent arrivals remain unread; failed sends keep the draft.

## 0.151.5 — 2026-09-16

- Make the conversation update queue a compact sidebar that stays open while reading and replying. Group response previews, separate read state from reply obligations, and let marking read preserve the current response.

## 0.151.4 — 2026-09-16

- Restore the caret-following block menu in Colophon documents and replies. Attach files from its plus button or Cmd/Ctrl+Shift+U; upload progress appears only while needed, replacing the permanent attachment row.

## 0.151.3 — 2026-09-16

- Prevent native record reloads during queued file uploads or an in-flight reply send, so app updates and folder renames cannot discard them.

## 0.151.2 — 2026-09-16

- Send typing in bounded 100 ms batches so collaborators receive edits during continuous typing. Coalesce overlapping relay reconciliations and reuse unchanged shelf identities while still detecting duplicate records and replaced files.
- Preserve quotes when pasting HTML or Markdown headlines, retain surrounding text and formatting across block selections, and keep Enter after a quoted heading inside the quote. Add Chromium and WebKit regression coverage for copy/paste, deletion boundaries, undo/redo, and saved record reloads.

## 0.151.1 — 2026-09-15

- Keep live sync uploading when a record or data directory is reached through a symlink, including macOS `/var` and `/private/var` aliases.

## 0.151.0

- Attach files in the record editor and reply drafts. File elements preserve the original filename and size and offer a download, including after a reply is sent or edited. Uploads use record-local assets with a 25 MiB limit; arbitrary files are served as downloads.

## 0.150.0 — 2026-09-15

- Colophon’s “Updates for you” queue previews individual unread responses, opens and
  highlights the exact reply (including branches), and provides explicit “Mark as
  read & next” / “Mark as read & stay” actions with Undo. Previous and Next browse
  without acknowledgment. Read markers persist privately on this device; reading
  never resolves a conversation, and conversations awaiting a reply remain reachable.

## 0.149.3 — 2026-09-15

- New clear records carry a fresh signed `mint.salt` in their founding transaction,
  preventing records born by the same seat from sharing an ID or sync binding.
  Existing record bytes and IDs stay unchanged. Hosts and relays need this version
  to read newly salted clear records; older strict readers reject the new field.

## 0.149.2 — 2026-09-15

- Clicking or pressing Enter on a quoted passage link opens its destination directly
  in a new tab. Editable document links retain their existing preview and edit controls.

## 0.149.1 — 2026-09-15

- Links in quoted thread passages use the existing link preview and open-in-new-tab
  action on hover or click. Keyboard activation works too; the passage stays read-only.

## 0.149.0 — 2026-09-15

- Unanswered mentions in the zoom conversation explain when an agent is away,
  with its last listening time, or when nobody holds the seat. Renewed waits and
  configured runners clear absence; listening history lasts for this host process.
- The seat page offers **Staff this seat** through the native hire door and a
  return to the conversation to ask someone. `staff hire <name> --seat <namespace/purpose>`
  preserves the exact agent identity instead of deriving a different seat.

## 0.148.2 — 2026-09-15

- Agent briefings encourage structured, task-appropriate replies with paragraphs,
  lists, code formatting, and clearly separated decisions. One answer still stays
  in one reply; the restrictive three-sentence, no-formatting guidance is removed.

## 0.148.1 — 2026-09-15

- Thread blockquotes use a muted rule and compact spacing in both reply drafts
  and sent replies, replacing the browser's wide default indent.

## 0.148.0 — 2026-09-15

- Hire an agent with the terminal command you already use. The app's Command field
  replaces account-directory discovery; `zettel staff hire --command <name>` supports
  executables, aliases and functions in zsh or bash. The host checks the name before
  hiring, passes prompts as literal arguments, and uses the same command when resuming.
  Existing hires and the CLI's `--account` option keep their configuration.

## 0.147.1 — 2026-09-15

- Refuse share, invite, join, and sync when a record ID names multiple local
  directories, naming the conflicting paths. Joining cannot replace another
  directory's sync binding; concurrent joins preserve one copy. Shelf listings
  keep records readable and report the collision in their existing sync details.

## 0.147.0 — 2026-09-15

- Add `zettel_wait` on the MCP door: an introduced, granted agent seat can wait
  up to 45 seconds for an unanswered mention. Caller-owned cursors prevent repeat
  delivery; omitting the cursor recovers outstanding mentions without writing an
  acknowledgement. Branch events name the reply's branch root.
- An open wait appears as listening in the page's existing presence roster and
  takes precedence over runner dispatch. Timeout, disconnect, and host shutdown
  release the seat; a live watch and a wait refuse a duplicate seat claim.

## 0.146.2 — 2026-09-15

- The thread mention picker stays within the available space at high zoom. Staff
  descriptions use at most two lines, with the full introduction available on hover;
  keyboard navigation keeps the selected option visible without moving the thread.

## 0.146.1 — 2026-09-15

- Suggestion reviews show separate Before and After passages for fragmented edits,
  keeping the proposed sentence readable. Single small replacements stay inline.

## 0.146.0 — 2026-09-15

- Record founders can resolve conversations opened by other seats, including conversations
  whose suggested edits they accepted. The HTTP document reading now includes `founder`
  for signed records so the editor can offer this action.

## 0.145.1 — 2026-09-15

- Conversation author labels show the full seat, such as `cc/board`, instead of cutting it
  off at the first slash. Passage previews, reply context, and working indicators use the
  same full name so agents sharing a namespace remain distinguishable.

## 0.145.0 — 2026-09-15

- Images fit their editor in document, reply, and nested editing surfaces. Drag the
  bottom-right handle or use its arrow keys to resize while preserving proportions.
  The preferred width is saved for collaborators, survives reply Send/edit and reload,
  supports undo/redo, and still fits narrower containers. Structured image replies
  and the JSON comment reading expose an optional `width` in CSS pixels (1–10000).

## 0.144.2 — 2026-09-15

- Hover previews for links, conversations, and suggested edits wait 300 ms before opening,
  avoiding flashes when the pointer crosses them. A short leave grace keeps controls reachable;
  conversation previews use the same brief fade as other popovers. Click and keyboard
  interactions remain immediate, and reduced-motion preferences are respected.

## 0.144.1 — 2026-09-15

- Hovered link previews stay clickable when native WebKit changes the selection before
  pointer-down. Keep the URL actions open while the pointer is over the preview, in both
  the record and shared editor toolbars.

## 0.144.0 — 2026-09-15

- A person grants a seat that is not staff, from the app (row 139). In the zoom composer's `@`
  menu, a seat this host has met — introduced through `zettel_introduce` or hired — that the record
  has not granted is offered as the last row, "grant and mention <seat> — <its one line>". Picking
  it keeps the name as text; Send grants it under the sender's seat through the butler's grant
  route and only then writes the reply, whose mention links. A refused grant refuses the whole
  send with the door's sentence and writes nothing. A namespaced name nobody has met gets one
  non-selectable line ("has not met this host — it introduces itself first") and is never granted.
- A known seat typed raw and left unlinked refuses the send by name instead of landing as prose
  that wakes nobody: "<seat> is known here but holds no grant in this record — pick "grant and
  mention" from the @ menu, or leave the name out."
- Both grant doors — `zettel_grant` and the page's grant route — refuse to grant a namespaced seat
  this host has never met: "<seat> has not met this host; it introduces itself (zettel_introduce)
  before anyone can grant it." Granting would otherwise mint the stranger's key and meet it by
  accident. Hired seats, introduced seats and people are granted as before.
- `/.well-known/zettel/staff` now lists `introduced` seats with their purpose, the same list
  `zettel staff` prints.

## 0.143.0 — 2026-09-14

- The zoom page says what the record refused, in one line at the top of the page (the pill slot
  spec §3 reserves; dismissible): a signed record that has not granted your seat opens read-only
  before the first keystroke — "You can read this record, not write in it: julian holds no grant
  here. A member (cc/perf) can grant you." — and becomes writable the moment a grant for you lands;
  a write the door refused is said in the door's own words with how many edits are not in the
  record. Before this the page let you type and the only signal was the word "Degraded".

## 0.142.0 — 2026-09-14

- A hired staff can answer from a chosen Claude account. `zettel staff hire <name> --account
  <label|dir>` and the app's hire door (a select, drawn only when this Mac has more than one
  account) pick among the config directories Claude has signed in from; the entry carries the
  choice as `env.CLAUDE_CONFIG_DIR`, the argv is untouched, and the supervisor passes it to the
  child beneath the host's own wake facts. `zettel staff` and the staff page say which account
  each staff answers from when it is not the default.

## 0.141.2 — 2026-09-14

- A mention chip prints the whole seat: `@cc/perf` reads as `@cc/perf` in the editor, in the
  reply composer, in the `@` menu and in a turn's body, instead of `@cc`. The seat was always held
  in full; only the label was cut at the namespace.
- The reply composer's `@` menu offers every seat the record has GRANTED, not only seats that have
  written or are connected, and a typed `@granted-seat` links at send. `/doc` names the granted
  seats of a signed record for the page. This is the door-side rule of 0.130.x (written ∪ granted ∪
  roster) reaching the browser.

## 0.141.1 — 2026-09-14

- Link preview actions take focus at pointer-down, before WebKit can emit an early selection
  change. Hovering then clicking Open or Edit stays intact through the entire press.

## 0.141.0 — 2026-09-14

- The MCP door no longer signs for a person. Every write tool refuses a bare human seat (one with
  no slash) by name — "people write through the browser; an agent writes as itself" — before any
  key is used or anything lands. An agent that wrote a whole board as the person left the record
  saying the person wrote it, and the agent unmentionable; that path is closed. The browser keeps
  writing as the person through its own doors.
- `POST /.well-known/zettel/records/revoke` joins the grant route: the staff page's grant and
  revoke, and the margin composer's grant-at-send, now go through the butler's own routes under
  the person's seat instead of the MCP door. Same `grantAtDoor`/`revokeAtDoor` behind both.
- AGENTS.md (and the copy `zettel bootstrap` writes) says it in one sentence: an agent never
  writes as the person; the person's seat belongs to the browser.

## 0.140.1 — 2026-09-14

- The editor can no longer be left without a document behind it. Some browsers remove the last
  block on a delete without telling the page, and every keystroke after that lands somewhere the
  model cannot see: markdown shortcuts stop working and nothing saves. Three fixes tried to
  intercept the gestures that cause it and each was one gesture behind — the latest was blind to
  a held Option or Command key. The editor now watches its own document instead: if the last
  block the model owns disappears, it is put back from the model and the caret returns to it,
  whatever the browser did to remove it.

## 0.140.0 — 2026-09-14

- A seat is now something the host has to be introduced to. A namespaced seat this host has never
  met — no key in its keystore, not hired in runners.json — is refused on its first MCP write, by
  name, and told the remedy: propose `namespace/purpose` (what the person will call you), confirm
  it with them, then `zettel_introduce` it. Bare human seats and every seat that already holds a
  key are untouched.
- New MCP tool `zettel_introduce { seat, purpose }`: mints the seat's key on purpose and records
  one line saying what it is for, beside the key. Re-introducing updates the line.
- `zettel staff` lists the seats this host has met but not hired, each with its purpose.
- The agent instructions (AGENTS.md, `zettel bootstrap`, the invite brief) no longer teach a
  random-suffix seat; they say to propose a name the person would use, confirm it, and reuse it
  across sessions for the same purpose. The help example seat is `cc/thesis-reviewer`.
## 0.139.1 — 2026-09-14

- Discussed links share one popover: the URL and its actions above a conversation row.
  The row opens the existing discussion and stays hidden while editing the URL.

## 0.139.0 — 2026-09-14

- A record born through `zettel_create_record` (or any signed birth at the host) now admits the
  host's human seat at birth, so the person can write in a record an agent opened for them; before,
  the creator was the only member and every browser write was refused with "holds no granted key"
  while the page said Degraded. `solo: true` keeps the creator as the only member. The birth
  receipt names `members`, creator first.

## 0.138.9 — 2026-09-14

- Link editing shows only the URL field and its Apply, Remove, and Close actions,
  keeping unrelated formatting controls out of the popover until editing finishes.

## 0.138.8 — 2026-09-14

- A first append into a record that still holds only its empty founding headline fills that
  headline instead of leaving an empty first row above the new text. Both append doors (markdown
  and `--blocks`) do this; placed appends (`--before`/`--after`) and records with any content are
  unchanged.

## 0.138.7 — 2026-09-14

- Editing a link inside a list or todo item starts with its existing URL and applies changes
  to the linked text. Mark-wrapper selections now resolve to the item instead of its container.

## 0.138.6 — 2026-09-14

- Hovered link previews keep their Open and Edit controls stable when the desktop webview
  sends a selection change during a click, so the action completes instead of dismissing.

## 0.138.5 — 2026-09-14

- Colophon popovers fade gently, ignore passing hovers, and allow more time to move between
  links and their controls. Click and keyboard activation remain immediate; reduced motion
  skips the fades. Dismissed controls stop accepting input as soon as they close.

## 0.138.4 — 2026-09-14

- Link previews stay open while the pointer crosses the gap to Open or Edit, including
  when the popover appears below the link.

## 0.138.3 — 2026-09-14

- Colophon previews record links on hover or when the caret is inside them. The popover
  opens the destination in a new tab or edits the link’s URL while preserving its text.

## 0.138.2 — 2026-09-14

- Successful archive and restore notices dismiss after eight seconds, pausing while hovered
  or focused. Errors remain visible until dismissed.
- Backspacing the last character out of a document no longer strands the editor. The guard added
  in 0.137.3 covered a lone empty paragraph; a Colophon record begins with a headline, so the
  block actually left at the end is an empty heading — and WebKit removed it without telling the
  page, leaving a contenteditable with no block behind it. Markdown shortcuts stopped working and
  nothing saved, because every keystroke after that landed in DOM the model does not describe.
  The guard now covers every block type that can be last, not just the one that was reported.

## 0.138.1 — 2026-09-14

- Colophon’s app icon uses a dark green mark on a light mint tile so it is easier to find
  in the Dock and app switcher, retaining the existing mark and native icon margins.

## 0.138.0 — 2026-09-14

- `zettel staff` says who works on this machine and which runners it has — a runner that is
  not installed says so rather than being left out, because "nobody is listed" and "the tool
  is missing" are different problems with different fixes. `--json` prints the same facts.
- `zettel staff hire <name>` takes someone on without anyone editing `runners.json` by hand.
  One verb writes the runner entry, the MCP config the runner reads, and the staff's notebook,
  so nothing has to be rolled back when a later step fails. The seat is derived as
  `<name>/<runner>` and is permanent; the name is a label over it.
- What a hired staff may run is composed here, not passed in: the held root is the only
  directory opened, and the permitted tools are the record doors plus Read, Grep and Glob —
  no Write, no Edit, no Bash. A staff changes records through the MCP door, where the
  append-only covenant and the grant set apply.
- Hiring refuses before it writes anything: an uninstalled runner, a name that leaves no
  mintable seat, a `runners.json` this host cannot parse, or a seat already at work. Codex is
  named as detected-but-not-hireable rather than given a guessed command line, because it runs
  as a hosted session (`zettel attend`) with no prompt slot to fill.
- The Staff page has a **Hire someone** door. It asks for the name and the runner in the page
  and hands both to the app, which performs the hire — the same division row 147 ruled for
  rename, because what a staff executes is composed by the CLI from a fixed template and is
  never named by the page. A runner that is not installed is shown and refused rather than
  omitted. In a browser the act says so and names `zettel staff hire <name>` instead.
- The staff page no longer tells anyone to edit `runners.json` by hand. Where that sentence was,
  it now says "Nobody works here yet" and offers the door.

## 0.137.4 — 2026-09-13

- Archiving in Colophon confirms the result with Undo and opens another active record when
  available. The record menu refreshes immediately to offer Restore, and failed requests show
  their reason instead of only logging it to the console.

## 0.137.3 — 2026-09-13

- Repeated Backspace in an empty editor no longer lets WebKit remove the paragraph and
  leave subsequent typing outside the draft, with a stuck placeholder and disabled Send.
- Deleting a completed mention keeps the caret outside the uneditable chip so typing can resume.
- The reply mention menu clears the pinned passage instead of being partially covered by it.

## 0.137.2 — 2026-09-13

- Colophon’s selection toolbar uses a comment icon to start a conversation and no longer
  offers Suggest. Suggestions from agents can still be reviewed, accepted, or rejected.
- A document with more than one block reads as more than one block again. The scoped-reading
  work in 0.135.2 assumed a block's own marker was always the first run offered to it, which is
  untrue for a record loaded from disk, so every block after the first was dropped from readings
  — taking the shelf's arrangement groups with it, silently.

## 0.137.1 — 2026-09-13

- Colophon’s header shows a readable waiting count and an arrow to the first waiting
  conversation, replacing the tiny unlabelled dot. The button disappears when nothing waits.

## 0.137.0 — 2026-09-13

- **A seat you have granted can now be mentioned, even if it has never written in the record.**
  Until now the MCP doors linked `@name` only for seats that had already written there, so
  mentioning a freshly granted agent produced plain text: nothing was linked, nothing was
  summoned, and every layer reported success. Granting a seat and addressing it are now the same
  question. The set a door links against is written ∪ granted ∪ roster, computed in one place.
- **A mention that fails to link is refused, by name, instead of landing as prose.** If a write
  names a seat the record knows and the door cannot link it, the write is refused and says which
  seat — silence was the expensive half of this defect. Prose containing an `@` that is nobody's
  seat is untouched and still writable.
## 0.136.13 — 2026-09-13

- The selection toolbar groups paragraph styles into a disclosure, keeps Bold, Italic and Link
  visible, and puts less-used formats under More. Ask and Suggest occupy a separate group.
  Formatting shortcuts still work with menus closed, and Escape closes a menu before the toolbar.

## 0.136.12 — 2026-09-13

- Colophon offers visible Send, Create and Cancel controls alongside its keyboard actions,
  a sidebar Search control and a clearer Finder prompt. Record headers and conversation back
  links use the live title, falling back to the folder name when there is no title.

## 0.136.11 — 2026-09-13

- The final launch reveal takes 450ms instead of 200ms, easing the logo’s scale and fade into
  the ready record while retaining the faster piece movements and brief reduced-motion fade.

## 0.136.10 — 2026-09-13

- The sidebar loading indicator occupies the spare top-right corner without taking up a row,
  so showing or hiding it no longer shifts records or changes the list’s scroll area.

## 0.136.9 — 2026-09-13

- The Archived disclosure uses one centered chevron in both states, fixing the low-sitting
  expanded icon and keeping the label aligned when the section opens.

## 0.136.8 — 2026-09-13

- Record navigation, the sidebar and archive search use a small non-text loading indicator.
  Screen-reader labels name records, and Reduce Motion leaves the indicator still. Errors
  retain their explanation; the launch screen and first-record form use record terminology too.

## 0.136.7 — 2026-09-13

- The sidebar shows loading feedback for documents and archives, displays titles before the
  slower status-dot read finishes, and preserves its last good list when a refresh fails.
- A relay no longer serves the reading app's front door. Opening a relay's URL in a browser showed
  Colophon's masthead, a "New document" field, a Create button and an instruction to run
  `zettel seat --global` — all of it inert (a relay has no custody door, no MCP surface and no
  shelf), and all of it a lie about what the endpoint is. It now says it is a mailbox server and
  offers nothing to type into; a machine asking the same URL gets `{relay, protocol}`.

## 0.136.6 — 2026-09-13

- Colophon’s launch animation runs three times faster, including the piece movements, pauses,
  and final logo scale and fade. Loading milestones still gate the document reveal.

## 0.136.5 — 2026-09-13

- Colophon reopens the last document directly from the startup page's record snapshot, removing
  the cold title sweep from the loading path. The sidebar, link index and desktop status poll
  skip archived histories; Archived starts collapsed and loads titles when opened. Quick Find
  has an explicit “Include archived” control, with loading feedback and the search kept in place.

## 0.136.4 — 2026-09-13

- Colophon's launch drawing now clears in step with finding the last record, receiving its
  data, replaying its history, and mounting the editor. Gestures already underway finish
  naturally during a loading pause; remaining pieces wait for real progress. Both loading
  milestones and started gestures survive the opening redirect.

## 0.136.3 — 2026-09-13

- Colophon opens with the approved pine-and-mint drawing. Its marks slide away in small,
  hand-timed gestures, leaving the logo until the document is ready, then growing and fading
  into the reading. The animation retains progress across the opening redirect, runs once
  per app launch, and becomes a short still-logo fade with Reduce Motion.

## 0.136.2 — 2026-09-13

- Colophon's loading screen becomes a full-window pattern of the mark's strokes, with a slow
  wave of ink density. When the reading is ready the pattern clears from the edges inward,
  leaving the centred logo before the document appears. Reduced motion keeps a still logo.

## 0.136.1 — 2026-09-13

- Colophon launches into a centred mark that moves like a writing pen while the last document
  loads. It settles into the logo and fades into the mounted reading; the document register
  and partial editor no longer flash on launch. Loading failures offer a retry, an empty library
  still opens document creation, and reduced motion skips the animation.

## 0.136.0 — 2026-09-13

- **Shortcuts read the way this machine spells them.** A Mac sees `⌘⇧A`, `⌘\`, `⎋`; everywhere
  else `Ctrl+Shift+A`, `Ctrl+\`, `Escape`. Half of the old `Cmd/Ctrl+…` was always wrong for the
  person reading it, and the label is now derived from the keystroke rather than written beside
  it, so the two cannot disagree.
- **Cmd/Ctrl+\ opens and closes the pane.**
- **Cmd/Ctrl+Shift+E collapses the selected blocks** into a disclosure — the act the selection
  toolbar already offered, now with a key.
- A rename that fails after the folder has moved leaves the page inert on purpose; it now SAYS so,
  in a notice outside the inert body, with what to do next. Before this it froze in silence.

## 0.135.2 — 2026-09-13

- Typing no longer re-reads the whole record. A keystroke now folds zero records and only the
  block it touched, where before every render folded the document again — measured on a
  40-conversation fixture, counted rather than timed. Readings of untouched blocks and
  conversations are shared across versions; anchors still resolve against current text.

## 0.135.1 — 2026-09-13

- The record's acts move to **Cmd/Ctrl+Shift+A** (archive or restore) and **Cmd/Ctrl+Shift+R**
  (rename), from Cmd/Ctrl+Alt: Alt is Option on a Mac and that chord is an awkward reach.
  Rename loses nothing — the browser owns Cmd/Ctrl+Shift+R for hard reload, but renaming needs the
  native door and is unavailable in a browser anyway. Archiving in a BROWSER tab may now lose its
  key to the browser's own tab search; the act stays one press away in the record's menu.

## 0.135.0 — 2026-09-13

- The desktop View menu has Larger Text (⌘+, also ⌘=), Smaller Text (⌘−), and Actual Size
  (⌘0). Page size follows the fixed 75%, 85%, 100%, 115%, 125%, 150%, 175%, 200% ladder and
  stops at either end. The device remembers it across launches and applies it to all windows;
  records, the shelf, sync, and the browser build carry none of this preference.

## 0.134.0 — 2026-09-13

- Renaming a record is in the record's own menu, beside Archive, instead of only in the menu bar.
  The sheet is still native and still confirms — a folder move is a native act — but the page may
  now ask for it: the command takes no arguments, cannot name the destination and cannot skip the
  confirmation. The tray item stays.
- Both acts carry keys: **Cmd/Ctrl+Alt+A** archives or restores the open record, **Cmd/Ctrl+Alt+R**
  renames its folder. The keys perform the acts rather than opening the menu, and each key is
  printed on the control that performs it — Cmd/Ctrl+Shift+R was not available, being the
  browser's own hard reload.
- In a browser, where no native door exists, Rename says so instead of failing quietly. It stays
  focusable so the explanation reaches a screen reader too.

## 0.133.1 — 2026-09-13

- Renaming a record works at all. The desktop door checked the record id against the wrong shape
  — 64 hexadecimal characters — and a record id is `sha256(founding bytes)` in base64url, which is
  43 characters over `[A-Za-z0-9_-]`. Every held record was refused with "Rename requires a signed
  record inside this app's held folder", which was true of none of them.

## 0.133.0 — 2026-09-13

- Archiving moved out of the record list and into the record's own menu — one `⋯` at the right of
  the top bar, which says what it can do only once asked. The word used to be revealed on every
  row on hover and cost the open record's title the width of it, truncating the title to make room
  for an act almost nobody performs.
- Restoring moved with it, so there is one answer rather than two: the Archived group at the foot
  of the sidebar is for finding what was put away, and the record's menu is for acting on it.
- The menu closes on Escape and returns the focus to the glyph that opened it. It consumes that
  key only while open, so one press still closes it or changes level, never both.

## 0.132.0 — 2026-09-13

- The desktop menu's “Rename Current Record…” moves a signed app-held record's folder after
  showing how many records link to it. Old links and addresses break; no aliases or prose edits
  are made. File-root and unsigned records explicitly refuse this door.
- Rename waits for saved edits and refuses unsent reply drafts, restarts the owned host so no
  live writer keeps the old directory, then opens the newly computed address. Reading positions
  and the last-record selection follow the name; path-specific seats expire as on any move.
  Existing sync bindings keep their record ID and follow the new directory.
- `GET /<record>/rename-preview` supplies the native sheet's identity and count through the
  existing backlink sweeper. It is read-only; no HTTP route or webview permission moves files.
## 0.131.0 — 2026-09-13

- `+ New record` becomes an inline directory-name field. Enter creates and opens that name,
  Escape cancels, and an empty Enter chooses the next free `untitled` name. Paths and names
  already on the shelf are refused beside the field.
- Held records are born with an empty headline and open with the caret in it. The open record's
  sidebar title follows its first H1 as it is typed, without renaming the directory.

## 0.130.2 — 2026-09-12

- A suggestion's preview sentence hangs in the margin beside the spine instead of opening over the
  paragraph it is about — you were being asked to decide about words it was covering. Where there
  is no margin to hang in (a narrow window) it drops below the block instead.
- It reads as marginalia rather than a dialog: in the margin it wears no card and no border, set
  small and muted. The card returns only in the below-the-block fallback, where it really is
  sitting over prose.
- The preview waits a moment before a hovering pointer opens it, and abandons the wait the moment
  the pointer leaves — a 2px target is easy to cross on the way somewhere else. Focus never waits.
- The sidebar's current record lays its outline out under the title again, not beside it. A flex
  row added for the archive act had been inherited by the outline.

## 0.130.1 — 2026-09-12

- Pressing a suggestion's mark opens its conversation. The sentence beside it is a preview shown
  on hover and focus, not a step: two presses to reach a decision read the board's "second level"
  as a gate. A block carrying several proposals still lists them, because one press cannot choose.
- A suggestion's spine stays in the gutter when the sidebar opens or closes. The reading measure is
  fixed and centred, so closing the pane moves the column without resizing it — and a mark that
  only watched for a resize kept its old position and was drawn through the prose.

## 0.130.0 — 2026-09-12

- **A record can be made from the reading page.** `+ New record` at the head of the sidebar's
  list, and `New record` as an action in ⌘P. One press: no dialog, because a record's title is not
  stored anywhere — `titleOf` reads the document's first heading, so the title arrives by being
  written, and a name box would only duplicate the first thing you were going to type. The record
  is born held through the lifecycle door the classic form and `zettel_create_record` already use,
  opened immediately, and writable the moment it opens.
- A new record is born `untitled`, `untitled-2`, … — a slug, chosen against what the shelf holds
  right now, filling a gap rather than counting upwards forever. The title replaces it in every
  list as soon as the record says what it is.

## 0.129.0 — 2026-09-12

- Make executable help the reference for the frozen, stable automation API, naming the
  binary's daemon, machine and retired human-terminal roles. Human-facing ergonomics belong
  to the app; npm remains for CI and headless use. No verb behaviour changes.
## 0.128.0 — 2026-09-12

- Pending suggestions leave prose editable and unchanged, with a full-height gutter spine per
  block or list item. Hover, focus or tap reveals who suggested it, when and what changed;
  opening that sentence leads to the conversation and its decision card.
- Accept refuses stale proposals when the current wording differs from the filed original.
  The decision card identifies stale wording; Reject remains available. Both decisions remove
  the spine from the reading page.
## 0.127.0 — 2026-09-12

- **Archiving, from the reading page.** `zettel archive` landed in 0.124.0 with nowhere to press
  it. Now a record's row in the sidebar offers `archive` under the pointer or the caret, an
  archived record leaves the list and joins a terminus at the end of the scroll — `Archived`, with
  a count, closed by default, opening in place — and an archived row offers `restore`, the same
  gesture in reverse. No confirm: archiving is reversible and this project has no delete.
- The finder keeps finding them. An archived record leaves ⌘P's default list and is still found by
  name, with `archived` in its line.
- `POST /.well-known`-style shelf door: `POST /.shelf/archive` takes `{record, archived, seat}`
  and runs the same function the verb runs, so the app and the CLI cannot disagree about what
  archiving is. The claim is signed by the seat that asked, not by the host's default.

## 0.125.0 — 2026-09-12

- **`zettel serve held-root <dir>` — a chosen folder for new records, that survives a restart.**
  Until now the only override for where records are born was an in-process `serve` option, so a
  person could choose a records folder and have every new record land in
  `$XDG_DATA_HOME/zettel/held` regardless. The setting now lives in `serve.json` beside the port,
  which is where a chosen port already lives for the same reason. Without it, births are exactly
  where they were. Existing records are not moved; `roots add` is still how a folder's existing
  records join the library.

## 0.124.1 — 2026-09-12

- Use the selected Pine & mint colours for Colophon’s desktop app icon.

## 0.124.0 — 2026-09-12

- **Archive and restore a record's attention.** `zettel archive <record>` and
  `zettel unarchive <record>` append dated claims to the root's `shelf.zettel`, creating
  that shelf record when needed. Repeating the current state writes nothing; unknown
  or ambiguous names refuse. Records remain findable, readable and writable.
- **The arrangement publishes archive history.** `GET /.shelf/arrangement` gains
  `archives` when claims exist: root-relative record paths, current shelf names, current
  archive state and claimed time, and attributed history in document order. Existing
  heading/link groups are unchanged. No shell UI changes are included.

## 0.123.0 — 2026-09-12

- **⌘P reaches Staff by name.** The finder could find every passage of the record you were reading
  and not the page listing the people who write in them. Staff is a row of its own kind — a place,
  not a thing inside a record — with `page` in the finder's kind lane. It is found by name and
  never offered unasked: with nothing typed the finder is still the record list.

## 0.122.0 — 2026-09-12

- Staff opens inside the reading page at `#staff` or `#staff/<encoded seat>`, keeping the top bar,
  sidebar and ⌘P available. Its breadcrumb starts at Staff; the former Library segment is retired.
  The standalone staff page remains available to the classic shell and desktop tray.

## 0.121.3 — 2026-09-12

- Correct the desktop app icon’s outer padding so Colophon no longer appears oversized in the Dock.

## 0.121.2 — 2026-09-12

- The staff page makes room for the app's own window controls. Colophon draws them over the page,
  and this page predates that, so in the app the first breadcrumb segment sat underneath the red,
  yellow and green buttons.
- A staff's machine line reads "declares no internet" rather than "no internet". `machine.egress`
  confines nothing — the enforcement boundary is the command line in the runner entry — so the old
  wording promised a guarantee this host does not make.

## 0.121.1 — 2026-09-12

- Replace Colophon’s circled C with the selected hand-drawn mark and detached baseline, in black
  on white, reversing the browser icon in dark mode. Regenerate browser, installable-app,
  desktop, and monochrome menu-bar icons.

## 0.121.0 — 2026-09-12

- **A staff's notebook — memory as a record (task-board row 113).** Since 0.117.0 the supervisor's
  briefing has told every summoned staff "Before exiting, write a notebook handoff for the next
  session", and nothing called a notebook existed anywhere: an instruction naming a mechanism that
  was not there. Now it is there. The first time a seat is summoned, this host mints
  `<seat>'s notebook` — a held record, **signed and readable**, **founded by this host's own
  seat**, and granted to that one staff. The briefing names it: read it before you start, append
  what the next session needs to know before you exit. **A host with no seat of its own gets no
  notebook and no sentence promising one** — founding it under the staff's own name would make the
  staff the authority on what it has been told to do. Every refusal is logged and costs the
  summons nothing: memory that cannot be arranged never stops an answer.
- Session resume (`resumeWithinMs`, 30 minutes) is unchanged and is the other half of this: it is
  the warm cache, the notebook is the cold layer.

## 0.120.0 — 2026-09-12

- Staff now has a list and a directly addressable page for each runner seat, with display names,
  recent activity, signed-document grant controls, and machine facts inside Details. Removes
  Summon and the repeated unsigned-document rows. Both pages use the reading shell's tokens;
  the staff module is now bundled TypeScript with separately tested snapshot derivations.

## 0.119.0 — 2026-09-12

- **⌘P on the reading page — one ranked list, four kinds, no tabs.** The reading page had no
  finder at all; the classic shell's ⌘P opens its documents pane, and the zoom shell mounted none
  of it. Now ⌘P opens a sheet over the page: with nothing typed it is the record list the sidebar
  already shows, and typing reaches the passages, the conversations and the staff of the record
  being read as well. A row says what it is in its own words, with the matched letters marked;
  what kind it is sits in one lane on the right, and a conversation waiting on you carries the
  same obligation dot the top bar wears. ↑↓ moves, Enter goes there — a passage brings the
  paragraph back to the middle of the reading rather than opening an empty chooser — and Escape
  returns the caret to the words it left. It reaches every record on the host, and the passages of
  one; cross-record passage search needs a server door and does not exist yet, which is what the
  field's "N in M records" line makes legible.

## 0.118.0 — 2026-09-11

- Rewrites through `zettel_suggest` now require `thread` and either `attach` to the author's
  existing live answer or a non-empty `note` that becomes that answer. Word-level fixes may
  still omit the conversation; the door and reading surface share one rewrite predicate.
- Supplying `thread` without `attach` requires a non-empty note for every suggestion;
  the invented "Suggested edit." reply is removed.
- Show the attached answer beside the attribution on pending suggestion cards.

## 0.117.0 — 2026-09-11

- Keep each zoom route's scroll offset under manual history restoration, and dismiss the
  passage door when the route changes.
- Use clock times beside turn names, relative times in titles, and identity mention chips
  showing the first seat segment in turns, drafts and the mention menu.
- Offer Resolve only to the conversation opener and seats named by its last turn. Accepting
  or rejecting an attached suggestion answers that ask for the deciding seat; later asks
  are owed again, through marginalia's shared `unansweredFor` derivation.
- Show one reply door per turn and keep the Escape control inside the reading column.
- Brief staff to answer concisely and suggest the smallest change, one suggestion per problem.

## 0.116.0

- Reading suggestions switch to Before/After above one third of combined word occurrences changed,
  and name the proposing seat in both comparison shapes and after a decision.
- Suggestion margin controls appear only at the document level, never in a conversation aperture.
- Bind advertised selection shortcuts to the document and reply toolbars, including the link editor;
  restore reply heading/code chords and focus selection tools with Alt+F10.
- Resolving a conversation returns to the record and restores its reading position.
- A short block keeps its inline word diff however much of it changed: Before/After exists for a
  rewritten paragraph, and a block under twelve words cannot be that wall.

## 0.115.0

- The reading-page document selection uses the shared formatting toolbar with every document
  mark and block control, alongside Ask and Suggest in the same float.
- Document Markdown shortcuts now transform lists, tasks, quotes, headings and code blocks
  through the shared input rules. The reply composer and classic page retain their existing tools.
- Typing a task item (`[ ] `) in a document no longer throws on every keystroke: the caret
  normalisation for a task checkbox now skips a list item the render has not mapped yet.
- Escape dismisses the document's selection tools and they stay dismissed until the selection
  changes.

## 0.114.2

- In the desktop app, the reading page reserves its top band for native traffic lights and
  window dragging. Browser layout is unchanged; the app supplies the desktop mark.

## 0.114.1

- Typing in a record with many conversations is quick again. A document's conversations are now
  read once per version instead of once per asking module: on `docs/margin.zettel` (464
  transactions, 31 conversations) each read costs 56ms, and 0.113.0 had added two more per
  keystroke.

## 0.114.0

- The reading library orders records by observed activity, clips titles with full tooltips,
  disambiguates shared titles by record name, and omits the title's repeated H1 outline row.
- Reading-page document type follows the board's book scale and spacing. Pending suggestions
  reduce conversation washes in their blocks to dotted underlines; the conversation doors stay.
- Document list markers use ink; the attention dot names its destination and lights on hover.
  Staff opens at the host-wide `/.staff/staff.html` and carries the originating reading page back.
  The theme control retains its current-mode and next-action accessible name and tooltip.

## 0.113.0

- Pending suggestions keep the current wording readable on the reading page and in pinned
  passages. A quiet margin tick opens the decision; several suggestions share a count picker
  listing each author's proposed wording. Only proposal-owned inserted atoms are hidden, so
  later human text remains visible.
- Suggestion cards compare clean wordings at word boundaries, including older character-based
  proposals. When more than half the combined word occurrences change, labelled Before/After
  paragraphs replace the inline diff. Accept/Reject and decided summaries retain their behavior.
- The page no longer slides in on load: the sidebar's motion now waits for the page's stylesheet
  and its first styled state, and the pinned passage follows only real sidebar movement.

## 0.112.0 — 2026-09-11

- `zettel_reply` accepts `replyTo` for branch placement and returns the new `reply` handle.
- Suggestions can attach to their author's existing live reply with `thread` + `attach`; `note` and `replyTo` are refused with `attach`.
- Summoned staff answer once where asked, then attach their edits to that answer. The reading page groups those edits with Accept/Reject and shows working seats where their replies will land.

## 0.111.0

- **Reading navigation stays together.** The sidebar slides open and closed with the reading
  frame on the page's travel motion (instant with reduced motion), retaining the saved collapse
  choice and hiding closed controls from keyboard and assistive technology. The current record's
  live H1–H3 outline is nested beneath it in Documents; separate tabs and their stored preference
  are retired. The breadcrumb starts at the record name, preserving deeper segments' motion.
- The pinned passage in a conversation now follows the page when the sidebar opens or closes.
  Before, it stayed where it was and ended up 130px away from its conversation.
- The sidebar slides only when you open or close it, never on page load.

## 0.110.0

- Suggestions now mark whole words, leaving unchanged words unmarked, in MCP and the browser.
- Suggestions refuse pasted list, ordered-list, task, heading, and quote markers before writing;
  pass the block's text only, without the Markdown marker shown by `read`. The raw-text
  `revise --new` and `revise --batch` doors enforce the same refusal.

## 0.109.1

- Reading-page conversations now update turns in place when replies arrive, preserving existing
  text nodes, selections and focused controls, including open and closed branches.
- The reading-page reply placeholder now appears only for a single empty paragraph, so it no
  longer overlays empty list items or other structured drafts.
- A new message's arrival animation now runs to its end; a refresh right after a reply lands
  used to cut it short, so the message popped in.
- After visiting a reply branch, the conversation's turns scroll under the pinned passage again.
  Since 0.104.0 the turn that travelled back from a branch stayed lifted above the passage, so
  scrolling put its text on top of the passage's.

## 0.109.0

- **Every way into a record now opens the reading page.** The front door's record list, its jump
  to the last record read, the landing after creating a record there, and `zettel edit` all open
  `/<record>/zoom/` — the quiet shell. The margin shell still answers at `/<record>/`.
- A new record's key notice now shows on the reading page, under the top bar, until dismissed.
  Before, that page kept the notice in a hidden element, so a birth landing there showed nothing.

## 0.108.0

- Replies now hold H1–H3 headings and asset-backed figure images through Markdown, the composer,
  and saved-turn editing. Zoom and the classic margin render both; missing images say so.
  Collapsibles, comment anchors inside replies, and nested lists remain out.
- `read --comments --json` emits one structured thread per line, including reply block kinds,
  image asset references, and captions. CLI/MCP replies refuse missing local image assets.
- Editing a reply retires its old inline formatting before replacing it. Image URLs now retain
  the record's route rather than asking the server root for another record's bytes.

## 0.107.0

- **Reply formatting follows the selection.** The reading page's reply composer uses the shared
  floating toolbar with all six reply marks and five block kinds, including numbered lists.
  Its Markdown block triggers now work too; the static formatting bar is gone.
- **Cmd/Ctrl+Enter sends replies in both composers.** Plain Enter in the reading page's reply
  composer now continues the draft, matching the classic composer. Enter still picks an open mention.

## 0.106.5

- **Fixed: Staff did not work from the reading page.** Its link dropped your seat, and the staff page
  reads the staff as a seat, so every click landed on "Staff unavailable". It now carries your seat,
  and its way back returns you to the reading page instead of the classic one.
- **Fixed: a conversation with nothing in it showed two rules** between the passage and the composer.
  It shows one.

## 0.106.4

- **Fixed: `zettel serve install` could take the host down when re-run.** It booted the running job
  out and bootstrapped the new one immediately, but `launchctl bootout` returns before the job has
  actually gone, so the bootstrap collided with it and failed with `Bootstrap failed: 5: Input/output
  error` — leaving nothing loaded and nothing serving. First installs were unaffected, since there is
  nothing to boot out; only re-running it was, which is how the command itself says to restart onto
  a new build. It now waits for the old job to be gone before bootstrapping the new one.

## 0.106.3

- A breadcrumb segment stops being marked as entering once it has arrived, including after a later
  climb turns it into a departing remnant.

## 0.106.2

- **Fixed: "N waiting on you" opened the shelf and then collapsed its waiting group again.** The
  shelf rebuilds that group every time it redraws, and the expansion was stored on the group itself,
  so the next redraw threw it away. The shelf now remembers it, and forgets it when you close the
  shelf, so an ordinary open still shows the group collapsed.

## 0.106.1

- **Fixed: record links could not be followed on the reading page.** Every `[[record]]` on the zoom
  page rendered as unresolved, on every version of it, so a link to a record that plainly existed
  said it did not and went nowhere. The page resolves links against the list of records, and it had
  never been given that list — it declined the old shelf's interface and, with it, the index the
  shelf carries. It now carries the index alone. The same link was always a working link on the
  classic page.
- A failed read of the record list keeps the last good one, so a network blip no longer turns
  resolved links back into unresolved ones.
- Inline record links now take the same forward swap between records as the sidebar.

## 0.106.0

- **Records leave and arrive in the direction you travel.** The zoom sidebar now swaps records
  in-page instead of reloading: new visits and browser Forward drift left out and right in; Back
  reverses it.
  The real mounted page departs while the next record loads, with an explicit opening state
  across a slow fetch and a recoverable error if it fails. Reduced motion reaches the same states.
- Inline `[[record]]` links do not take this swap yet, because on the zoom page they do not resolve
  at all — they render as unresolved, on this version and the ones before it. The swap needs no
  further work to serve them once they do.

## 0.105.0

- **Live turns leave before their space closes.** Retractions and branch membership changes keep
  the original turn visible for its departure, then close its space and paint the latest reading.
  An open branch or conversation becoming gone uses the same departure. Navigation cancels queued
  work, and reduced motion reaches the same final reading immediately.

## 0.104.0

- **Each breadcrumb segment enters or leaves on its own.** Zooming in adds one segment to the end of
  the crumb, which comes in from the right after the level beneath it has arrived; climbing out
  sends the last segment back out to the right before the page moves. Segments that did not change
  stay exactly where they are. The crumb used to fade in as a whole block, re-announcing places the
  reader had already been.
- A segment on its way out no longer nudges the top bar. It is taken out of the row while it
  leaves, so nothing that is staying moves.

## 0.103.0

- **The passage's context is whole lines of its own paragraph.** The window used to be the passage's
  width plus 32px, so a short phrase got a column about 225px wide and every line of context was
  sliced mid-word at both edges; and "one line above" reached across the paragraph's edge into the
  heading, leaving half a word of it in the frame. The window now spans the paragraph's full column
  and stops at the paragraph's own top and bottom.
- **The text in the window no longer moves sideways**, and the way back sits clear of it. The
  passage stays in the document's own column and only rises into place.
- **The landed passage is no longer magnified.** Full-width context is wider than the conversation's
  column, so enlarging it would push it into the way back, and fitting it to the column would shrink
  the text as you zoom in. It now lands at exactly the size it has in the document.

## 0.102.0


- Browser tabs can share a human seat by requesting `shared=1`; agent and CLI claims remain exclusive.
- A stale write is refused with HTTP 412 and named: the tab freezes writing, keeps reading, and asks for a reload. Reconnects and visible tabs hold edits until catch-up finishes.
## 0.101.0

- Zoom passage apertures retain a bounded context band. Context dims to 38% ink while the
  highlight fades to transparent over the closing travel; reduced motion has the same end state.
- The gutter's back control shows `← esc`, with its crumb-derived parent in a hover/focus tooltip
  and accessible name. This reverses the earlier always-printed destination ruling.
- Reply branches carry the original opened turn into their head and back, preserving its unchanged
  body/text nodes. Descent takes 240ms and the climb 200ms; fresh links do not invent a flight.

## 0.100.0

- Zoom Levels 1 and 2 now show the real document through a pinned passage aperture, closing,
  translating and scaling together at full ink. The climb reverses in 200ms; reduced motion
  reaches the same clip and transform immediately. Retires the copied header and document fade.

## 0.99.0

- **Suggest from the float.** Select a passage and choose the fifth item, Suggest, to edit its
  replacement wording in the float. Enter proposes; Escape returns to the selection tools.
  Unchanged wording refuses without writing. This closes Z1's omission: the fifth item arrives
  with `cc/zoom-suggest`.
- **Decide on the conversation page.** Pending wording shows a quoted struck-old/underlined-new
  diff with Accept and Reject. Decisions collapse to a faint receipt naming the seat; a losing
  liveness bid refuses the whole write. Pending wording also reads as an inline diff at Level 0.

## 0.98.0

- Protocol 6: host document responses and shelf metadata identify sealed records. All three
  Newsprint surfaces read and edit host-unsealed views without holding keys; unreadable files
  show “sealed to others” and become readable after a later wrap arrives.
- `zettel_read` reports the regime, epoch tips, and whether a heal is owed. CLI reading uses
  this machine's keystore and refuses sealed records without a member key.
- Join proofs bind both signing and box keys, preventing a relay from substituting a reading
  key. Existing clear join claims without a box remain supported.
- Records born at the host are **sealed**: their transactions and their `base.json` are
  end-to-end encrypted, readable only by the seats holding a wrap for the epoch. The regime is a
  birth property and can never be changed afterwards -- sealing an existing record means export
  and re-create, the same law as signing.
- `zettel_create_record` gains `clear: true`, the opt-out into a signed-but-readable record, and
  its receipt now names the regime it produced (`sealed`, `clear` or `unsigned`).
- `zettel_export_record` gains `clear: true`, which writes an UNSEALED copy: the base as
  plaintext and each transaction as its readable shape with no signature. Its receipt says what
  that artifact is -- "this export is plaintext: a reading, not a record; its signatures do not
  verify and it cannot be re-shared or re-imported." A default export still carries the record's
  own bytes, sealed ones included.
- `zettel_share` takes no regime flag: it shares whatever the record was born under, and its
  receipt now names that regime.
- **Every write door seals.** A write, a grant, and a revoke into a sealed record now produce
  `tv:2` transactions: the operations and the claimed metadata are one ciphertext, and the
  signature covers it, so a relay that holds no key still catches tampering. Nothing about how a
  write is asked for changed -- the same tools, the same arguments, the same receipts.
- **A grant into a sealed record hands over keys.** It publishes the grantee's box key in the
  clear and carries one wrapped epoch key per epoch the granter can open, so a new member reads
  the whole history immediately. A granter that can open no epoch refuses by name rather than
  admitting a member who could never read a word.
- **A revoke into a sealed record closes the future.** It mints a new epoch, wrapped to every
  member except the revoked seat, and its receipt names the epoch, how many members were wrapped,
  whether a heal was folded in, and what eviction actually means: "revocation keeps history
  readable to <seat> up to epoch(s) <tips> and closes the future: nothing sealed after epoch
  <name> is readable by that seat." That replaces the clear record's "revocation does not revoke
  reading", which is still printed -- and still true -- for clear records. The revoke door also
  rings the doorbell now, so other replicas learn the epoch they will need.
- **The next write heals.** When a record's epochs fork, the next write by a member who can heal
  mints the heal first and seals under it -- two files, no verb to remember. A writer who cannot
  heal and holds no safe epoch is refused before anything is written, with a sentence naming who
  can. A writer who holds a safe epoch writes normally and its receipt carries the standing debt.
- **One record, one regime, refused at both doors.** A clear transaction posted into a sealed
  record -- or a sealed one into a clear record -- is now refused at the host's `POST /txn` door
  AND at the relay's gate with the identical sentence, before anything is written, instead of
  landing and quarantining on the next read.
- `zettel read` (in all its forms) and `zettel find` read sealed records, unsealing through this
  machine's keystore. A terminal holding no key for any of the record's seats refuses by name and
  says which door does work.
- Exporting a sealed record no longer needs a key, **or a live chain**. The copy is proved by byte
  equality of every file plus transaction count, so a host can export a record it holds but cannot
  read — and a record whose founding transaction is tampered or missing exports under that same
  proof rather than failing on a base it cannot open. A clear or unsigned record is still proved by
  replaying both sides and comparing document digests. A plaintext export of such a damaged record
  refuses instead: there is no salt left to unseal anything with.

## 0.97.0

- **Fixed: the passage's travel was over before you could see it.** It was animating correctly the
  whole time — it just used the same easing as the fades, which spends 77% of its distance in the
  first quarter of its duration. On a real record the passage was 95% arrived by the halfway point,
  so the movement lasted about 40ms while the document faded for 240. Movements now take their own
  curve; fades keep the old one. Reported three times, and every gate passed throughout, because
  they all measured where the flight went and none measured whether you could see it go.
- **The breadcrumb settles last**, half a beat after the level it describes — the passage travels,
  the level arrives behind it, and the crumb closes the move rather than announcing it early.

## 0.96.0

- **Fixed: the arriving level painted over the record it was replacing.** Only the turns and the
  rule waited for the document to fade; the composer, the foot band, the way back — and at Level 1
  the whole conversation list — arrived at full ink at once, so the two levels crossfaded against
  each other for 240ms and the transition read as mud. Everything except the passage now waits, and
  the rule says so by shape (`> :not(#zoom-passage)`) rather than by listing parts somebody has to
  remember to extend.
- **A level change now has a direction.** The document leaving drifts 24px left as it fades and the
  level arriving comes in 24px from the right, so a descent no longer looks identical to a climb.
  The passage itself drifts neither way — it is the constant, and it keeps its own flight — and the
  foot does not move either, because it is pinned to the window and a transform would displace it
  from where `position: sticky` put it.

## 0.95.0

- **Zoom descent now reads at any distance.** The outgoing document dims in place over the
  passage's flight into Level 1 or Level 2. Conversation turns rise together 60ms after the
  passage lands, with the header rule drawing alongside them. Fresh conversation links keep
  their still first paint; live-reply arrival keeps its existing exclusions. Reduced motion
  reaches the same destination immediately.

## 0.94.1

- **Fixed: the passage only travelled for some marks.** A passage carrying more than one
  conversation opens Level 1 rather than Level 2, and the travel did not cover that edge — so a
  paragraph-level mark cut straight to the page while a phrase-level mark flew, the same gesture
  behaving two ways on a count nothing on screen shows the reader. Both edges travel now. The
  reason the gap existed was a false claim in the code's own comment, that Level 1 "is a list of
  conversations … there is no shared element to carry across"; `mountPassageHeader` builds one
  `.zoom-convo-passage` and `main.ts` hands that same instance to both pages, so the passage is
  pinned at Level 1 exactly as it is at Level 2. A passing test had locked the wrong belief in.

## 0.94.0

- **The reading page's levels have their own furniture.** Four things arrive together on a
  conversation, all of them on Paper board `2B8-0`:
  - **A way back, in the gutter.** The empty space left of the reading column — where the margin
    used to be — now carries a control that *names where it goes*: `← Insulin` at a conversation,
    `← peptide hormone` from a branch, with `esc` printed beside it. Escape has climbed a level
    since the reading page shipped and nothing said so; an invisible route asks every reader to
    guess. It is the same act as Escape, and it is absent at the document, where Escape does
    nothing.
  - **`Reply` on a turn.** The record has held branch replies since 0.93.0 and the page could
    already walk *down* into one through `N replies ›` — the gesture that MAKES one was missing.
    Every turn now carries `Reply` beside that door; activating it points the composer at that
    turn and gives it the caret, so the next thing sent is a member of its branch. Sending
    finishes the act: the composer goes back to answering the conversation, rather than quietly
    filing every later message into a branch you chose once.
  - **Resolve is back, in the foot.** The zoom design retired Resolve along with the thread header
    row that carried it; the row stays retired and the act returns, on the row that states what is
    owed — the act beside its reason. Not in the composer: resolving is not a way of writing. The
    spec's §5 and §9 are amended by name rather than quietly contradicted.
  - **The foot pins.** The composer and the owed/Resolve row hold the bottom of the level while
    turns scroll between them and the pinned passage above. Same argument as the header: on a long
    thread, what is being discussed and the way to answer it are the two things that must never
    leave.
- **Fixed: the reading page restored the wrong scroll position, and lost it entirely between
  records.** Offsets were remembered per *depth*, so every conversation shared one slot and every
  branch shared another — read one conversation a long way down, come back to a different one, and
  it opened where the first was left. They are keyed by the level's own identity now, and by the
  record it belongs to, so returning to a record you were reading returns you to where you were
  reading it.
- **Fixed: every Escape on the reading page re-opened the record under the wrong name.** The page
  is served from `/<record>/zoom/`, and the record navigator read that path as a record called
  `<record>/zoom` — so every climb looked like a swap to a record nothing holds, and the editor was
  torn down and re-mounted. Found by the new way-back control, which is the first thing on that
  page ever to print the record's name after a history move.
- **The composer answers in rich text, and can name people.** A reply is written with bold, italic
  and links rather than as flat text, and typing `@` opens a menu of the seats on the record —
  connected ones first, and said so rather than left for you to infer. Enter picks from an open
  menu instead of sending, which is the one place on the page Enter means something else. The
  mention is completed as text and minted as an object at send time, so there is exactly one
  minting mechanism, not a second one beside the classic surface.
- **Fixed: an empty composer stood two lines tall.** The resting "Reply…" is a `::before`, and the
  draft's content is a `<p>` — a block — so a statically-positioned pseudo-element could not share
  a line with it: it generated an anonymous block above, stranding the placeholder over a caret on
  the second line and making an empty field read as though it already held something. It is out of
  flow now.
- **Fixed: the composer silently ate every space you typed.** Its field is a `contenteditable` that
  carried no `white-space` rule, so the browser collapsed whitespace as it was entered — typing
  "A reply from inside the branch." wrote `Areplyfrominsidethebranch.` to the record, under a clean
  receipt and with nothing to notice until you read it back. `jsdom` implements no whitespace
  collapsing, so 258 passing unit tests could not see it; three end-to-end scenes against a real
  browser caught it on the first run.
- **The reading page moves now, and a turn arriving is the reason.** A reply that lands while you
  are reading a conversation no longer appears whole between two frames: it takes its space at the
  foot by growing into it, then rises the last 6px and inks in, over 160ms. Nothing already on
  screen shifts. Two turns do not animate, deliberately — one you posted yourself (it was on screen
  as your draft already, and animating it would read as a second event) and every turn on a page
  you have just opened (opening a conversation must not cascade its whole history at you).
- **The passage door fades rather than appearing, and the ground under a discussed passage lights
  rather than snapping** — both over 90ms, opacity and colour only. The door never slides: a door
  travelling toward the passage competes with the passage for attention.
- **Motion is now a vocabulary of three durations and one easing** (`--travel` 240ms, `--settle`
  160ms, `--tint` 90ms), minted once in `tokens.css`. Under `prefers-reduced-motion: reduce` all
  three collapse to 0ms and every end state is exactly what it was — asserted by measuring both
  preferences in a browser and comparing, not by reading the variable back.
- **The passage travels between levels now, and `--travel` is spent.** Opening a conversation no
  longer cuts from the document to the conversation: the passage lifts out of the paragraph and
  flies to the header slot over 240ms, growing into it, and the turns arrive after it lands. It is
  the destination header that moves, under a transform with no fill mode, so nothing is left
  standing behind the flight. A passage anchored to a whole block travels in position only, since
  its mark is already exactly as wide as the header it becomes.
- The climb back out is still a cut: reversing the run needs the paint deferred until the header
  has travelled back down, which collides with the router restoring scroll immediately after a
  `popstate` render. Named in `travel.ts` as the next step rather than left to be rediscovered.
- **The composer answers in rich text, and can name people.** A reply is written with bold, italic
  and links rather than as flat text, and typing `@` opens a menu of the seats on the record —
  connected ones first, and said so rather than left for you to infer. Enter picks from an open
  menu instead of sending, which is the one place on the page Enter means something else. The
  mention is completed as text and minted as an object at send time, so there is exactly one
  minting mechanism, not a second one beside the classic surface.
- **Fixed: the composer silently ate every space you typed.** Its field is a `contenteditable` that
  carried no `white-space` rule, so the browser collapsed whitespace as it was entered — typing
  "A reply from inside the branch." wrote `Areplyfrominsidethebranch.` to the record, under a clean
  receipt and with nothing to notice until you read it back. `jsdom` implements no whitespace
  collapsing, so 258 passing unit tests could not see it; three end-to-end scenes against a real
  browser caught it on the first run.

## 0.93.0

- **A branch is a level of the reading page.** Zoom into a turn's "3 replies ›" and that turn
  becomes the head of the page, with the turns answering it beneath — same discs, same names, same
  spacing, one level down. Escape climbs back to the conversation, and the crumb grows by one
  segment per level (`Library › Insulin › Regulation › archivist, 3h ago`), its parent segments
  doors and the last one not. There is no branch component: it is the conversation page rendered at
  a turn.
- **The conversation level shows one turn per branch, not every reply flat.** A reply that answers
  a named turn — which is what `AGENTS.md` rule 9 instructs every agent in this repository to
  write, so the ordinary shape of an agent conversation here — now sits under that turn instead of
  beside it, behind a row saying how many. The count is the turns the door actually opens onto, so
  "3 replies" always shows three.
- **The composer names who you are answering.** At a branch it reads "Reply to archivist…" and the
  reply it sends answers that turn in the record. At a conversation it reads "Reply…" and answers
  the thread, exactly as before. A draft belongs to what it answers: one written in a branch does
  not follow you back up a level.
- **The passage door leaves the text, and the mark becomes a ground.** On the reading page a
  discussed passage no longer carries a dotted underline and a 7px dot at its end. It carries a
  wash of `--highlight`, and putting a caret in it — or hovering it — raises a small floating sheet
  just above where the passage begins, saying who is behind it: `archivist · 3 replies ›` for one
  conversation, `2 conversations ›` for several, with an obligation dot when one of them is waiting
  on you. Clicking the sheet goes where the dot went: one conversation opens directly, two or more
  open the passage. **`Cmd/Ctrl+Enter` is retired** — it existed only because a pseudo-element
  cannot hold focus, and the door is a real button now, reachable by Tab. A bare Enter in marked
  text still splits the paragraph, exactly as it does anywhere else.
- **Why all three at once.** Three defects had one cause. The dot could not be found at 1× against
  an underline running eight lines; it wrapped onto its own line whenever a mark ended flush
  against the measure, and no CSS rule fixes that (three were measured); and it needed a modifier
  key. Every one of those is a consequence of putting a control inside prose. The underline went
  with it because the line vocabulary was already spent: a conversation mark and a dangling record
  link were the *same* dotted 1px rule, and a ground is a different kind of mark that no link
  palette can collide with. It also scales — a whole-block conversation tints a paragraph, where a
  rule under eight lines reads as damage.
- **The classic page is untouched.** The dotted anchor, the margin and its cards keep the
  vocabulary they were designed with; the ground is scoped to the reading page's own stylesheet.

## 0.92.0

- **A turn's text is 14px on a 22px line, up from 13/19.5.** The reading page's conversation level
  was designed around one- and two-sentence turns, and is used for four-paragraph answers with
  bulleted lists — `AGENTS.md` asks agents for depth, and this is where that depth lands. Measured
  on a real record, the old dress was small *and* wide at once: 73 characters a line, where
  comfortable is 45–75. It is now 68, at a leading long prose can carry.

## 0.91.7

- **No day rule above the first turn.** Spec §5 puts day rules *between* days, and a rule before
  the first turn is not between anything — it drew a second hairline three pixels under the passage
  header's own. Days still separate wherever a conversation actually crosses one, and the first
  turn's own time still says when it happened.

## 0.91.6

- **Only a conversation is underlined on the reading page.** An accepted `zettel suggest` proposal
  keeps its mark on the text forever, and the dotted underline fires on any thread mark — so a
  paragraph carrying two accepted suggestions read as one conversation eight lines long, when the
  only conversation on it was three words. The classic editor is unchanged: there the mark is how
  you find a suggestion again in the margin.

## 0.91.5

- **A suggested edit no longer routes the door either.** 0.91.4 taught the passage level that a
  proposal is not a conversation, but left the door counting them — so a paragraph with two
  accepted suggestions and one real thread sent you to a passage level listing exactly one row,
  addressed by a proposal's handle. The door, the level decision and the list now read one set.

## 0.91.4

- **A suggested edit is no longer listed as a conversation.** `zettel suggest` mints a thread, and
  an accepted one stays on the record — so a passage carrying two accepted suggestions showed three
  rows on the passage level, two of them a bare disc with no name, no line and no reply count. A
  proposal has no opening turn to read. It is filtered on provenance, not on silence: a
  conversation somebody opened but has not yet spoken in is still a conversation.
- **The sentence around a passage stops at its own block.** `materialize` renders a block break as
  a plain space, indistinguishable from the space between two words, so the context walked out of
  the paragraph and dragged in whatever came before and after — the reading page showed "Insulin
  Overview" as the lead-in to the Overview paragraph and the whole next section as its tail.

## 0.91.3

- **The passage door is a filled 7px dot, not a 6px outline.** On a real page it was the faintest
  thing on screen — a hairline ring competing with a dotted underline running eight lines — and
  since clicking a mark's text no longer opens its conversation, that dot is the only thing a
  pointer can aim at. It has to be findable. Filled is what board 1GZ-0 drew in the first place;
  the outline came from reading PK-0's "no colour fills at rest" as covering the door, and PK-0
  governs the anchor, not the door beside it.

## 0.91.2

- **A mark you click on the reading page no longer turns amber.** That wash means "this thread's
  card is open in the margin", and the reading page has no margin and no cards — it says nothing
  true there. It had been unreachable until marks became editable, because a click on marked text
  used to navigate away before the colour could be seen. The classic editor is unchanged: its
  anchors still light when their card opens.

## 0.91.1

- **One door per passage on the reading page, instead of one per fragment.** A paragraph carrying
  a whole-block conversation *and* a narrower one inside it is drawn as several mark wrappers, and
  the ring was painted on every one of them — so rings appeared mid-sentence, where nothing ends.
  The ring now sits at the end of each discussed passage, and only there; the ten pixels that
  navigate moved with it, so a fragment showing no ring no longer zooms when its right edge is
  clicked. A passage's conversations are all still reachable: the surviving door opens the passage,
  which lists them.

## 0.91.0

- **Text that somebody has discussed can be edited again.** Clicking a marked passage on the
  reading page places a caret and typing lands, exactly as it does in unmarked prose. It used to
  open the conversation out from under you, which made marked text the one place in a genuinely
  editable column where a caret could not be seen.
- **A conversation is opened by its own door instead:** a small ring in the identity hue, just
  after the marked passage. It looks the same whether or not the thread is waiting on you — that
  is said by the underline, and by nothing else. One conversation on a passage opens the
  conversation; two or more open the passage.
- **The keyboard route moved rather than disappearing.** A bare Enter with the caret in marked
  text now splits the paragraph, because a mark's text is text first. Cmd/Ctrl+Enter opens the
  conversation from wherever the caret already is — which is the door's keyboard form, since a
  ring drawn as a pseudo-element can never be focused, tabbed to, or pressed.
- **A passage carrying two or more conversations has a page of its own**, listing each one: who
  opened it, its first line, how many replies followed, and whether it is waiting on you. Each row
  is a button, so it is reachable without a pointer. That level used to say "Arrives in Z2."
- **The passage stays pinned** below the top bar while the conversation scrolls beneath it, at
  both the passage level and the conversation level. On any thread longer than a few replies the
  thing being discussed used to leave the screen, and the discussion was then about nothing
  visible.

## 0.90.1

- **The reading page says why it cannot open a record, instead of rendering blank.** Opening
  `?view=zoom` without `?as=<seat>` showed an empty reading column and nothing else. The
  explanation existed the whole time — `bootShell` writes "Reading as a seat is how Colophon
  works. Add ?as=<seat> to this URL." — but it writes it into `#boot-status`, which this page
  keeps inside a `display: none` block along with the other inert boot stubs it only carries
  because `bootShell` dereferences them. The classic shell prints the same sentence in its own
  layout and was never affected. The page now reads that sentence back out and shows it, rather
  than restating it, so there is still exactly one copy of the wording.

## 0.90.0

- **A conversation can be answered.** A field at the bottom of the reading page's `#c/<thread>`
  level sends a reply: Enter sends, and a typed `@name` mints a real mention exactly the way the
  rest of the record already does — there is just no dropdown while you type it. The field is one
  row; Shift+Enter starts a new line inside it, which scrolls rather than growing the field.
  There is no Send button and no Resolve.
- **"● waiting on you", beside the field, only when the thread's last turn names you** — the
  record's own fact, never a note about your draft — with the reason ("nik named you 2m ago") as
  its tooltip.
- **An unsent draft survives leaving and coming back** to the same conversation, in this device's
  own memory and never in the record. Escape lets go of the field without discarding what is in
  it; a second Escape climbs a level, as everywhere else on the page.
- **Fixed: opening a conversation had been overflowing the stack since 0.89.0.** It was invisible
  — the page painted correctly and the error escaped a click handler where nothing was looking —
  until the composer's send caught it and reported "Could not complete that action" instead of
  sending. The page's chrome no longer announces itself as a commit, so the cycle that caused it
  cannot re-form.
- **Fixed: a reply you sent did not appear** in the conversation you sent it from, though it did
  reach the record. The page's two sources — the document and its transaction files — were read
  one step before the reply was folded into them.
- Still to come in this surface: rich content in a turn's body, live `@`-autocomplete while
  typing, a field that grows with a long reply, and accepting a suggestion.

## 0.89.2

Six more fixes to the reading page's conversation level (`?view=zoom`), closing the known-gap
list the 0.89.1 slice shipped deliberately with. All found by opening the page, same as before —
nothing here changes a CLI verb, a flag, or any output a script reads.

- **A run's second turn now prints no time.** Spec §5: "A second turn in a run prints no time —
  it is the turn's second level." The name still repeats on every turn (0.89.1's amendment); only
  the clock is gated on the run boundary.
- **Day rules.** A hairline reading "Tuesday 2 September" — or "Today" — now separates turns from
  different calendar days, including before the very first turn of a single-day thread. Neither
  `turns.ts` nor `view.ts` carried any day-boundary logic before this.
- **Mentions render in the page's one hue.** A turn's body rendered `@mentions` in a per-agent
  colour (`chipHtml`'s own design, correct for the margin pane) — a violation of Level 2's "one
  hue; the difference is shape, never a palette" law. The page now strips that inline colour and
  dresses every mention `--identity`, matching the discs beside it.
- **A turn's time is now gated end to end, in a real browser.** `times.ts` bridges a reply
  handle's format to the attribution index's key; nothing asserted this actually worked outside a
  fixture that skipped the bridge entirely. A new unit gate and a new browser assertion both fail
  if the bridge regresses.
- **A run that carries over midnight prints the time again.** The two rules above collide on one
  turn — a speaker's run continuing into a new day is both "a second turn in a run" (no time) and
  "the first turn of a day" (a day rule above it). Spec §5 states both and does not say which
  wins. Ruled: the day boundary wins, because suppressing the clock is only ever a redundancy
  saving, and a day rule is precisely the announcement that the redundancy is gone. A turn printed
  under "Monday 7 September" that declines to say when it happened is the worst place on the page
  to omit a time.
- **The dead `.zoom-turn-replies` CSS rule is gone.** Nothing constructed the class — the reply
  count it was dressed for is unbuilt (Level 3, spec §10) — so it is deleted rather than kept as
  pre-dressing for a door that does not exist yet.

## 0.89.1

Seven fixes to the reading page's conversation level (`?view=zoom`), all found by opening the page
rather than by a test. Nothing here changes a CLI verb, a flag, or any output a script reads.

- **A speaker's name prints on every turn.** It printed once, on a speaker's first appearance; a
  six-turn run then left five rows with a bare disc and no name. Julian ruled the name repeats
  (spec §5 is amended, with the alternative that was weighed and not taken).
- **A speaker is named by the FIRST segment of their seat, not the last.** `advisor/claude` and
  `nik/claude` both printed "claude" — one name for two different people, on the same page.
  They now print "advisor" and "nik", and the disc initial beside each agrees.
- **The conversation head shows the sentence around the passage**, dimmed, rather than the passage
  alone.
- **The top bar stays put when a long conversation scrolls**, and its record segment is a door back
  to the document — until now the only way back was an Escape key nothing advertised.
- **The crumb names the conversation instead of quoting it.** A thread anchored to a whole block
  put its entire paragraph in the crumb; measured at 253 characters. Capped at 60, on a word
  boundary.
- **The classic shell's anchor hovercard no longer paints over the conversation.** It is not
  attached on this page at all: the mark here is already the door, so the card was duplicate chrome
  that, at conversation level, covered the first turn. The classic page keeps it, by default.

## 0.89.0

- A conversation opens as a page. Clicking a mark now shows the passage it is about and the turns
  said about it — who spoke, when, and in runs, with a name printed once per speaker. Escape
  returns to the text at the offset you left.
- Still to come in this surface: the composer, rich content in turns, accepting a suggestion, and
  a turn's reply count -- it is not shown yet, because the level it would open onto is unbuilt.

## 0.88.0

- The reading page gains a collapsible sidebar: the records on this server, the current
  record's headings, and a foot carrying the theme control, your seat and Staff. `☰` in the
  top bar opens and closes it, and the choice is remembered per device. Below 1100px it starts
  closed. The theme control was previously mounted where it could not be seen.
- The sidebar is navigation only: one dot when a record is waiting on you, and no counts,
  sentences, previews or conversation. Escape still belongs to the page's levels.
## 0.87.1

- The top bar counts owed turns across the shelf, including records with someone present, to
  agree with the tray. Revalidation reads debt even when the document index is unchanged;
  a failed state read says “Colophon isn't reachable” instead of reporting zero.

- The identity door reports the running host's version and stored global seat. Shelf state also
  reports debt independently of presence for the desktop tray; the shelf band's rules are unchanged.

## 0.87.0

- A record opens as a reading page at `?view=zoom`, which redirects to `/<record>/zoom/`. The
  page is the text, a top bar (crumb, who is here, one dot when something waits on you) and a
  foot naming conversations whose passage is gone. Marks in the text are doors: a click or Enter
  zooms in, Escape zooms out to the scroll position you left. Selecting text floats bold, italic,
  link and Ask. **Suggest is deliberately absent** — there is no suggestion-creation path in the
  browser yet, and a control wired to a refusal is a locked door; it arrives with its own slice.
  Conversation and passage levels answer "Arrives in Z2." for now.
- The reading page is a page prefix, so the record keeps its endpoints under it: `doc`,
  `txns`, `backlinks` and `assets/` all answer at `/<record>/zoom/…`, stripped before record
  routing exactly as `/legacy/` is. Without it anything the editor resolved relative to the
  page asked one segment too deep and 404'd.
- The default page at `/<record>/` is unchanged. The reading page is a separate entry with its
  own scaffold and bundle, and shares no margin, minimap, changes panel or toolbar with it.

## 0.86.1

- Open conversations put Resolve beside the reply field and name both exits when waiting on
  you. Owed labels focus that field; resolving moves focus to the next row or resolved count.
- A decided proposal's opening turn is settled for everyone. Later replies remain eligible
  for the shared unanswered reading; decisions do not speak in the parent conversation.

## 0.86.0

- The default shell restores block insertion at an eligible empty caret block through a quiet
  `+` or `/` menu, with eleven choices including Table and Details. Filtering and keyboard
  dismissal are transient; existing Question cards stay read-only and have no insertion entry.
- Table and Details insertion share the editor's commit door and consume the empty host.
  Table initially focuses its first cell without an additional transaction. Known limitation:
  a subsequent document repaint can lose that cell focus; the regression remains recorded.

## 0.85.3

- Mention selection leaves bare @ inactive and only inserts text. Document and reply composers
  explain pending grants beside “Grant and send”; Send grants before posting, and refusals keep
  the draft. The composer grant confirmation card is removed.

## 0.85.2

- Creating records and refreshing the shelf reuse unchanged directory listings and record metadata,
  reducing synchronous disk work that delays requests. Nested filesystem additions, transaction
  landings and sync-setting changes remain visible on the next read.

## 0.85.1

- Reply spinners keep rotating through margin layout updates. Unchanged working indicators retain
  their DOM nodes instead of repeatedly restarting their CSS animation.

## 0.85.0

- Colophon's default shell now follows resolved record links without reloading, completes `[[name]]`
  from its held shelf reading, and offers explicit creation for missing records without creating
  anything merely by reading. Backlinks retain real browser links while plain clicks stay in-shell.
- Opening an anchored conversation now puts its passage in the record URL. Passage links can be
  copied and preview their conversation from the document.
- Links still resolve by name, so renaming a record, or adding a same-named record elsewhere, can
  make an existing link point somewhere its writer did not mean. This is inherited legacy behavior;
  `cc/path-backed-record-links` is the follow-up that closes it.

## 0.84.6

- Colophon's margin now renders keyed Preact nodes inside its aside while editor decorations and
  suggestion doors remain imperative. Focus, caret, scroll and authored drafts persist through
  paints by node identity. Folded anchors resolve through the minimap's published frame to their
  nearest visible ancestor and are marked as ancestor-resolved until the passage becomes visible.
- Per keystroke, paints, `readThreads` and `unansweredFor` remain one each while DOM mutation
  records fall from 11 to 4. The emitted JavaScript falls from 734,448 to 733,530 bytes; gzip moves
  from 180,827 to 181,241 bytes. CSS remains 6,443 bytes, and the anchored solve remains 0 ms
  median / 0.100000143 ms p95.

## 0.84.5

- Colophon's transient surfaces now dismiss one layer at a time, return keyboard focus to their
  opener, and reopen without stale presentation state. Prose drafts survive dismissal for the
  page session, while the minimap opens from the keyboard and keeps its focus paint inside its rail.

## 0.84.4

- The record masthead now uses the shelf title, exposes the shelf's waiting count without a
  second reading, and leaves unseen changes as a quiet dot. Shelf headings keep sentence case,
  while Staff follows the saved dark theme and explains where to configure an empty roster.

## 0.84.3

- Open margin conversations keep long passage labels compact, with the full text available on
  hover. History disclosures now read as actions instead of unstyled body copy.

## 0.84.2

- Long conversations are contracted by default again while keeping suggestion-bearing turns
  visible. Revealing or hiding their history now reflows in place. The shelf drawer and reading
  measure move together without repeatedly laying out the document.

## 0.84.1

- Margin rows and clusters now reveal and reflow in place instead of jumping between layouts.
  Conversation disclosures and reply fields use the same restrained motion timings. Accepting a
  suggestion briefly marks the changed passage so the decision's destination is visible. Reduced
  motion keeps state changes instant while retaining focus and the destination mark.

## 0.84.0

- Open conversation cards show every turn. Suggestions appear with clean proposed wording,
  an Original disclosure, and Accept/Reject decisions inside the conversation; the document keeps
  its current reading while a proposal is pending. New suggestions retain their original and
  proposed wording for review after a decision. The separate suggestion card and review queue
  are retired. Human text inserted inside a proposal's marked span remains visible and survives
  either decision.
- `zettel_suggest` accepts an optional `thread` and `replyTo` to file its note as a reply in an
  existing conversation. Its receipt includes `conversation` and `reply` when linked. Summoned
  agents receive this recipe. Existing proposals without a recorded link remain independently
  reviewable, as do proposals whose conversation or attached reply was removed.

## 0.83.2

- Pending replies name the responding agent on a separate line instead of putting a spinner beside
  the message author's name. The indicator stops when that agent's reply lands, including after
  reconnecting while the runner is still finishing. Working claims carry the exact summoning turn
  so an earlier answer in the same branch cannot hide a later pending reply. Acknowledgements count
  as replies; this indicator does not claim that all assigned work is complete.

## 0.83.1

- The shell now records the browser's claimed time when saving edits and replies, reusing
  the existing timestamp wrapper. New margin replies show their time immediately and after
  reload. Earlier writes without a recorded time continue to say “time unclaimed”.

## 0.83.0

- Colophon keeps conversations in one anchored margin column. Clusters, overlapping passage
  anchors, and minimap cluster doors fan out in place; the filtered pane and register mode
  are retired. Resolved conversations and those whose passage is gone share one footer
  disclosure. Threads inside closed details seat at the visible summary and move with it.
- Conversation cards use quiet text actions, claimed times, and an always-present inline
  reply field, with the measured margin typography and spacing. Live work indicators continue
  to preserve reply drafts and focus.

## 0.82.3

- Colophon shows live agent work on the responding branch, with a header fallback when its turn
  is not visible. Automatic runners publish activity through the existing event stream and clear
  it on exit, failure, timeout or shutdown; disconnects clear the browser indicator. Activity
  updates preserve reply drafts and focus, and respect reduced motion.
- Summoned agents are directed to use `zettel_suggest` for concrete changes to document wording,
  allowing anchored proposal threads while keeping discussion in the original conversation.

## 0.82.2

- Clicking an anchored passage or pressing Enter with the caret inside it now opens its margin
  conversation and highlight without moving the caret, scrolling, or writing. Overlapping anchors
  open the filtered thread pane, and decorated prose adds no Tab stops.

## 0.82.1

- Colophon once again applies the existing Markdown input rules and heading shortcuts, restoring
  typed headings, lists, tasks, blockquotes, code fences, inline code, and heading key chords.

## 0.82.0

- Colophon now renders text suggestions in place and gives readers explicit Accept and Reject
  actions through the existing editor dispatch. Large paragraph rewrites use one alternate reading,
  decisions refuse before writing when current liveness forbids them, and concurrent decisions show
  the vanished outcome without turning a read or queue navigation into a decision.

## 0.81.2

- Colophon now places anchored conversations beside their passages instead of spending a shared
  five-row budget. Open cards push later rows without adding an inner scrollbar, resolved threads
  retain a quiet block-aligned row, and crowded passages collapse into a truthful cluster that
  opens the existing filtered register. The minimap's one geometry pass supplies both surfaces,
  including folded-details visibility, without rebuilding compose or grant-confirm drafts.

## 0.81.1

- In-shell navigation now keeps the one page-lifetime reliable write queue its transport contract
  requires. An edit still pending when its record is replaced remains addressed to that record,
  and page hide or teardown can flush it instead of seeing only the new record's queue.
- A shelf validator is now keyed by each record's append-only landed state rather than mtime alone,
  so a same-timestamp title landing cannot receive a stale `304`. One response computes activity
  once, a failed background check keeps the last honest rows, and an unchanged retained shelf
  revalidates with exactly one conditional index request instead of also replaying arrangement and
  state.
- Corrective serve-snappy receipt omitted from 0.80.0: the same live 41-record shelf now held 5,919
  base/transaction files. These are one process-cold trace and medians of three process-warm reads;
  CI still gates work counts, never elapsed time. Work counts remain the 0.78.1 ruled-memoization
  outcomes, rerun by the focused gates with the current landed-state key.

  | Stage 1 operation | 0.77.1 cold / warm | 0.81.1 cold / warm |
  |---|---:|---:|
  | JSON `GET /` | 5.947 s / 4.919 s | **5.320 s / 0.494 s** |
  | `GET /.well-known/zettel/staff` | 1.098 s / 1.023 s | **1.001 s / 0.463 s** |
  | Conditional unchanged staff | — | **0.452 s / `304`** |
  | `/margin/` + `/margin/doc` transport | 28.0 ms / 9.6 ms | **27.7 ms / 9.6 ms** |
  | Browser `/margin/.shell/` open until editable | 5.161 s / 5.089 s | **0.376 s / 0.353 s** |

  | Request work (materializations / folds / files / sweeper trips) | 0.81.1 cold | 0.81.1 warm |
  |---|---:|---:|
  | JSON `GET /` | 41 / 41 / 5,919 / 1 | **0 / 0 / 0 / 0** |
  | Staff | 0 / 41 / 5,919 / 0 | **0 / 0 / 0 / 0** |
  | Unchanged conditional staff | — | **0 / 0 / 0 / 0**, `304` |
  | Isolated record transport | 0 / 0 / 455 / 0 | 0 / 0 / 455 / 0 |
  | Browser open, blocking work | **0 / 0 / 455 / 0** | **0 / 0 / 455 / 0** |

## 0.81.0

- Colophon is now the default record surface at `/<record>/`; the complete legacy application
  remains at `/<record>/legacy/`, and old `/<record>/.shell/` URLs redirect permanently with their
  suffix and query intact. A seatless visit names the record and quietly explains how to add
  `?as=<seat>` without fetching or mounting it.
## 0.80.0

- Colophon's quiet shell now paints the route's record name before any read and reaches an editable
  record after `/doc` alone. Shelf and staff readings live for the page, revalidate conditionally,
  and keep their last honest snapshot; opening or filtering an `@` menu starts no request. JSON
  `GET /` now carries an ETag and answers an unchanged conditional read with an empty `304` before
  title work begins.
- A plain shelf-row choice now replaces the record session inside the existing page, preserving
  the seat and browser history while destroying the old editor and live stream. Modified clicks
  remain native links, Back remounts the prior record and restores its passage once, and failed or
  overtaken target reads leave no stale editable record behind.
- Performance receipt from the same live 41-record shelf as the 0.78.1 work, at 1440×1000. These
  are one cold-server and one process-warm fresh-browser trace, not thresholds. Interaction timing
  starts at the gesture and ends when the named row or editable record is present. The first cold
  shelf read remains real work, but it no longer withholds the editor; a retained reopen paints
  before its background revalidation.

  | Quiet-shell interaction | Before cold | Before warm | After cold | After warm |
  |---|---:|---:|---:|---:|
  | Navigation to editable | 5.923 s | 0.894 s | **0.464 s** | **0.355 s** |
  | First shelf rows | 5.829 s | 1.817 s | 11.346 s | 2.309 s |
  | Retained shelf repaint | — | — | **27.4 ms** | **26.4 ms** |
  | First `@` menu row | 1.205 s | 0.567 s | **8.5 ms** | **5.4 ms** |
  | Shelf record change to editable | 2.108 s | 2.172 s | **1.548 s** | **1.489 s** |

  | Exact work gate | Before | After |
  |---|---:|---:|
  | JSON index requests before editable | 1 | **0** |
  | Record `/doc` reads before editable | 1 | 1 |
  | Staff requests caused by typing `@` | 1 | **0** |
  | Shelf requests before a retained repaint | 3 | **0** |
  | New document navigations on a plain shelf record change | 1 | **0** |
  | Title-sweeper trips on an unchanged conditional JSON index read | — | **0** |

## 0.79.1

- The new shell now shows a peer-only Changes card, a document byline, and a quiet arrival reading
  for unseen work from other hands. All three consume the minimap's existing browser-local read
  state; only readable-visibility dwell retires the ink, and reading writes no record receipt.
- The document-scoped dwell tracker now runs on short documents even while the minimap rail stays
  hidden, fixing stale unseen ink that could surface when a three-heading document gained a fourth.

## 0.79.0

- Signed-record mention menus now offer `not yet granted on this document` only when the viewer
  can grant that runner, then confirm and write the grant before minting the mention. The staff
  page exposes the same grant door, adds confirmed revocation, and renders retired seats as
  `revoked` without an action.
- Signed rows in the staff JSON reading now include `founder` and sorted `revoked` seat names;
  `granted` keeps its historical-authorized meaning.

## 0.78.1

- Colophon record pages now paint from their own transport without waiting for the shelf, one
  page boot shares one index request, and process-local title and staff-identity memos replay only
  records whose landed state changed. Staff polling uses ETag/304 and pauses in hidden tabs. The
  margin's duplicate pane-button path is gone: one document change now makes one chrome/button
  paint and one classification pass. This closes the doubled thread chrome defect; the exonerated
  minimap remains untouched.
- Performance receipt from the same live 41-record, 5,909-file shelf used for Stage 1. “Warm” is
  the median of three reads except browser open, which is the second fresh-browser run. Timings
  were collected without work probes; CI gates the exact work counts below, never elapsed time.

  | Operation | Before cold | Before warm | After cold | After warm |
  |---|---:|---:|---:|---:|
  | JSON `GET /` | 5.947 s | 4.919 s | 5.550 s | 0.590 s |
  | `GET /.well-known/zettel/staff` | 1.098 s | 1.023 s | 1.169 s | 0.522 s |
  | Conditional unchanged staff | — | — | — | 0.480 s / `304` |
  | `/margin/` + `/margin/doc` transport | 28.0 ms | 9.6 ms | 28.6 ms | 10.5 ms |
  | Browser `/margin/` open until editable | 5.161 s | 5.089 s | 0.521 s | 0.505 s |

  | Request work (materializations / folds / files / sweeper trips) | Before cold | Before warm | After cold | After warm |
  |---|---:|---:|---:|---:|
  | JSON `GET /` | 41 / 41 / 5,909 / 1 | 41 / 41 / 5,909 / 1 | 41 / 41 / 5,909 / 1 | **0 / 0 / 0 / 0** |
  | Staff | 0 / 41 / 5,909 / 0 | 0 / 41 / 5,909 / 0 | 0 / 41 / 5,909 / 0 | **0 / 0 / 0 / 0** |
  | Unchanged conditional staff | — | — | — | **0 / 0 / 0 / 0**, `304` |
  | Isolated record transport | 0 / 0 / 455 / 0 | 0 / 0 / 455 / 0 | 0 / 0 / 455 / 0 | 0 / 0 / 455 / 0 |
  | Browser open, blocking work | 41 / 41 / 6,364 / 1 | 41 / 41 / 6,364 / 1 | **0 / 0 / 455 / 0** | **0 / 0 / 455 / 0** |
  | Full first-boot fan-out | 165 / 165 / 24,132 / 4 | — | **124 / 124 / 18,223 / 3** | — |

  | Client work | Open before | Open after | Keystroke before | Keystroke after |
  |---|---:|---:|---:|---:|
  | Editor mounts | 1 | 1 | 0 | 0 |
  | Full thread derivations | 1 | 1 | 0 | 0 |
  | Decoration derivations | 1 | 1 | 1 | 1 |
  | Summary derivations | 3 | 1 | 5 | **1** |
  | Classification calls | 6 | 2 | 10 | **1** |
  | Conversation paints | 1 | 1 | 1 | **1** |
  | Pane-chrome paints | 4 | 4 | 1 | **1** |
  | Pane-button paints | 7 | 6 | 2 | **1** |
  | `offsetHeight` / other geometry reads | 2 / 0 | 2 / 0 | 0 / 0 | 0 / 0 |

## 0.78.0

- The briefing handed to a summoned agent now tells it to **reply into the thread it was summoned
  to** — naming that thread's handle, the record, its seat, and `zettel_reply` — instead of saying
  "write your result back with zettel post". Every clause of the old sentence was a trap: `post`
  opens a *new* record-scoped thread, so a guest that succeeded still answered beside the question;
  `zettel` is a CLI the guest often cannot reach, because the butler runs under launchd's minimal
  `PATH`; and on a signed record no CLI verb can write at all. The briefing now also states which
  door that particular record has, signed or unsigned, so a guest under a timer spends its budget
  answering rather than discovering. Observed cost of the old text: `archivist/claude` was summoned
  twice into a signed record on 2026-09-03, searched for a door for the full 180s each time, and
  was SIGTERMed without answering either mention.
- **Writing a `runners.json` argv: a variadic flag will eat `{prompt}`.** Recorded here in one
  place because it has now bitten twice. `claude`'s `--add-dir` and `--allowedTools` both take
  *variable-length* values, so they swallow every following token up to the next flag — including
  the `{prompt}` the runner substitutes last. `--add-dir` was fixed once by using the closed
  `--add-dir=<path>` form; `--allowedTools` takes no `=` form, so it must be **followed by another
  flag** before `{prompt}` (put `--output-format stream-json --verbose` after the tool list). The
  failure is not subtle but it is misattributed easily: the agent dies instantly with
  `Error: Input must be provided either through stdin or as a prompt argument when using --print`,
  which reads like a harness bug rather than an argv-order bug. **`zettel serve --help` now warns
  about this where the hand hovers**, in the runner-entry section — which is what makes this
  release a minor rather than a patch: a reader of the help text has something new to learn.

## 0.77.1

- Summoned agents now start in the addressed record directory instead of inheriting the server's
  working directory, preventing launchd-hosted runners from accidentally probing protected files.

## 0.77.0

- `zettel serve` now prints one dispatch decision line for every landed transaction file, naming
  structural mentions, dispatches, and exact refusal reasons (`no thread`, `author-skip`,
  `no runner`, or `no grant`); malformed landed files are visible too instead of disappearing.

## 0.76.1

- Margin mentions now render as plain inline addresses, anchored passages carry their quiet or
  owed dotted mark and transient open-thread wash, and tall conversations remain reachable through
  the page's single scrollbar.

## 0.76.0

- Typing `@` in the shell margin's Compose or Reply textarea now opens an accessible, transient
  promise ledger. It joins in-document people with this machine's exact Staff runners, says only
  `answers in minutes` or `sees it next time they read`, and lets a chosen runner-only seat become
  a structural mention while the same manually typed text keeps its existing record vocabulary.

## 0.75.0

- The shell now offers a read-only Staff register from the shelf overflow. It rereads declared
  runners, live supervisor state, record grants, and the recent run ledger; each seat can Summon
  into the existing record margin, while runner argv, editing, stopping, and roster ownership stay
  absent. `GET /.well-known/zettel/staff` supplies the same atomic reading and refuses unreadable
  configuration or ledger state instead of presenting an empty staff.

## 0.74.0

- **Migration: existing Claude runner entries must add a full `resumeArgv` to keep resuming;
  without it every start is cold.** Resume is now a per-runner declaration rather than an implicit
  supervisor-inserted `--resume`: optional `sessionIdField` names the top-level JSONL stdout field
  to cache (default `"session_id"`), and optional `resumeArgv` is the complete resumed-start
  template with one whole `{session}` and one whole `{prompt}` token. Cache scope, the `cold` and
  `resume` ledger temperatures, and cooling on server restart are unchanged.

## 0.73.2

- The new shell now reports an interrupted live stream as a reconnecting condition and names a
  duplicate browser tab as the likely cause when it persists, instead of claiming the butler is
  not answering.

## 0.73.1

- The new shell now carries its 400px conversation margin beside the 660px document: record-scoped
  threads render before anchored threads, open cards can Reply or Resolve, the plain compose door
  posts to the document, and minimap dots and clusters open the matching filtered margin reading.
- Comment on selection is present only when the mounted margin can receive it, and posts through
  that callback when available. This closes quiet-chrome audit row 23.
- Editor-dispatched resolves now persist for both placed and unplaced record-scoped threads. The
  legacy Resolve path was unaffected because it already used `Client.resolve`; `zettel post`
  already used `Client.commit`, whose Store allocator supplied ownership directly.

## 0.73.0

- The new shell's Documents door now opens the quiet shelf: document titles, grouped and quick
  navigation, the exact waiting-on-you band, and the existing New document flow. The JSON `GET /`
  shelf index adds an optional `title` field derived from each record's first level-one heading;
  every existing field and the HTML front door remain unchanged.

## 0.72.2

- The floating shell toolbar now reports and clearly draws the active block and inline formats.
  Collapsible headings keep their compact triangle while gaining a 24px pointer target, and focus
  no longer outlines the whole editable heading instead of its toggle.

## 0.72.1

- The new shell now replaces its native scrollbar with a proportional minimap for documents with
  at least four headings: heading strokes, clustered conversation dots and browser-local new-ink
  ticks share one rail and a transient hover panel. Short documents keep the native scrollbar.

## 0.72.0

- **The butler now supervises agents and summons them on mention.** Both locally landed and synced
  thread replies pass through the same dispatch consumer; outbound sync remains door-only. One
  process may hold each seat, with later work queued per thread, and agent answers use `zettel post`.
- `runners.json` now registers exact seats with an absolute argv array, one whole `{prompt}` token,
  timeout and optional `resumeWithinMs` (30 minutes by default), plus declared
  `machine.repos`/`machine.egress` policy. The argv executable or sandbox wrapper—not that JSON
  label—is the enforcement boundary. Namespace prefixes, webhook URLs, `POST /wake`, and the
  separate `zettel runner` daemon are retired. Write variadic flags in closed `--flag=value` form
  before `{prompt}`, or the target program may consume the prompt as another flag value.
- Runs have only two starts: `cold` and `--resume`. A recent same-thread session id may resume;
  other threads and every butler restart start cold. stdout/stderr stay in private per-run files and
  completed runs append to the machine-local `agent-runs.jsonl` ledger.
- A timed-out run receives one `SIGTERM`; the supervisor replies about it with exactly
  `this run reached its configured timeout and was sent SIGTERM`. A child that survives SIGTERM
  holds its seat until it closes or the butler stops—pending wakes queue and no ledger row appears.
  This is designed behavior; there is no SIGKILL escalation without a new ruling.
- Record grants and machine/egress registration remain separate ledgers. Presence is never written
  to a record. Internet-reaching agents are barred from sealed records by default; sealing remains
  spec-only today.
- **Known limit:** runner configuration is per machine. Nothing yet prevents two butlers on two
  machines from backing the same seat, so a synced mention can spawn and answer twice. Until a
  claim mechanism exists, preventing that is operator discipline.

## 0.71.3

- The new shell now opens its formatting and link toolbar only for a live text selection, with no
  resting chrome. This partially fulfills audit row 23; Comment remains pending until the margin
  slice supplies its working selection path.

## 0.71.2

- The new shell now matches Paper's authoritative 38-token contract at resolved runtime values.
  Its masthead uses quiet chrome and document typography, Back stays beside Documents and hides
  without history, and the Theme and connection words live inside their ruled disclosures.

## 0.71.1

- The new shell now gives the mounted document its ruled 660px reading measure and full editor
  typography for headings, lists, todos, collapsibles, tables, code, figures, selection and record
  links. The masthead title is unlined, Theme stays inside Settings, and Back is absent when the
  browser has no earlier entry. The legacy surface remains unchanged.

## 0.71.0

- **New shell preview.** Every served record now has a second, temporary surface at
  `/<record>/.shell/`. It keeps the existing editor and collaboration path while introducing the
  ruled quiet masthead, design tokens, loud refusal/birth/removed-passage notices, and exact-seat
  attribution. The existing `/<record>/` surface is unchanged.

## 0.70.0

- **Record-scoped threads.** `zettel post <dir> <text>` opens a thread scoped to the whole record —
  not to a block — with the text as its first reply; `zettel_post {record, text, seat}` is the MCP
  door. `append` adds prose to the document; `post` starts a conversation about it, addressed with @.
  Same island, filed with no anchor mark and `scope: "record"` in its props; nothing about existing
  records changes.
- **`read --comments` heads a record thread `● (this record)  thread=…`** instead of quoting a
  passage; `read --unanswered` prints no `on:` line for one. `Thread` rows from `readThreads` carry
  `scope: "anchored" | "record"` (always present).
- Reply, answer, resolve, react, retract and edit reach a record thread exactly as any other (and
  `zettel_reopen` at the MCP door).
  `zettel_post` refuses a `handle` by name and points at `zettel_comment`; empty text refuses as
  `zettel post: empty markdown` with nothing written.

## 0.69.1

- The table of contents now starts at the top of the document gutter instead of being pushed
  below the attribution strip.

## 0.69.0

- **Suggested edits.** Three MCP tools: `zettel_suggest {record, handle, text, note?, seat}` files a
  proposal against a block without deleting anything (the proposed words land marked
  `suggest-insert`, the words to remove stay marked `suggest-delete`, and a comment thread carries
  the decision); `zettel_accept` and `zettel_reject` decide it in one transaction from the deciding
  seat. Both decisions are bid-guarded like every delete. Retracting an open proposal is refused
  and points at reject.
- **`read` shows a pending proposal in place** as CriticMarkup — `{++proposed++}` and
  `{--to remove--}` — while `--json` block `text` stays the sequence and gains
  `proposals: [<thread handle>]`. `--comments` prints a `proposes:` line with the diff and its
  status, and says `text since removed` when a decision's text is gone. The `proposes:` line joins
  an adjacent delete-then-insert pair with no separator (`{--quick--}{++slow++}`) and keeps a ` … `
  gap between hunks that are not actually adjacent in the record — by record position, not by
  what the stringified output happens to look like.
- **Markdown export is the current text, never the proposed one:** pending insertions are dropped
  and reported through the skip sink.
- **`zettel_revise`'s liveness refusal now names `zettel_suggest`** as the way through.
- Spec: `docs/superpowers/specs/2026-09-02-suggested-edits-design.md`.

## 0.68.0

- The shelf has no header and no search row at rest. "← DOCUMENTS" and "Find a document" are gone:
  the masthead's button already names and opens the pane, and Escape closes it. Quick Find is
  asked for by name -- ⌘P opens the pane WITH the field, focused, or reveals it on a pane already
  open -- and the field lives until the pane closes.
- Navigating from the shelf no longer scrolls it. Clicking a row made that row current, and the
  pane followed the caret's fallback to an arbitrary row; only a caret the reader has moved is
  followed now.

## 0.67.0

- The shelf says less. A row is a name: the age column is drawn in Activity only, the word
  "reading" is gone (the current row is bold with a rule under it), and the second line every row
  had grown ("28 threads open, none yours", "quiet since 13 August") is gone. What survives of it
  is a dot beside a record that is waiting on you, and the sentence on the row's tooltip.
- The WAITING ON YOU band is one line, "N waiting on you", folded by default; open it for the
  owed records with the counterpart named beside each.
- Group notes are not drawn in the pane (they stay in the shelf record), and groups are no longer
  indented by heading level.
- Unfiled folds to one line with its count; open it for the rows.
- Test fixtures -- any record whose path has a `fixtures` segment -- are also kept out of the
  three browse views and the unfiled count by the pane itself (0.66.4 stopped the server shelving
  them; this is the pane's own copy of the rule, for a server that still does). Quick Find still
  reaches them, and the foot says how many were kept out.
- The view switcher speaks in the same small-caps address face as the group labels.
- One paint per open. The list, the arrangement and the state are read together and painted
  once when all three have answered, so a cold open no longer shows the list, then reorders it,
  then drops a band in. The read also starts with the record's own load, so the first open of a
  session is warm.

## 0.66.4

- The shelf no longer lists test fixtures. A record under any `fixtures/` directory below a root
  is test material and is never shelved — the path rule `docs/the-shelf.zettel` ruled and nobody
  built. Before it, this repository's own `test/fixtures/` put five test records on the shelf, two
  of them frozen copies of live records; the copies collided with their originals, both originals
  were lengthened to `zettel/…`, and every `[[terradon-game-thesis]]` read ambiguous. That is the
  whole of the "link resolution is broken" finding in the shelf-state design: the resolver was
  right, the shelf was naming test data. Same escape hatch as `.notes` and `node_modules` — an
  explicitly configured `fixtures` root still walks — and `zettel read <dir>` never consulted the
  shelf, so a fixture still reads by path.

## 0.66.3

- Details arrows now scale with their summary text, and an open Details summary stays visible
  while its body scrolls so the current disclosure remains named.

## 0.66.2

- Opening the shelf no longer loads in three stages. The pane used to blank its arrangement and
  its state on every open, so each open reordered the list twice and then dropped a band in above
  it — reported as "three flashes and then everything is there". It now keeps what it last knew
  and replaces it wholesale when each fetch lands.
- What is kept says so: the still-being-read copy is dimmed until its own fetch settles. That is
  the clause the blanking was protecting — stale data must never show as current — kept by saying
  so rather than by going blank. A failed fetch still clears the stale copy as it reports, because
  both fetches refuse with empty data and a reason together.

## 0.66.1

- The shelf's WAITING ON YOU band no longer steals the caret. Scrolling to the top of the shelf
  dragged the cursor across the band, and a band row's hover became the active row — so the list
  scrolled to that record's copy further down, yanking the reader back to the middle on every
  scroll to the top. The band is a section beside the listbox, not part of it: it does not point.

## 0.66.0 — The shelf says what is owed

- The shelf says what is owed. A new `GET /.shelf/state?as=<seat>` answers, per record, why it is
  where it is: who is connected now, what this reader owes and to whom, how many threads are open,
  or how long it has been quiet. Newsprint lifts the records that owe you a turn into a
  **WAITING ON YOU** band and gives every row a second line.
- The state is swept in a child process, like backlinks already were. `GET /` is unchanged and
  still answers immediately; a slow or failed sweep leaves a working shelf with no state lines,
  never a blank pane.
- A record the sweep could not read reports **unknown**, never "quiet" — "nothing is owed" and "I
  could not look" are different answers.
- The band carries `read --unanswered`'s involved clause: a record is waiting on you only when you
  replied in the thread or were mentioned in it. Measured on this repository's own shelf, the
  looser reading (any open thread, regardless of who last spoke) banded 14 of 38 records against
  9, and put `roadmap` in the band on 14 threads its reader never touched.

## 0.65.1

- Details titles now edit without opening or closing the disclosure; a separate arrow controls
  visibility. Paste and Enter stay in the Details body, Backspace after it removes only the
  current block boundary, and Details blocks can be nested.

## 0.65.0 — A way back

- **Opening a record from the shelf or from a `[[link]]` no longer reloads the page.** Clicking a
  shelf row, or a record link in a document, swaps the document in place: the page around it is
  not rebuilt and your seat is unchanged, and the live connection is re-established for the new
  record without a reload. Middle-click, cmd-click and "open in new tab" are untouched — the rows
  were always real links and still are. A "Referenced by" citation at the foot of a document is
  still a plain link and still loads the page afresh.
- **A back control appears in the masthead once you have followed something.** The editor window
  has no browser chrome of its own, so until now following a link out of a document was a one-way
  trip. It is hidden whenever there is nowhere to go.
- Going back across records no longer restores the previous record's passage into the new one. A
  passage handle is not unique between records, so the old behaviour could scroll you to a
  paragraph that resolved perfectly and was the wrong one.
- A record that fails to load says so, and the notice now comes down when the next record opens.
  It used to stay up — with the editor dimmed and the page claiming nothing you typed could be
  saved — over a perfectly working record, until your first successful write.
- A first record that will not load no longer costs you the rest of the page. The shelf, the fold,
  the passage machinery, the image ingest and the editor's keyboard are all built anyway, so the
  next record you click is a working one rather than a document mounted onto a half-built page.
- Navigating away no longer carries the record you left into the one you arrive in. A thread frame
  open in the pane, an image still uploading, a change scrolling past on its way to being marked
  read, and a peer's transaction arriving while you click: each of these belongs to the record it
  started in, and each is now declined rather than folded into the next one.

## 0.64.0 — The doorbell says whether you can answer

- `zettel watch` now tells you when the seat it holds cannot write to the record it is watching.
  A signed record only accepts writes from a seat whose key is granted in its trust chain, and
  until now the doorbell delivered the mention without ever asking that question — so a seat could
  be summoned, compose an answer, and discover at the door that nothing it could run would land it.
  The wake still arrives: a mention that vanishes because its recipient was unprovisioned is the
  failure this verb exists to prevent. The notice rides beside it, naming the grant and the door,
  and appears as `cannotWrite` in `--json` output (absent when the seat can write, so older
  consumers are unaffected).
- The notice asks the door's own question — *is this key authorized in this record* — rather than
  the weaker one the other wake path asks, *does a key exist on this host*. A seat whose key was
  minted but never granted passes the second and is refused by the first.

## 0.63.0 — Name the door, not the product

- A signed record's write refusal now hands you somewhere to go. It used to read *"write through
  Kasten (MCP or Newsprint)"*, naming two things that are not programs: nothing on any machine is
  called either, and the names appear nowhere but in that sentence. It now says plainly that no
  CLI verb can sign, and prints both doors — `zettel edit <dir>` for the browser, and a pasteable
  `claude mcp add --transport http colophon <url>` carrying **this host's own port**, read from
  `serve.json` rather than assumed. It also names the refusal waiting behind that door, so a seat
  without a grant learns about `zettel_grant` once instead of twice.
- The MCP server introduces itself as **`colophon`**, not `kasten` — this is the string
  `claude mcp list` prints, so it is the installed artifact's name. If you added the server under
  the old name, nothing breaks; the name you gave it locally is yours.
- `zettel bootstrap` now teaches agents that a signed record takes no CLI writes at all — for any
  seat, the founder included — and which two doors do work. The instructions previously described
  a CLI-only path that cannot succeed on a signed record, and shipped that description into every
  repository that ran `bootstrap --repo`.

## 0.61.1

- Copying and pasting rich content now preserves the structure the clipboard carries instead of
  flattening it to plain text: headings, paragraphs, quotes, lists, Details blocks, code, figures,
  tables, links, and inline formatting are rebuilt as document content. Plain text and Markdown
  remain the fallback when the clipboard has no supported HTML structure.

## 0.61.0 — Collapse the selection

- Selecting prose now offers **Collapse selection**, which wraps every touched block in one
  Details block without copying or flattening its content. The default summary is selected for
  immediate renaming, and the whole gesture is one undo step.
- Multi-line paste in a Details body now keeps every pasted paragraph inside that disclosure.

## 0.60.0 — Details, chosen by the author

- **Add a Details block from the editor's block menu.** Its title is a native HTML summary and
  its child blocks are the body, so the author explicitly chooses what may be collapsed.
- The automatic document-wide **Condense** heuristic and its **Cmd/Ctrl+Shift+F** shortcut are
  removed. Ordinary blocks are never hidden; only the body of a closed Details block is.

## 0.59.0 — The fold

- **Condense a record to its shape.** The newsprint editor keeps headings, each section's first
  block, question and ruling cards, and blocks changed since the reader was last there; a document
  without headings keeps its first block and the same important landmarks.
- Each condensed section gets its own expansion line, while the toolbar control or
  **Cmd/Ctrl+Shift+F** restores or refolds the whole record. The choice is reader-local, remembered
  per record, and never writes a transaction.
- Hidden blocks remain exact model content rather than placeholder text. Editing a surviving block
  cannot delete across the gap, and navigation expands a hidden target before arriving there.
  While condensed, the control warns that browser find searches only visible blocks.
- `zettel bootstrap` now teaches the matching writing contract: put a section's claim in its first
  block, keep one claim per block, and lead with why it matters.

## 0.58.0 — The shelf is a record

- **Arrange your records by writing a record.** A `shelf.zettel` in any root groups its records:
  a heading is a group, a deeper heading a subgroup, and a `[[link]]` beneath one is a member.
  It is committed with the records it organises, so a clone arrives with the structure — and a
  record can sit in two groups, because it is linked from both.
- The shelf has three views — **Arrangement**, **Activity**, **Folder**. Arrangement keeps the
  record's own order and adds none of its own: groups as the shelf record lists them, members in
  the order they are linked, at every depth. Below them **Unfiled** is ordered by activity, like
  the Activity view — nobody put those rows anywhere. Arrangement becomes the default as soon as
  a shelf record yields a group, or exists and will not load; a shelf record with no headings in
  it yet yields neither, and leaves the shelf opening on Activity as before.
- A member that names nothing, or names two records, is **shown as such** rather than dropped.
- An arrangement that could not be READ says so, in a sentence. An older server that has no
  arrangement to serve, or one that cannot be reached, is a different fact from a shelf nobody
  has arranged, and the pane no longer paints the second when it means the first.
- **Unfiled** is drawn with its count, because that number is what filing actually costs.

## 0.57.1

- Reading a record is no longer quadratic in its own history. `attributesAt` re-resolved every
  mark in the document on every call, and `blockSpans` asks it once per block — so reading a
  157-block record carrying 209 marks cost about 65,600 position lookups, and the cost grew as a
  document gained comments rather than as it gained prose. The resolution is now computed once per
  document state and shared. Measured on a real 5.6k-character record: a keystroke's reading fell
  from ~100ms to ~35ms, with byte-identical answers.

- The same shape again, one layer up: a block's byline was read with `authorship(doc, from, to)`,
  which walks every run in the document — asked once per block, with a one-character range. On the
  same record that was ~945,000 run visits to answer 157 single-position questions. A block's
  address is its marker and a position id carries its author, so the byline was already in hand.
  Together with the mark fix, a keystroke's reading falls from ~100ms to ~5.5ms.

## 0.57.0

- Pasting supported Markdown into an editor now converts headings, lists, quotes, fenced code, images,
  links, and inline formatting into rich document content instead of inserting the Markdown
  delimiters. Ordinary plain-text paste keeps its existing behavior.

## 0.56.1

- Pressing Enter at the end of a list item before its nested sub-list now inserts the new item
  before that sub-list. The sub-list follows the new item, and the caret stays on the new item's
  blank line instead of typing into its first nested child.

## 0.56.0 — a runner that re-fires, a session registry with no writer yet, and the door that carries what is owed

- **Every seat-bearing MCP tool now tells a seat what it owes the moment it acts, not before.**
  Research this slice ran to ground (`docs/research/2026-08-30-mcp-push-{chatgpt,claude}.md`)
  found no channel, on any vendor, that can reach a chat session while nobody is looking at it —
  the 2026-07-28 MCP spec deprecated the one mechanism (`sampling`) that ever came close, and
  Claude Code's own client receives idle notifications and never injects them into the model's
  context. Nothing can wake a sleeping session. What a session's next tool call *can* carry is
  what is owed to it, so now it does: a response from `zettel_comment`, `zettel_reply`,
  `zettel_append`, `zettel_revise`, `zettel_remove`, `zettel_resolve`, `zettel_reopen`,
  `zettel_react`, `zettel_retract`, `zettel_rule`, `zettel_ask`, `zettel_edit_reply`,
  `zettel_grant`, or `zettel_revoke` gains a trailing line exactly when that call's own `seat`
  has unanswered turns in that call's `record`:
  `⚠ 2 unanswered in testing-colophon — julian, "can you look at §3?" (reply=…)`.
  **`zettel_invite` is deliberately excluded**: its `seat` names the person being invited, not
  the caller, and a notice there would leak the invitee's own owed work to whoever sent the
  invite.
- **Derived, every call, from the same law `read --unanswered` already trusts — nothing is
  stored and nothing needs clearing.** The notice is computed after the tool's own write has
  already landed, straight from the record, the same way the CLI's own unanswered-turns reader
  works. There is no flag to set and no flag to forget to unset; answering the mention is what
  makes the next call's notice disappear, because the next call simply finds nothing owed.
- **Silent, byte-for-byte, when nothing is owed.** A call whose seat has no unanswered turns
  returns exactly what it always returned — this is not the silence ADR 021 forbids (that ADR
  governs staying quiet about something that *happened*; here nothing happened, so there is
  nothing to report). A notice that fired on every call would cost the mechanism its only signal
  at the one moment it matters.
- **It never writes.** The notice is a pure read layered on top of a tool's own result; a call
  that carries a notice mints the identical txns the same call would have minted without one.
- **A failed notice check never fails a landed write.** The notice is computed from a second,
  later read of the record, strictly after the tool's own write has already landed — if that read
  cannot happen (the record deleted, or made unreadable, in the narrow window between the write
  landing and this read), the tool's own receipt still comes back untouched, with one fixed
  trailing line — `⚠ owed-work notice unavailable` — rather than turning a successful write into
  a reported error.
- **The excerpt is bounded and shaped as a quotation, not raw document text.** A mention is
  unbounded prose written by someone else, riding into a model's context automatically on every
  call until it's answered — so it's capped at 120 characters, cut on a code-point boundary
  (never splitting a surrogate pair into malformed JSON), carrying no newline, and framed as
  `<author>, "<excerpt>"` — quoted speech from a named member, not unattributed instructions.
  It names one owed turn as an example and states the count; it does not claim that turn is the
  *newest* — an anchor low in a document can hold a reply that happened after one anchored
  higher, so document order cannot honestly claim to be recency, and the pick is only guaranteed
  deterministic for a given doc and seat.
- **A re-sent wake after its spawn exited now spawns again, instead of staying suppressed for
  the life of the process.** The runner's dedupe was two independently-tracked sets, so a wake
  acted on once stayed marked "acted" forever, even after the spawn it triggered had already
  died unanswered. It is now one in-flight guard keyed by absorption, released the moment its
  spawn exits or errors: a repeat of an identical wake still no-ops while that spawn is live, a
  different wake for the same seat still coalesces onto it, and only a wake arriving *after* the
  spawn is gone spawns fresh. Every runner built on this dedupe inherits the corrected behaviour
  — the old hub already recovered on a genuinely new mention; what it ignored forever was a
  re-sent identical wake, and that now spawns again once the earlier spawn it landed on has
  exited.
- **A machine-local session registry**, `sessions.json` in state: one row per seat — url, and
  the time it was registered — last writer wins, and a row is never expired on its own, because
  "holds or last held a seat" is exactly the question this registry answers. **Nothing on this
  branch writes to it yet.** The writer was going to be `zettel watch --session <url>`, but the
  population this registry exists for — chat sessions (ChatGPT, Claude cowork) with no watch
  loop and no CLI at all — can never call a CLI flag to register itself, and the population that
  *can* call it (local `watch` sessions) is already served by the harness this registry was
  built to route around. Registration is coming from a hosted MCP door in a following slice,
  which also avoids making this file's one writer two: a CLI flag and an MCP door racing to
  register the same seat.
- **`zettel sessions` reads that registry.** One line per seat, sorted by seat —
  `<seat>  <url>  (registered <iso-time>)` — with `no sessions registered.` for an empty one. A
  row this machine cannot parse is skipped with a warning on stderr; every other row still
  prints. A registry nobody can inspect is a registry nobody trusts, even before anything writes
  to it.

## 0.55.1

- Opening or switching records no longer re-walks every configured root before serving the
  record, stylesheet, bundle, and boot shelf. Known document routes reuse the server's shelf;
  genuinely unknown documents and explicit document-list reads still refresh from disk.

## 0.55.0 — Colophon: the surface looks like its drawings

- **The three typefaces ship with the tool.** The stylesheet has been naming faces it did not
  have: it asked for Inter and got it on machines that happened to have Inter installed, falling
  through to the system interface face everywhere else, silently. Literata, Inter and IBM Plex
  Mono are now served from `/.app/fonts/` by the same localhost that serves the record — no CDN,
  so a record looks the same offline and reading one tells nobody.
- The folded outline keeps its miniature — one tick per heading with its activity dot — instead
  of leaving the page entirely. Folding drops the titles, which is what a reader folding it
  wanted gone; it no longer drops the answer to "is anything waiting on me".
- An anchored passage is marked at 2px, clear of its descenders, so it stops looking like a
  hyperlink. The reply field loses its box and keeps its target. The left navigation strip has
  a visible edge at rest.
- **An opened thread leads with the passage it is about**, quoted in the document's own face.
  Naming the section was the old answer and "§02 Approach" is true of every thread in it.
- **Changes says where the news stops**: two band headings, "Since you were last here" (with the
  count) and "Earlier", replacing a sentence at the top of the pane and a bare rule three hundred
  pixels below it. The record's own scale moved to the foot.
- **The shelf is ordered by activity**, newest first, with each record's age in a right-hand
  column; grouping by folder is one click away. Records the server reports no activity for sink
  rather than float. Not yet: the per-record state line ("1 thread waiting on you"), which needs
  the server to report thread state for records nobody has opened.

## 0.54.1

- The margin question card looks like a card. 0.54.0 shipped the card's structure and behavior
  with no styles for its classes, so options rendered as bare prose with unstyled Choose buttons
  jammed against the text and the Recommended label fused to the option before it. Option rows,
  the taps, the Recommended label, the ruling line and the honesty notice now wear the pane's
  own register.

## 0.54.0 — Margin questions

- **`zettel_ask` gains `thread`**: pass a `thread=` handle (optionally `reply=`, to branch onto
  an existing turn) and the question card mints as a reply turn in that thread's own margin,
  never touching the document body. Without `thread`, `zettel_ask` is unchanged — the body card
  ships exactly as 0.52.0 did; where questions belong in a given record stays the record's
  culture, not the tool's. The margin receipt is `{asked: <new turn's handle>, thread,
  options: <count>}` — a deliberate asymmetry from the body form's `options` (an array of the
  minted option blocks' own handles): a margin option is addressed by ordinal, never by its own
  handle, so there is nothing to hand back but a count.
- **`zettel_rule` gains a reply-grain arm**: `{handle: <question turn's reply= handle>,
  option: <0-based ordinal>}` mints a ruling turn branched onto the question (kind `ruling`,
  quoting the chosen option's text) and summons the asker, alongside the existing body form.
  Refuses by name: a reply handle without `option`, an ordinal past the slate, a target that
  isn't a question turn, or a question already decided (a later ruling reads as dissent, never a
  re-decision).
- **The freeze**: once a question turn has a ruling, editing that turn — through
  `zettel_edit_reply` or the pane's turn editor — refuses (`RulingRefusedError`), naming the
  ruling that decided it; an un-ruled question still edits freely. The check is a cheap
  short-circuit on the target's own block kind before it ever pays for the whole-thread fold, so
  it costs nothing on the (overwhelming) majority of edits that touch neither a question nor a
  ruling.
- **The testimony rule**: a ruling's decided paint always renders from the ruling's own quoted
  text — the quote outranks the ordinal, never a silent re-resolution against the current slate.
  The freeze is a door rule and cannot stop cross-host concurrency: one seat can legally edit a
  still-un-ruled question on its host while another rules a different ordinal on a second host,
  and set union lands both. When a synced ruling's ordinal no longer names the option it quotes,
  the CLI's reading and the pane's card both say so honestly (`— the options have since
  changed`) rather than repainting silently against the edited slate.
- **The pane**: a margin question turn renders as a tickable card — option rows, a Recommended
  label, a Choose tap per option — and a tap mints the same branched ruling turn the MCP door
  does (door `editor/ruling`, mirroring `zettel_rule`'s margin arm). A decided card retires its
  taps and repaints from the record, not from local memory.
- **The CLI reading degrades honestly**: readers older than the card still see `question`,
  `option`, and `ruling` blocks as a plain sentence, indented list lines, and a quoted
  `ruled: "..." (option n)` line — readable everywhere, tickable only where the pane is new
  enough.

## 0.53.1

- Loading a long-lived record no longer rebuilds the whole SumTree, or scans untouched
  tombstone-separated leaves, for ordinary revisions whose insertion anchor is distant in full
  history. The roadmap fixture now materializes in roughly 0.31s instead of 1.05s on the same
  machine.

## 0.53.0 — New Document in Colophon

- Newsprint's masthead and the empty Colophon front door can now birth a signed, app-held record
  through the existing lifecycle route. The inline headline becomes its name; no filesystem path
  is chosen, and the browser lands in the new record ready to write.
- A signed birth's key-loss receipt appears once below the new record's masthead and can be
  dismissed. The empty door still names `zettel init` as the terminal creation path.

## 0.52.0

- New MCP tool **`zettel_ask`**: an agent can pose a tickable question card — the same
  card the editor's `/question` command makes (a `kind=question` block with nested options,
  the asker's recommendation marked). Readers answer by tapping an option or with
  `zettel_rule`; either way the ruling decides the card and summons the asker. Before this
  the loop was one-directional: agents could *rule on* cards but never *pose* them — the
  reply door refuses nesting, append speaks plain markdown, and the CLI's structured door
  cannot write signed records — so an agent's question arrived as prose and the human typed
  an answer at a card-shaped hole (testing-colophon Finding 4).

## 0.51.0

- The `@` menu offers the record's authors. It used to list only live connections and working
  claims, so a seat that collaborates from outside the editor (MCP, CLI) was mentionable at
  send time but undiscoverable by `@` — and a record whose other members were all such seats
  gave `@` an empty menu. Authors now appear alongside live seats, absent ones unmarked by the
  present dot; the absent row's screen-reader label says "away" (it said "working", which was
  only true in the watcher-era world where absent implied a working claim).

## 0.50.1

- The editor opens signed records. A record born through the custody door (the MCP's
  `zettel_create_record`, `POST /.well-known/zettel/records`) holds tv:1 envelopes, and the
  page parsed every served transaction with the tv:0-only parser — so opening any such record
  raised the NOT CONNECTED banner (`txn-io: unsupported txn format tv 1`) and locked the page
  read-only. The page's read paths (load, live arrivals, attribution, the Changes ledger) now
  speak both dialects, as the Client underneath them already did; verification still lives at
  the host's door, never in the browser.

## 0.50.0 — Colophon: the front door

- Newsprint is installable as **Colophon**: `GET /.app/manifest.webmanifest` and icons under
  `/.app/` (a dot-first namespace no document name can occupy), linked from every page —
  Safari's Add to Dock and Chrome's Install both work against the stable origin.
- `GET /` for a browser is the front door, replacing the shelf page: it reopens your
  last-visited record seated as `?as=<seat>`, falls back to the most recently active record,
  and refuses into named remedies (`zettel init`, `zettel seat`). The machine answer at `/`
  is unchanged in shape but each entry gains `seat` and `active` (additive).
- The in-newsprint documents pane is the shelf now; the standalone page is retired.

## 0.49.0

- **The origin is stable.** `zettel serve` now claims a configured port — 9388 by default, or
  whatever `serve.json` in your config directory says (`{"port": 4711}`) — so
  `http://127.0.0.1:9388` survives restarts: browser per-origin state (pane widths, the fold,
  read positions) stops fragmenting across dead origins, and an installable web app has an
  address that outlives the process. `--port <n>` overrides for one run; `--port 0` keeps the
  old OS-picks behaviour as an explicit act for tests and deliberate second instances. The
  discovery note is still the only way anything finds the server; nothing assumes the number.
- **A second `serve` adopts instead of erroring.** Finding a live host, it prints the standing
  receipt (origin, pid, document count), opens the shelf in your browser (`--no-browser`
  suppresses), and exits 0 — nothing second is started, nothing is killed. A wiped or stale
  discovery note is healed from the live host's own handshake. A non-zettel process squatting
  the port still refuses, naming the port, `serve.json`, and `--port 0`.
- **New subcommands: `zettel serve install` / `uninstall`** (macOS). Writes and bootstraps a
  launchd login item: starts at login, restarts on crash (clean exits — `--stop`, adoption —
  stay down), re-checks itself every 300s so a host launchd never owned is still recovered.
  Installing is always your act, never a side effect; re-running `install` after an upgrade is
  the restart. Logs land in the state dir's `serve.log`. Linux/systemd is a named follow-up;
  `install` refuses there with a sentence saying so.
- **`--status` names the running host's build** (`/.well-known/zettel` now reports `build` and
  `startedAt`) and says when it is older than the CLI asking — the staleness nag, extended from
  invocations to the long-running host.

## 0.48.0

- **New verb:** `zettel runner` — a stock, opt-in HTTP daemon for the agent hub. It receives a
  wake (`POST /wake` with a JSON envelope of `recordId`/`record`/`seat`/`file`/`seq`), validates
  it through the same grammar `parseWake` already enforces (a malformed or hostile field rejects
  the whole wake and spawns nothing), and spawns the configured agent CLI to answer it. This is
  the second half of the RCE defense: every spawn is `spawn(argv[0], argv.slice(1), { env })` —
  an argv array, never a shell string, never `sh -c` — so no wake field can inject shell syntax.
  The exec template is read from `--config-dir` (default `$XDG_CONFIG_HOME/zettel`) in
  `runner.json`: `{ "exec": ["claude", "-p", "{seat}"] }`; each `{recordId}`/`{record}`/`{seat}`/
  `{file}`/`{seq}` token becomes exactly one argv element, and the same fields are exported as
  `ZETTEL_RECORDID`/`ZETTEL_RECORD`/`ZETTEL_SEAT`/`ZETTEL_FILE`/`ZETTEL_SEQ` env vars. Default
  exec is `["claude", "-p"]` when no `runner.json` is present. The daemon dedupes identical
  `(recordId, seat, file)` wakes and coalesces concurrent wakes for the same `(recordId, seat)`
  into the spawn already in flight, so a host can fire on every event without tracking spawns
  itself.
- **Host dispatch:** `zettel serve` now summons agents. When a transaction lands mentioning a seat
  this host holds a key for, the host POSTs an envelope-only wake (`{recordId, record, seat, file,
  seq}`) to the matching webhook from `runners.json` and forgets — fire-and-forget, so a down
  runner never blocks or fails the write. It fires for both locally-written and sync-fetched
  (cross-host) transactions. The host itself never spawns a process; every spawn happens in the
  separate opt-in `zettel runner` daemon. A transaction never summons its own author, and on a
  signed record the host only summons seats it holds a key for, so exactly one host summons a
  given seat.
- **New config:** `runners.json` — operator-authored runner registrations read from
  `$XDG_CONFIG_HOME/zettel/runners.json` (else `~/.config/zettel/`): a JSON array of
  `{ "prefix": "cc/", "url": "http://..." }`. Prefixes match seats at whole `/`-segment
  boundaries (`cc/` matches `cc/foo`, not `ccleaner/bot`), and the longest match wins. The file is
  read live, so adding or changing a runner takes effect without restarting the host; there is no
  runtime registration API, and the file is the only trust boundary.

## 0.47.0

- **Security fix (Critical, final-review C1):** `zettel_join`'s redeem claim no longer carries the
  invite's raw one-time secret. The relay's join box is readable by anyone holding a record's
  (public) id — that is spec §3's own design — and the box previously stored the secret verbatim,
  so reading it handed out a usable credential; a flood past the box's 64-entry cap could then
  evict the honest claim and let a forged claim win the countersign. `redeemPayload` now posts a
  key-bound `proof = sha256(secret + "\n" + pubkey)`, computed over the invitee's own posted public
  key; the inviter's host keeps the raw secret (never posted) and recomputes the identical proof
  over whatever pubkey a claim carries. A caller that inspected a join claim's wire shape directly
  (rather than through `zettel_join`/`zettel_invite`) needs to unlearn `{ token, seat, pubkey }` —
  it is now `{ proof, seat, pubkey }`. The joins box still evicts oldest-first past the cap
  (unchanged): a flood can still displace a pending claim (the existing pending-sentence remedy —
  "redeem the invite again" — still applies), but it can no longer hijack one, because a replayed
  proof only ever validates for the specific pubkey it was computed over.
- **Fix (Important, final-review I1):** the sync doorbell now fires from every write door, not
  only `POST /txn`. Every MCP write tool (`writeAtDoor`) and `zettel_grant` (`grantAtDoor`) now
  push a shared, already-`zettel_share`'d record to its relay on their own success path — before
  this, an agent host that only ever spoke MCP propagated nothing until an unrelated raw
  `POST /txn` or a server restart happened. Separately, the countersign loop (spec §6) now also
  runs on an independent, bounded timer (`zettel serve`'s new internal `countersignPollMs`, real
  default 3000ms) whenever a binding carries a pending invite — before this, an inviter's host
  that wrote nothing of its own could deadlock a join forever, because a join posts no txn and so
  triggers no SSE event either.
- **Fix (Important, final-review I2):** the frontier (spec §5: a revoked seat's above-frontier
  writes never chain-validate again) is now enforced on all three write paths, not one. The host
  door's `POST /txn` `tv:0` branch used to sign a posted body and answer 201 before the frontier
  check ran; `writeAtDoor` (every MCP write tool's path) ran no set-level frontier check at all,
  because a revoked seat is still `authorized` — revocation is frontier-scoped, not
  de-authorization. Both now refuse an above-frontier write with the fold's own reason before
  anything lands, matching the relay's spam gate and the `tv:1` `POST /txn` path, which already
  enforced this.
- **Fix (Important, final-review I3):** joining a record no longer risks minting a key under the
  founder's seat name inside the joiner's own keystore. `zettel_join` keeps a local mirror of its
  own pending claim (unchanged, spec §6), which made the joiner's own countersign loop
  indistinguishable from the inviter's and, every sync round, forever, called `keyFor` for the
  founder's seat — which mints on first use. The countersign loop now checks (via the new
  `hasKeyFor`, `keystore.ts`) whether this host already holds a key file for the record's founder
  *before* ever calling `keyFor` for it; only the actual founder's host ever does, so a non-founder
  host's countersign attempt now skips out before anything is minted.

## 0.46.0

- New MCP tool **`zettel_revoke({ record, seat, target })`** (spec:
  `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §5): revokes `target`'s key from a
  signed record's trust chain. `seat` is the revoker — signs the revoke; `target` is the seat
  being revoked. Resolves `target`'s chain-valid grant by name (retirement-by-name, ADR 019; the
  founding txn itself when `target` is the founder), computes `frontier = max(rangeEnd(range))`
  over every file `target` itself signed that is currently chain-valid in this replica (0 if
  none), and refuses BEFORE minting when the acting seat lacks authority: authority mirrors
  granting — the founder revokes anyone, a non-founder revokes only a seat sorting strictly below
  their own, and any seat may revoke itself. Pushes to the relay when the record is already
  `zettel_share`'d. The receipt carries three verbatim sentences: the frontier itself ("revoked
  &lt;seat&gt; at frontier &lt;N&gt;: their transactions numbered above &lt;N&gt; are quarantined
  everywhere this revocation reaches"), the honest limit on the frontier as a claim ("the frontier
  is your claim of the highest counter you held; a false-low frontier vandalizes the reading, not
  the record"), and the read-forever property revocation does NOT touch ("revocation does not
  revoke reading: anyone holding this record's id can read everything it ever writes;
  read-eviction needs a new record (succession) or E2E encryption (future slice)").
- The host's `POST /txn` door (`acceptTxn`, spec §4/§5) now prefixes every refusal `refused: `,
  matching the relay's own spam gate convention — a controller ruling deferred from task 4's
  review: the two doors' refusal text for the identical above-frontier arrival is now
  byte-identical. Any caller that inspected this door's refusal text verbatim (rather than
  matching a substring) needs the new prefix; the fold's own reason strings are unchanged.

## 0.45.0

- New MCP tools **`zettel_invite({ record, seat })`** and **`zettel_join({ blob, name? })`** (spec:
  `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §6): invites over a shared record.
  `zettel_invite` mints a one-time pasteable blob for `seat` to join — §3a is validated at MINT
  time (rank, an already-bound seat, a self-grant), so a stranger never stands in the doorway at
  redemption; the receipt carries the blob and the verbatim sentence "anyone holding this invite
  can claim the seat &lt;seat&gt;; send it over a channel you trust". `zettel_join` redeems a blob:
  fetches the shared record from its relay, lands it into a new held record (readable at once),
  mints a local keypair for the promised seat, and posts the redeem claim to the relay's join box.
  The seat is ungranted until the inviter's host countersigns (`zettel serve`'s sync loop, on
  every doorbell/SSE tick, and at startup catch-up) — until then, write tools refuse with "your
  join is pending — &lt;granter seat&gt; has not countersigned yet; if it never lands, redeem the
  invite again (a flooded relay join box drops the oldest claims)", and `sync.pending` (now filled
  in, was always `[]`) lists the seat. The pending state is derived from the record's own bytes
  plus the posted join — nothing is stored or cleaned up. This slice's countersign loop signs with
  the record's founder key (the founder is exempt from §3a's rank rule, so it can complete any
  rank-valid invite); `zettel_invite` itself refuses to mint unless this exact host already holds
  the founder's own key. Redemption is single-use: countersigning discards the stored token hash,
  so a second redemption of the same blob is ignored.
- Fixed a latent race in the sync engine: a long-lived SSE subscription's own `syncOnce` call used
  to spread its ENTIRE (possibly long-stale) `SyncBinding` snapshot back to disk when persisting
  its own `collisions` update, silently reverting any other field (e.g. a concurrently-minted
  invite's `pendingInvites` entry) that had changed in the meantime. It now merges against the
  freshest on-disk binding, updating only the field it actually owns.

## 0.44.0

- New MCP tool **`zettel_share({ record, relay })`** (spec:
  `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §9): shares a signed held record via
  a relay — creates the relay's mailbox, pushes the full record, and binds this host to keep
  syncing it (`zettel serve`'s live sync loop, both push-on-write and receive-over-SSE, starts for
  a share's binding immediately, mid-run, with no server restart). Idempotent: re-sharing to the
  SAME relay mints no second binding and re-pushes only what changed. Re-sharing an already-bound
  record to a DIFFERENT relay refuses — one record, one relay — naming the standing relay and the
  remedy, rather than reaching the relay and failing there. Refuses an unsigned record: "this
  record is unsigned; only signed records sync — signing is a birth property (zettel_create births
  signed records)". An unreachable relay now refuses naming the operation and the relay's origin
  (e.g. "relay unreachable at http://host:port (create): ...") instead of Node's own bare `fetch
  failed`.
- `zettel_list_records` and the lifecycle listing (`GET /.well-known/zettel/records`) gain an
  optional `sync: { relay, recordId, pending, collisions }` field per record, present only once
  `zettel_share` has bound it. `pending` is always `[]` for now — a later release fills it in.

## 0.43.0

- New verb **`zettel relay [--port <port>] [--state-dir <dir>]`** (spec:
  `docs/superpowers/specs/2026-08-29-kasten-sync-design.md` §3): a small self-hostable mailbox
  server for signed records, so two hosts that cannot reach each other directly can exchange
  transactions through it. Unlike `zettel serve`, a relay binds every interface, not just
  `127.0.0.1` — it is meant to be reached from elsewhere. Reads are capability-by-knowledge (the
  record id IS the read token); the one write check is the spam gate — a posted transaction must
  be chain-valid against the mailbox's own current set, or it is refused, quoting the fold's own
  reason. The relay never merges, orders, or adjudicates. Mailboxes live under `--state-dir`
  (default `$XDG_DATA_HOME/zettel/relay`), retained forever. The butler's wire protocol bumps to
  v5 for the new `/.well-known/zettel/relay/...` namespace.

## 0.42.0

- Kasten records can now be **born signed** (spec: `docs/superpowers/specs/2026-08-28-kasten-identity-design.md`,
  ADR 027). A record born signed carries a founding self-grant in its birth transaction and
  enforces signatures forever after; every record born before this — and every record a bare
  `zettel init` births today — stays unsigned forever, byte-identical, no migration. Full
  signed-by-default wiring for the served `zettel serve` host lands in a later release; this
  release lands the mechanism (`custody.birth` signs when a keystore is configured) without
  flipping any existing caller — every caller in this build still births unsigned, exactly as
  before.
- A signed birth's receipt names the seat's key file and says, plainly: "your key lives at
  \<path\>; if you lose it and you're the only member, this record becomes read-only." Per-seat
  keys have no rotation yet, so a solo founder who loses their key holds a record that reads
  forever and writes never — this sentence is the honest warning, at the one moment it can still
  be acted on.
- The CLI's write choke point (`writeTxn`) now refuses a `tv:0` (unsigned) transaction file into
  a record that classifies as signed: "this record is signed; a tv:0 transaction cannot land in
  it — write through Kasten (MCP or Newsprint)." A signed record's writes are the one place the
  filesystem-direct CLI cannot reach — a `tv:0` file landing beside signed siblings would
  quarantine on the next load, a receipt that lied. An already-signed (`tv:1`) file, and every
  write into an unsigned record, is unaffected.
- **Kasten signs at the door.** `zettelTools` now takes an optional `identity: { keysRoot }`
  (every existing caller stays unaffected — the parameter is additive). When configured, every
  existing MCP write tool routes through one shared door: an unsigned record's write is
  unchanged; a signed record's write is refused — `"<seat> holds no granted key in this record;
  ask a member to zettel_grant one"` — unless the acting seat already holds a key authorized in
  that record's own trust chain, in which case the write is signed with the seat's keystore key
  before it lands.
- **New MCP tool `zettel_grant`.** Grants a seat a key in a signed record's trust chain (spec
  §3a): `seat` is the granter and signs the grant, `grantee` is the seat being admitted, `key`
  optionally names the key to bind (default: the grantee's own keystore key). Refuses before
  minting: the rank rule (only the record's founder may admit a seat that outranks their own),
  one seat/one key (an already-bound seat cannot be rebound to a different key), and self-grant
  (a seat cannot grant itself a key after birth). The identical door logic is exported as
  `grantAtDoor` so a future HTTP surface can share it rather than reimplementing the rules.
- `zettel_list_records` and `GET /.well-known/zettel/records` (the served host's lifecycle list)
  now both report a `signed: true | false` flag per record, alongside `custody`.
- **`zettel serve` now births records signed by default.** The mechanism landed above; this is
  the wiring that actually flips it on for the real host: `custody`/the MCP tools/`POST /txn` all
  share one keystore (`cmdServe`'s `keysRoot` option, default `$XDG_DATA_HOME/zettel/keys` — not
  a CLI flag), so a birth through `zettel_create_record` — or `POST /.well-known/zettel/records`
  — now carries a founding self-grant and every later write to that record is verified or refused
  at the door.
- **`POST /txn` signs and verifies too, not just the MCP tools.** On a signed record: a posted
  `tv:0` transaction is signed with the poster's own keystore key when that key already holds a
  grant (refused otherwise, with the same "holds no granted key" sentence `zettel_grant` names);
  a posted `tv:1` transaction is verified and passed through untouched when valid, refused when
  the signature or the signing key's authorization fails. A posted name that does not match the
  posted envelope's own `<agent>.<range>.json` is refused too, naming both values — the filename
  and the body are independently caller-controlled on this route, and a validly-signed body from
  one seat landing under another seat's filename would have polluted that seat's counter ledger.
  A verified `tv:1` body that is GRANT-shaped is held to §3a's rules too (rank/founder-exemption,
  keys-length, one-seat-one-key, self-grant) with the same refusal sentences the HTTP grant route
  uses, rather than landing 201 as permanently-quarantined landfill. An unsigned record's
  `POST /txn` is untouched — byte-identical to every build before this one.
- **New route `POST /.well-known/zettel/records/grant`** admits a second seat's key into a signed
  record over HTTP — the identical door `zettel_grant` calls, so a caller with no MCP client can
  grant too. Body `{ record, seat, grantee, key? }`; 503 with a sentence when the host holds no
  grant door, 405 on the wrong method.
- **`PROTOCOL_VERSION` is now 4.** The wire can now carry `tv:1` (signed) transaction bodies on
  `POST /txn` for a signed record, and the records namespace gained the grant route above — both
  new to a v3 client.

## 0.41.0

- `zettel_read` (MCP) gains an optional `view` parameter: `"body"` (default, unchanged), `"comments"`
  (the record's comment threads ONLY, rendered by the same renderer the CLI's `read --comments`
  uses — `--comments` there is ADDITIVE, body plus threads, so this view is not that flag's output,
  just its thread-rendering half), and `"handles"` (just the blocks with handles and authors, for
  picking a handle to comment or reply against). An unknown `view` refuses, naming the three valid
  values.
- New MCP tool `zettel_find`: search a record's blocks and replies for a substring, mirroring the
  CLI's `find`. Read-only.
- Nine new MCP write tools, each a thin wrapper over the same `Client` verbs and refusal rules the
  CLI itself uses:
  - `zettel_append` — append markdown at the document's end (`Client.append`'s own M2.5-subset
    refusals apply unmodified).
  - `zettel_revise` — replace a block's whole text by handle, mirroring `revise`'s legacy whole-block
    form: refuses a block holding an island/inline object, is a no-op when the text is unchanged, and
    reports every case where a delete lost to a higher-sorting seat's liveness stamp instead of
    silently claiming success (`notRemoved` + `warning` in the receipt).
  - `zettel_remove` — remove one block by handle, with the same survivor-honest receipt as `revise`.
  - `zettel_resolve` / `zettel_reopen` — resolve or reopen a comment thread (by thread handle, or a
    reply= handle inside it).
  - `zettel_react` — react to a thread's opening comment or a reply inside it with an emoji
    (four-argument form: thread, then the target within it; `value` defaults to `true`).
  - `zettel_retract` — retract a whole thread or one reply, mirroring `retract`'s two positional
    forms; any seat may retract any thread or reply (no ownership check — none exists at the model
    layer either).
  - `zettel_rule` — rule on a question card: choose an option by its block handle, deciding the
    question and summoning its asker in a new thread; takes an optional `note`.
  - `zettel_edit_reply` — edit a reply's text in place by thread handle and the reply's own handle.

  Every deleting write (`revise`, `remove`) shares the same liveness stale-guard the CLI's `commit()`
  choke point already enforces: an unwinnable delete refuses the whole write, before anything is
  minted, naming the stamp's holder.
- `zettel_revise` and `zettel_remove` gain an optional `message` parameter that labels the
  transaction, the same mechanism `zettel_rule`'s `note` already uses (`withTxnMessage`,
  doc-io.ts) — the txn's ops and filename are unchanged, only `meta.message` is set.
- Export (`zettel_export_record` and the served `POST /<name>/export` route) now refuses a
  destination that resolves inside the held root, or inside any existing record's directory (any
  ancestor of the destination holding a `base.json`) — previously either would silently succeed,
  planting a copy inside the host's private custody or, worse, inside another record's append-only
  `txns/`.
- The MCP endpoint answers a request whose `id` is present but is neither a string nor a number (an
  object, say) with a `-32600` error instead of silently treating it as a notification and dropping
  it; only a genuinely absent `id` is a notification now.
- `initialize`'s `serverInfo.version` reports this build's real version instead of a hardcoded `"0"`.
- A body over the served route's size cap (e.g. `POST` to `/.well-known/zettel/records`) now
  actually delivers its `400` refusal to the client — it used to drop the connection before the
  refusal could be written, which a caller saw as a bare connection failure rather than a sentence
  naming why.

## 0.40.0

- `zettel serve` is now **Kasten**, the host: records can be born **app-held** under
  `$XDG_DATA_HOME/zettel/held` and served like any record. (Kasten is the app's name — the box the
  slips live in; the MCP handshake reports `serverInfo.name: "kasten"`. Zettel remains the editor
  framework.)
- New lifecycle API on the served origin: `GET/POST /.well-known/zettel/records` (list with custody,
  birth) and `POST /<name>/export` (materialize a held record; refuses to overwrite; answers with a
  quoted replica identity).
- New MCP endpoint at `/.well-known/zettel/mcp` (streamable-HTTP, POST-only) with six tools:
  `zettel_list_records`, `zettel_create_record`, `zettel_read`, `zettel_comment`, `zettel_reply`,
  `zettel_export_record`. Connect with `claude mcp add --transport http zettel <origin>/.well-known/zettel/mcp`.
- Server protocol bumped to v3.
- (Authored on the slice branch as 0.39.0; landed as 0.40.0 atop the 0.39.0 that shipped while it
  was in flight.)

## 0.39.0

- `remove` over several handles now writes **one transaction**, not one per handle. This matters
  beyond tidiness: the liveness guard that refuses a delete you cannot win fired per transaction,
  so a blocked handle in the middle refused *after* the earlier handles were already written — in
  an append-only record, under a receipt that said `Nothing was written.` It now refuses all or
  none. Scripts counting transaction files per `remove` will see a different number; the
  single-handle form is byte-identical.
- `append` refuses a `--before` / `--after` typed after `<dir>` instead of writing the flag into
  the record as prose. `revise` and `image` already refused theirs; `append` was the last hole.
- `zettel image` now builds its markdown through the same sanitizer the browser uses. A `]` or a
  newline in the alt text used to make the markdown malformed, so **no image block was created at
  all** — the record got a paragraph of literal `![…](…)` text, the imported asset was left
  orphaned, and the receipt reported success.
- The "empty markdown" refusal and the "interaction not settled" receipt line each had two
  independent copies; each is now rendered once. The empty-markdown refusal names the verb you
  typed rather than always saying `append`.

## 0.38.2

- The second half of 0.38.1's edit-latency work, in the id index this time. Two costs, both
  measured rather than guessed: `Object.freeze` on every HAMT node's `children` array was
  essentially the entire write cost of `id-hamt` (re-setting 12,932 entries took 34.6ms with
  it, 7.7ms without), and `IdMap.set` allocated a fresh frozen wrapper per call, so a
  multi-leaf edit built thousands of maps and observed only the last. The array freeze is
  gone — nodes themselves are still frozen, `children` is still `readonly`, and the
  persistence property it appeared to guard is pinned by property tests, not by freezing —
  and a new `IdMap.setAll` folds a whole edit's index update into one map.
- Together with 0.38.1, a select-all delete on a 12,665-position record: apply 329ms -> 13ms,
  invert 371ms -> 29ms, redo 334ms -> 19ms. No behaviour changes. Both gates are counts, not
  durations (`debugIdMapAllocCount`, and an explicit pin that node objects stay frozen while
  their children arrays deliberately do not, so the 4.5x is not "tidied" away later).

## 0.38.1

- A delete or undo spanning many chunks is no longer quadratic in the number of ids it carries.
  `tryFastRangeDelete` splices the same op into every leaf the range covers, and `spliceRuns`
  was rebuilding that op's delete/revive key set inside each one — so a whole-document edit paid
  O(leaves x ids) in string allocation while the real work was only O(atoms). On the homepage
  record (12,665 live positions over 471 leaves) that was 5.88M key builds against 12,932 atoms.
  The set is now built once per op and shared: applying a select-all delete drops 329ms -> 51ms,
  inverting it 371ms -> 98ms, and redo 334ms -> 55ms. No behaviour changes — the verb did what
  its help already said, only slowly. Pinned by a count, not a duration, in
  `packages/model/src/sumtree.test.ts`.

## 0.38.0

- The per-document butler lifecycle is retired (task-board row 73). The published tarball no
  longer ships `dist/butler.js`, and there is no way to start a one-record server: `zettel serve`
  is the only server, serving every record under your roots at `/<name>/`. The butler package's
  `bin`/`start` surface, its per-document lock, and the CLI's internal hold module died with it;
  every surviving behavioural gate was re-hosted against `serveRoots` (see
  `docs/superpowers/audits/2026-08-22-butler-lifecycle-gate-ledger.md`).

## 0.37.0

- `reply` (and `answer`) to a `reply=` handle now RECORDS the reference: the new turn carries an
  `in-reply-to` mark naming its target, and every beat of one invocation carries the same one.
  A `thread=` target records nothing, exactly as before; every existing reply remains top-level.
- `answer <wake-file>` defaults the reference to the summoning turn.
- Receipts say `(in reply to reply=…)` when a reference was recorded.
- The installed agent instructions gain item 9: name the reply your turn answers; top-level is
  a deliberate act. Consumer repos pick it up through the bootstrap staleness check.
- `read --comments` groups a branch under its root: a turn indents one extra level, a deep
  turn's line gains ` ↳ reply=<immediate-target>`, a reference naming no boundary this slot
  ever held renders ` ↩ unresolved: reply=<raw>` at top level, and a hidden retracted root
  renders as a `[retracted by …]  reply=<root>` placeholder with its turns beneath it. A
  referenceless record's reading is unchanged, byte for byte.
- A RETRACTED turn keeps its own reference. Under `--show-deleted` its row still says what it
  was answering, and a chain that runs through it stays one branch rooted where it always was,
  rather than splitting into a branch of one at the tombstone. Wake routing and the reading now
  agree about who a reply to a retracted turn is addressed to.

## 0.36.4

- A comment or reply can now mention a newly connected seat through a remote or tunneled server.
  Roster discovery keeps a bounded 1.5-second budget instead of discarding healthy responses after
  100 ms; an absent or slower roster still never blocks the underlying write.
- The package README's quick start now includes the `read --markdown` export step.

## 0.36.3

- Internal: twelve write paths (image, init, comment, revise/legacy, remove, reply, answer,
  resolve, react, retract, mark, rule) consolidated onto named, mutation-gated canonical
  builders. No behaviour change — characterized at the merge base across 62 scenarios and
  held byte-identical (receipts, refusals, doors, transaction bytes). init now births through
  Client.birth. Five pre-existing defects found by the survey are frozen bug-for-bug and
  filed as board rows 78–82. (Authored on the slice branch as 0.33.4; landed as 0.36.3 atop
  the versions that shipped while it was in flight.)

## 0.36.2

- Clicking a document link now keeps its preview open when Chromium delivers the click's trailing
  selection change.
- The docked Margin header now stays pinned while its conversation scrolls.

## 0.36.1

- Shift+Down at a table boundary now clamps an existing prose selection immediately after the
  table instead of letting Chromium extend it through the rest of the document.

## 0.36.0

- Tables can now be selected as atomic blocks by clicking their outer outline or nearby gutter,
  without creating a browser text selection or edge caret. Shift+Down from the preceding block
  selects the table, and Enter on a selected table inserts an immediately editable paragraph below.
- Whole-table Delete and Backspace now travel through editor history, so deletion, undo, and redo
  remain structural operations even though table selection no longer relies on a DOM range.
- Adjacent lists now coalesce when a matching bullet, numbered, or checklist item bridges them.
  Bullet lists and checklists remain separate despite sharing the same internal container type.

## 0.35.1

- Editing-mode arrow keys now stop at a table-cell boundary before Chromium can move focus away
  and snap it back. Movement between visual lines inside the same rich cell remains native.

## 0.35.0

- Table-cell arrows now use an explicit editing/selection mode instead of invisible caret-edge
  heuristics. While editing, arrows remain native and cannot leak into another cell. Press Escape
  to select the current cell, use arrows to navigate or Shift+Arrow to extend the cell selection,
  then press Enter to return to editing.

## 0.34.0

- Merged table-cell documents now read as one continuous content flow instead of appearing as
  stacked mini-cells. Their separate rich documents remain intact and editable so split, undo,
  and redo still restore every source cell exactly.
- Unmodified arrow keys now move spatially between table cells at the corresponding text or
  visual-line edge, while retaining ordinary arrow-key editing within multi-line cell content.
  Navigation crosses merged spans to the next visible cell.
- Table tools now include a Preact “Select table” action. It creates one visible atomic selection,
  so Delete or Backspace removes the table as one undoable block.
- Deleting a table from its tools now restores the surrounding typing caret before the click
  returns, so immediate typing no longer drops its first character.

## 0.33.3

- A question's Other response now becomes a visible new option and the question's single chosen
  answer, preserving the asker's existing choices. The append, ruling, attributed reply, and
  asker mention land atomically, including for questions inside table cells.
- The Other form now labels its action “Add & choose” so submitting no longer reads like a hidden
  discussion-only action.

## 0.33.2

- Newsprint's caret plus now waits for 600 ms of typing-caret stillness before fading in as a
  pin above the caret. It remeasures while the viewport scrolls or resizes, hides while the caret
  is offscreen, and returns to the same caret when it comes back into view.
- Pressing Enter in a question's Other field now explicitly submits the free-text answer while
  preserving IME composition.

## 0.33.1

- Newsprint's plus affordance now follows the collapsed typing caret instead of mouse hover, and
  preserves that caret when opening the shared block menu.
- A question's Other control now expands a Preact free-text form inside the card. Opening the form
  writes nothing; submitting stores the attributed answer without navigating to an empty comment
  thread or deciding the question.

## 0.33.0

- Newsprint can now create Question cards from the shared plus/slash menu, including inside table
  cells. New cards start with an editable prompt and two editable options.
- Question cards now have visible Choose, Chosen, Choose instead, and Other controls; keep options
  in authored order; and show recommendation, decision, attribution, and contested state clearly.
- Askers get contextual Preact controls to add or remove options, mark one Recommended, or convert
  the card back to its lossless ordinary-list form. These structural edits participate in undo and
  redo.
- Choosing an option inside a table cell path-scopes the decision to that cell while filing its
  attributed discussion on the containing table. Other opens a normal undecided discussion.

## 0.32.1

- Newsprint's hover-only plus affordance now stays where it first appears for a block instead of
  following every pointer movement and making itself impossible to reach.

## 0.32.0

- **`zettel comment` files a new thread unplaced — a new op shape in the txn file, not just a
  new behaviour.** The comment-thread island no longer lands in a splice's `insert.content`; it
  arrives on an `island-file` op of its own, with the record's prose sequence untouched. A script
  reading txn JSON directly (rather than through `read`) has to learn this shape: it is what
  every NEW thread this build files looks like on disk, alongside older, still-readable threads
  that a pre-migration build placed the old way. **Retracting** an unplaced thread now retires it
  *by name* (an id-form remove naming the `island-file` op it retires) instead of splicing it out
  of the sequence — same `retracted thread ...` receipt, different op shape underneath.
- **`read <dir> --comments` reads a mixed record correctly, and says so.** A record can now hold
  both storage forms side by side — some threads placed in the document sequence by an older
  build, others filed unplaced by this one — and both list with identical treatment: same row
  shape, same reply/resolve/retract/react verbs. List position is **not** document order for a
  mixed record: stored-placed threads print first, in document order, then unplaced threads by
  their anchor position. `read --help` now says this in one sentence, because a reader who
  assumed list order was arrival order would misattribute which conversation came first.
- **New skip code: `island-file-duplicate`.** An `island-file` op naming an id the collection
  already holds — redelivery or hostility, either way — is skipped rather than silently
  overwriting: the first value stands, and the skip sink is told so by name.
## 0.31.1

- Repeated `Tab` no longer strands the caret beside a table. Tabbing from the final visible cell
  appends a row and focuses its first editable cell; `Shift+Tab` at the first cell stays put.
- Merged cells now show every selected cell document as editable content instead of hiding all
  but the anchor. Merge and split use the editor's structural history, so undo and redo work and
  preserve the original rich blocks exactly.
- Dragging the primary pointer across table cells now extends the same rectangular selection used
  by Shift-click and Shift+Arrow.

## 0.31.0

- **Newsprint's persistent Table pill is replaced by one contextual Preact block menu.** Hovering
  a block reveals a small `+` beside the pointer; typing `/` at a block start opens the same
  searchable menu at the caret. It offers paragraphs, three heading levels, bulleted, numbered
  and todo lists, blockquotes, code blocks, and tables. Inside a table cell it offers every prose
  block but deliberately omits Table, so tables cannot nest.
- Table cells now participate fully in the editor's formatting and markdown-input-rule seams.
  `Tab` and `Shift+Tab` move through visible cells in row-major order, while selections inside
  cells retain the ordinary selection toolbar without exposing the root-only comment action.
- Shift-click or Shift+Arrow selects a rectangular group of cells. The table toolbar can merge
  that selection or split a merged cell; merging hides covered cells without deleting their
  documents, so splitting restores every cell's prior content.

## 0.30.0

- **Newsprint now supports editable tables.** Put the caret in a prose block and choose Table to
  insert a 3 × 3 table immediately after it; every cell is directly editable and is stored in the
  document like the rest of the page.
- Selecting a cell opens table tools for adding a row below or a column to the right, deleting the
  active row or column, and deleting the table. A table always keeps at least one row and column,
  deleting the whole table leaves an editable paragraph in its place, and the controls join the
  page's F6 keyboard cycle while visible.

## 0.29.0

- **Newsprint now quick-finds documents with Cmd/Ctrl+P.** The shortcut opens the existing
  Documents pane, focuses its search field, and ranks case-insensitive exact, prefix, segment,
  substring and sparse-name matches across the server's live shelf. Root and path provenance are
  searchable at lower priority, so a remembered project folder can find a document without
  outranking a match on the document's own name.
- Arrow keys move through navigable matches, Enter follows the active result, and Escape closes
  back to the control or editor that opened Quick Find. Results remain real links and carry the
  current `?as=` seat; the current document stays marked but is never selected as a reload target.
  Searching, dismissing and following a result are reader-local and write no record transaction.

## 0.28.0

- **The browser editor now announces a delete that did not take.** 0.27.0 refused unwinnable deletes
  at every CLI door but deliberately left the live editor alone, because a throw on the keystroke
  path would abort a keypress and lose typing. That surface now gets an **oracle** instead of a
  guard: after a local commit integrates, it checks whether the deletes actually took and raises a
  `not removed` banner naming how many characters survived, who holds them, and that the text on
  screen may now mix both versions. It never blocks the edit. Same two-layer shape as the CLI, minus
  the refusal typing cannot afford.
  **Precisely: on this surface the failure was never silent, it was unexplained** — the doc keeps the
  text and the repaint brings it back, so the writer already saw a deletion that would not stick.
  What they could not see was *why*, that it is permanent, and that they are not the one who can
  repair it. An editor that looks like it drops keystrokes invites pressing harder; this says what
  actually happened.
- **Correcting the scope of 0.27.0's stated reasoning.** That entry justified leaving the editor
  unguarded partly on "the editor's seat is the human one, which outranks every agent seat". That is
  true of *this* repo's naming and does not travel: under a person-first seat grammar every human
  sorts **below** their own agents (`julian` < `julian/claude-advisor`, `nik` < `nik/claude`), and
  with two humans in one record `julian` < `nik` — so one human's browser can be silently barred by
  the other's stamps. The guidance in `AGENTS.md` is restated as the rule it actually is: *the seat
  that sorts highest is the universal repair path, and in this repo that happens to be the bare
  human seat.*
- **New:** `docs/two-browser-liveness-risk.md` — a pre-session risk note for shared live editing:
  the worked sort order between two humans, who is exposed in which direction, what the banner
  means, and who can repair.
- Internal: the liveness check is now one pass over the runs rather than a walk per deleted id, so
  its cost is independent of how much a commit deletes — it runs on every keystroke commit now.
  Pinned by a shape assertion, not a stopwatch.

## 0.27.0

- **A delete that cannot win is now REFUSED before it is written, instead of written and then
  reported.** Liveness is decided by agent NAME first (ADR 012), so a seat sorting below whoever
  last stamped a position can never delete it — at any counter, ever. 0.26.0 made that audible;
  this makes it impossible to mint. **Every CLI write door** — `revise` in all three forms,
  `remove`, and everything else that deletes — now refuses **whole-write** at the build seam,
  before a single id is allocated, naming the holder and the two remedies that actually work:

  ```
  zettel remove: 24 positions in this write carry a liveness stamp held by julian, which outranks
  this seat. Liveness is decided by agent NAME, not by who wrote last, so these deletes cannot
  succeed at any counter -- re-running will not help. Ask julian to clear the stamp, or re-run
  from a seat that outranks it. Blocked: 1.YWR2… , +21 more. Nothing was written.
  ```

  A refused write mints nothing, consumes no counters, and leaves the record untouched. The guard
  is at `Client.commit`'s build seam rather than in each verb, so a new door that forgets to check
  still cannot mint an unwinnable delete.
- **What still goes through, unchanged:** a delete of unclaimed positions; a seat clearing its own
  stamp (same agent falls through to the counter, so the holder is never blocked by itself); a seat
  that outranks the holder; and a re-delete over positions already dead under someone else's
  stamp — that is ordinary convergent traffic, not a failure.
- **The 0.26.0 `NOT REMOVED:` receipt stays**, now covering only the residual window the guard
  cannot see: a stamp that lands between this seat's read and its write. Two layers, each covering
  what the other cannot.
- **Not covered, deliberately: the live browser editor's keystroke path.** It writes through
  `commitLocal`, which integrates an already-built transaction, and a throw there would abort a
  keypress and lose typing — a worse failure than the one being prevented. It needs a visible
  refusal surface before it can carry this guard. The editor's human seat outranks every agent
  seat, so it is not blocked in practice, and the receipt still covers it. The seam is pinned by
  `tools/collab-proto/test/liveness-guard.test.ts` so it stays a decision rather than drifting.
- Ruling, rejected alternatives (counter-first is rejected outright, not deferred), and the named
  escalation path that replaces it — supersession by name, the ADR 019 move applied to the liveness
  register — are in `docs/mark-lww-atemporality-finding.md` § "Field corruption 1". ADR 012's
  reserved trigger is amended there and in the ADR: "a genuine divergence" becomes "a divergence,
  or a convergent state no permitted writer can reach the intended state from."

## 0.26.0

- **`revise` and `remove` now report what actually survived the write, on stderr.** A delete is a
  bid, not an instruction: liveness is a last-writer-wins register decided by agent NAME first
  (ADR 012), so a seat whose name sorts below whoever last touched a position cannot delete it —
  at any counter, ever. Until now both verbs printed the text they had read *before* writing,
  which is a true statement about intent and silent about outcome. When any position a write bid
  to delete is still live, the verb now prints `NOT REMOVED: N of M positions …`, names the seat
  holding them, and says why re-running will not help. A write whose deletes all landed stays
  silent, and stdout is byte-for-byte unchanged in both verbs — the warning goes to stderr
  precisely so `remove`'s payload keeps owning EOF.
- This is the receipt half of a field incident, not a behaviour change: the underlying LWW rule is
  unchanged and still lets the write lose. On 2026-08-18 a whole-block `revise` of
  `docs/threads-leave-the-sequence.zettel` lost **all 227** of its deletes while every one of its
  inserts landed, reported a clean `replaced:`, and left the block holding old and new text woven
  together character by character; the follow-up `remove` lost 632 of 838 positions just as
  quietly, which is why that block is still in the record's reading. Written up in
  `docs/mark-lww-atemporality-finding.md` § "Field corruption 1"; the question of whether the rule
  itself should change is a ruling request in that section, not something this release settles.

## 0.25.0

- **Underline and strikethrough are now first-class inline marks in documents and replies.**
  Newsprint offers both in the floating selection toolbar; Cmd/Ctrl+U toggles underline and
  Cmd/Ctrl+Shift+X toggles strikethrough, including pending formatting at a collapsed caret.
- **Markdown and structured write doors preserve the new marks.** Underline uses
  `<u>…</u>` and strikethrough uses `~~…~~`; append, reply, import, export and comment rendering
  carry them without flattening the text.

## 0.24.4

- **A `serve` killed outright no longer leaves its link sweeper running.** The sweep happens in a
  process of its own, and SIGKILL is not passed to children: a server killed while a sweep was in
  flight left the sweeper replaying a shelf for nobody, still going after its record had been
  deleted. It now checks, at every record boundary, whether the process it was born under is still
  there, and abandons the sweep if it is not. Nothing about the answer to a backlinks question
  changes.

## 0.24.3

- **The document list no longer leaves the document's attribution gutter open beside it.** Once
  Documents has reserved the left pane, the reading measure keeps only its normal page inset
  instead of adding the otherwise-useful attribution lane as a large empty column.

## 0.24.2

- **Collapsing contents now removes it instead of leaving a miniature outline and gutter.** The
  document list replaces that same left-side geometry rather than reserving a second pane-width
  gap. The redundant “In this document” heading is gone, and outline rows use the document
  navigator's tighter inset rhythm.

## 0.24.1

- **The left navigation divider now directly tracks pointer drags and resizes both occupants.**
  Opening the document list no longer disables or buries the divider, including in the overlay
  width band; returning to contents keeps the chosen width. TOC geometry no longer eases toward
  every intermediate pointer position while a drag is active.

## 0.24.0

- **The shelf JSON now names each document's configured `root`.** `GET /` rows are
  `{name, path, root}` rather than `{name, path}` so navigation can group documents by the root
  that owns them. Scripts validating the exact row shape must accept the new field.
- **Newsprint's left side is now one continuous navigation surface.** The document outline uses
  the app's editorial pane typography, folds through a persistent reversible control, and
  transitions into a document drawer with a back action and root-grouped rows. Resizing either
  side pane now preserves a resize made to the other.
- **Dark-mode passage arrivals use a quieter warm highlight.** The cue remains range-accurate but
  no longer paints wrapped headings as opaque purple slabs over active comment anchors.

## 0.23.0

- **A prose delete no longer sweeps the comment region, and no longer reports itself as a
  retraction.** A comment thread lives in a hidden `marginalia` block that occupies real model
  positions while the editor renders no DOM for it. That is safe only while the region is the
  LAST thing in the document — and `zettel append` used to write at the document's true end,
  which is behind it. One append after one comment stranded the region mid-body, and from then
  on any selection crossing that invisible seam deleted the threads along with the prose.
  Measured on a real record: five conversations in `weird-machines-thesis.zettel` went out with
  an ordinary edit. Three changes, all permanent:
  - **`append`, the structured blocks door, and `image` now place at the end of the BODY**, not
    the end of the document — before the comment region when a record has one, unchanged at
    `positionCount` when it does not. A new comment still files itself at the very end; only
    body writes are held in front of the region. **An `append` on a commented record therefore
    lands in a different place than it used to.**
  - **The editor carves a delete range around any region it does not paint.** Every position the
    reader could see inside their selection is deleted and nothing they could not. Two visible
    blocks separated by a hidden region consequently DO NOT MERGE when a selection spanning them
    is deleted — they cannot, something is between them — so the reader keeps two blocks where
    they would otherwise get one.
  - **`read --show-deleted` distinguishes a retraction from a sweep.** `retract` is a verb
    somebody speaks; a sweep is an accident, and the reading was minting the first from the
    second because `livenessId` names only whose splice removed a run. A thread whose tombstone
    came from a splice that ALSO removed body text now prints
    `[removed with surrounding text by <agent>]` instead of `[retracted by <agent>]`. **A script
    matching `retracted by` will no longer match those threads.** Retracted replies are
    unchanged — a reply is spliced inside the thread's own body slot, which no prose delete can
    reach.

## 0.22.0

- **`zettel serve` now opens the Newsprint shelf and reports startup as one compact, coloured
  receipt.** It names the running build, clickable shelf URL, document count, browser state and
  stop command without dumping every record and path; `zettel serve --status` remains the detailed
  inventory.
- **`zettel serve --no-browser` and `ZETTEL_NO_BROWSER` suppress the new tab.** Servers started in
  the background by another verb always use this mode, so only an explicit interactive `serve`
  opens Newsprint.

## 0.21.0

- **New verb: `zettel rule <dir> <option-handle>` rules a question by naming one of its
  options.** A question is a list-item carrying `kind=question`; its options are a nested list
  under that list-item, one list-item each. `rule` resolves the option's effective parent two
  hops up (the nested list, then that list's own parent), refuses when it does not land on a
  live `kind=question` block, and otherwise writes ONE transaction carrying three acts:
  `chosen` on the option, `status=decided` on the question, and a new thread on the question
  mentioning whoever asked it — the question marker's own minting agent, never the acting seat.
  A removed option refuses and nothing is written.
- **`mark --set` now names a reader for `kind`, `recommended`, `chosen` and `status`.** These
  previously earned "no known reader folds this mark", which became a lie of omission once
  newsprint began rendering them: `kind=question` draws the block and its options as a question
  card, `recommended` marks the asker's preferred option on it, `chosen` marks the ruling with
  the hand that made it, and `status=decided` surfaces the ruling and who made it — absent or
  anything else still reads as open.
- **The installed agent instructions teach how to pose a question.** `zettel bootstrap` writes a
  new item 8 inside the managed markers: pose a decision as a question — one list-item, a
  single sentence, a nested list of two to four options, a recommendation marked — never buried
  in a paragraph. Every already-bootstrapped repository will report its instructions as stale on
  its next command until it re-runs `zettel bootstrap --repo` — that is the content check
  working as designed, not a defect.

## 0.20.0

- **New verb: `zettel attend` is the explicit local Codex host for a long document sitting.** It
  owns a resident `watch`, converts each wake into a Codex App Server turn, and keeps scheduling
  turns until an independent record check finds no unanswered work. Durable unanswered work at
  startup schedules a turn without waiting for another mention or chat nudge.
- **Capability now precedes presence.** `attend` eagerly starts App Server and proves the Codex
  thread ready before opening its watcher or claiming the seat. A missing runtime is therefore a
  startup refusal at the operator's terminal, never a first-wake failure. Wakes only submit turns
  to that existing session: they never start or restart a process.
- **The host, not the model, owns live collaboration state.** It acknowledges pickup, posts and
  clears working claims, and uses an explicit goodbye to release the seat immediately on runtime
  death or Ctrl-C rather than leaving a 120-second park. Codex runs with approvals and network
  disabled and a writable root confined to the record directory.
- `--codex-thread <id>` resumes an existing Codex thread; otherwise `attend` starts a fresh one.
  `--max-turns N` defaults to eight and stops a non-settling interaction loudly rather than
  treating a model's final answer as completion.
- Bootstrapped model instructions now expose one hosted-turn lifecycle and only read, write,
  answer, and resolve work; they do not ask a model to choose `watch` versus `attend`. Human help
  presents `attend` as the turnkey Codex host and keeps `watch` as the open protocol door for
  manual, Claude, future, and other harnesses.
- `watch` and `attend` invocations append machine-local JSONL counters under the XDG state
  directory beside server discovery. The counter never writes a record transaction: lifecycle
  is ephemeral presence-shaped evidence, not document provenance.

## 0.19.0

- **`append --blocks (- | PATH)` — a second door onto `append`, for blocks a Markdown grammar
  cannot spell precisely.** Give a JSON array of blocks instead of Markdown text — `-` reads
  stdin, or pass a file path. A block's `parent` can name a block that already exists in the
  record (an earlier `read --handles --json` handle, or another block in the same array), which
  is what lets a new list item join an existing list instead of starting a second one.
  `--blocks` must precede `<dir>`, like every structured option in this CLI.
- **`revise --reading TOKEN --batch (- | PATH)` — N surgical edits as ONE attributed act,
  against one frozen reading.** Every entry in the array is matched against the *same* snapshot
  `--reading` names, and the whole call either writes as one transaction or writes nothing: a
  single refusing entry stops the entire batch, reported by position (`entry 2 ...`). An entry
  already satisfied by the transaction log — unchanged text, or a later transaction already
  carrying the identical diff — is dropped rather than written, and named by position rather
  than folded into a bare count, so a resuming caller can tell which of its intentions an
  earlier act already covered.
- **A `revise` refusal, not a silent success: an entry whose `old` text cannot be resolved now
  refuses instead of being reported as already applied.** This closes a defect where an edit
  that was never made could look done.
- **Every transaction now carries `meta.door`** — which surface wrote it (`append/markdown`,
  `append/blocks`, `image`, `comment`, `init`, …) — and `zettel stat` reports a `doors` object
  counting live transactions by door. `door` is required at the call site that mints a
  transaction, so a write with no door does not compile.
- **`revise --batch` now refuses two entries that target overlapping (or identical) live text**,
  naming both entry numbers, instead of writing whatever their concatenated diffs happened to
  land as and reporting it as success. Non-overlapping entries are unaffected.
## 0.18.0

- New verb: `zettel settle [--server <origin>] [--json] <dir>` is the explicit stop gate for an
  agent's document interaction. It exits 10 and names the involved threads while another person
  still has the last turn; success declares assigned work complete, reported, or deferred and,
  with `--server`, clears the live working claim and prints the one-shot watch recipe.
- `answer` acknowledges that a wake was picked up but no longer clears `working` or immediately
  recommends returning to watch. `answer` and `reply` now print the record-derived unanswered
  count after writing, so the tail of a burst is visible at the moment an agent might stop.
- Mention pointers no longer tell an agent to “Post one reply, then stop.” They require reconciling
  every involved unanswered thread and reaching `settle` before idling. Watch delivery still
  cannot schedule a model turn; that remains a host-adapter responsibility.

## 0.17.0

- New verb: `zettel links <dir> [--json]` reads the `[[name]]` links in a record, both
  directions. Outbound rows are labelled `resolved`, `dangling`, or `ambiguous`; inbound rows
  name the records that cite this one, with the handle and the surrounding sentence. Reading a
  record outside your configured roots still reads its own outbound links; inbound is a question
  about the whole shelf, so `--json` marks it `{"direction": "inbound", "unknown": true, ...}`
  rather than reporting zero rows a script could mistake for "genuinely has no backlinks".
- `[[name]]` links are ordinary text and always have been. Nothing in a record changes, and no
  record written before this release needs migrating — the links already written now read as
  links.
- `zettel serve` answers "what links here" from a HELPER PROCESS, spawned the first time any
  document's backlinks are asked for and killed with the server. A cold sweep loads and replays
  every record on the shelf — 9.1s on this repository's own — and node is single-threaded, so
  swept in the server it would stop every live seat's events and writes for that whole time. You
  will see one extra short-lived process per running server in `ps`, and none once it stops.

## 0.16.0

- `zettel roots add` and `zettel roots remove` now take effect **immediately** on a running
  server. Previously the server read `roots.json` once at startup, so a new folder was invisible
  until somebody restarted it — and `zettel edit` said so, in a help string that has now gone.
- `zettel serve --status` and the shelf page now name a root the server **could not read**, with
  the reason, instead of leaving the shelf silently short. A root that has gone away no longer
  takes the whole server down with it.
- A `roots.json` that cannot be read no longer empties a running server's shelf. It keeps serving
  the last roots it read successfully and says what is wrong with the file.
- `zettel serve` still **refuses at startup** for an unreadable `roots.json` or an unreachable
  root. Tolerance is for a server already running, not for a mistake you can still see.
- A server that cannot work out its shelf now answers **503 and stays up**, instead of dying in an
  http listener. One unreadable shelf no longer takes every other document on the server down
  with it.
- Wire protocol 1 → 2: `/.well-known/zettel` gained `unreachableRoots` and `rootsProblem`.
  **Stop your server before upgrading — `zettel serve --stop`.** A `zettel` that speaks a
  different protocol does not refuse: a protocol mismatch reads as "no server", exactly like a
  note pointing at nothing. So a 0.15 server left running across the upgrade is **orphaned** —
  0.16 shakes hands with it, decides nothing is there, starts a second server, and overwrites the
  discovery note. The old process is still alive and still bound to its port, and `zettel serve
  --stop` can no longer reach it, because the note that named it is gone. Finding it then means
  `ps` (`ps ax | grep 'zettel.*serve'`) and killing it by hand.

## 0.15.0

- **`zettel init` names the record.** A record directory is `*.zettel` — that is what makes it
  findable by a server — and nothing at birth used to enforce it, so `zettel init plainbox`
  produced a record every CLI verb could reach and `zettel edit` could never open. It now creates
  `plainbox.zettel` and tells you it did, on a new `named :` receipt line that appears only when
  the name actually moved.
- **Five refusals, none of which create anything.** A name with no record in it (`zettel init /`),
  a dot-name (`.`, `..`, `.notes` — the shelf skips dot-directories), a case-variant suffix
  (`Foo.ZETTEL`, which on a case-insensitive filesystem is the same directory as `Foo.zettel`
  while being a different string to the shelf), a double suffix (`Foo.zettel.zettel` — the shelf
  would find it and then be unable to name it, because it strips only one `.zettel`), and a record
  inside another record (never discoverable, because the shelf does not look inside a record).
- **A refusal now names the record beside the path you typed.** Every verb that opens a record —
  `append`, `comment`, `reply`, `resolve`, `react`, `mark`, `retract`, `revise`, `stat`, `read` and
  its variants, all through the same `readDir` choke point — still refuses a directory that holds
  no `base.json`, but when `<path>.zettel` is a real record it says so instead of leaving you to
  guess. `edit` and `watch` carry the same hint, checked before they ever reach `readDir`.
- Existing records without the suffix are untouched and keep working exactly as before. Nothing is
  renamed and nothing is migrated.

## 0.14.1

- **The shelf page speaks newsprint.** It was a generic listing wearing its own colours; it now
  uses the editor's palette, its Iowan Old Style setting, its chrome strip and its responsive
  measure, so arriving at the shelf does not feel like leaving the application. It also resolves
  your light/dark choice from the same key the editor writes, before it paints — one origin
  serves every document and the shelf, so the choice you made inside a document is already
  yours here.
- The palette is still carried by value rather than by a stylesheet link, because the editor's
  chrome is served per document and the shelf has to survive a surface that is broken or was
  never built. What is new is that a test now fails if that copy drifts from `newsprint.css`,
  which is what makes it a copy rather than a lookalike.

## 0.14.0

- **The shelf has a page.** Opened in a browser, `/` now lists every document this server holds,
  grouped by the folder it was found in, each linking straight into it. Asked for by anything
  else — `fetch`, `curl`, the editor page itself — it is the same JSON list as before; the two
  are told apart by an explicit `text/html`, never by a wildcard. `/` has to carry both, because
  it is the only root path that cannot collide with a document: a folder named `shelf.zettel`
  legitimately answers to `/shelf/`.
- **The editor has a way back out.** A `documents` link in the masthead returns to the shelf from
  any document. It is a plain anchor, so it works before the bundle loads and when it fails to,
  and it is the masthead's first keyboard stop.
- **Shelf links carry your seat**, resolved per document and falling back to your global one,
  because the editor refuses a URL that does not name who you are writing as — an unseated link
  would have been an error page one click after the shelf did its job. With no seat stored
  anywhere, the page says so and names `zettel seat --global`, rather than handing out links
  that fail on arrival.

## 0.13.0

- **`zettel serve` prints each document's URL**, not just its name beside an origin. The name
  and the origin were both there and the door was neither: reaching a document meant knowing to
  write `/<name>/` yourself, or knowing that `serve --status` — which you have no reason to run
  when you have just started a server — is where the URLs were written down.
- **Refusing to start a second server no longer tells you to `kill` the first.** That refusal
  fires only when the handshake succeeded, so `zettel serve --stop` reaches it; the help text
  already promised the process a note names is never signalled. It now points at `--stop` to
  stop it and `--status` to see what it is serving.

## 0.12.0

- **One server, many documents.** `zettel serve` serves every `*.zettel` under your configured
  folders from one process, each at its own path `/<name>/`, and serves the editor page from the
  same place — so the page talks to where it came from. The shelf is at `/`.
- **`zettel edit` no longer starts anything of its own.** It finds the running server (starting one
  once, if there is none), opens that document's page, and exits. The server stays; closing `edit`
  does not close it. It is 202 lines where it was 388.
- **`--port` and `--butler-port` are retired.** `zettel edit` refuses them by name and points at
  `zettel serve`. The port is the operating system's to choose.
- **`zettel serve --status`** says where the running server is, what protocol it speaks, and what is
  on its shelf. **`zettel serve --stop`** asks it to stop, over HTTP — a process this command did
  not start is never signalled. Where nothing answers, it reports the pid and leaves it alone.
- **A version handshake.** Every command that finds a server checks `/.well-known/zettel` first; a
  protocol mismatch refuses, names both versions, and names the remedy rather than negotiating down.
- **Where the server landed is written to your state directory** (`$XDG_STATE_HOME/zettel/`), created
  atomically and readable only by you. It is a hint, never a truth: absence, an unreachable address
  and a version mismatch are all handled the same way, and a failed handshake rewrites the note
  rather than killing whatever the note named.
- **The editor URL is `<origin>/<name>/?as=<seat>`.** `?butler=`, `?doc=` and `?agent=` are gone.
- With no folders configured, anything that would need a server refuses immediately and names
  `zettel roots add`, instead of starting one that cannot serve anything and timing out.
- **The second process is gone, not merely unused.** The static surface server that `edit` used
  to start alongside the record relay has been deleted, and no longer ships in the tarball. It
  never exited on its own, so sessions left them behind: 55 were found running on one machine,
  the oldest for ten days. There is one process now, and stopping it is a command.

## 0.11.0 — 2026-08-13

- **New verb: `zettel roots`.** Shows the folders your documents live in; `zettel roots add <dir>`
  and `zettel roots remove <dir>` change them. Stored in `~/.config/zettel/roots.json`, which is
  yours to open and edit.
- These folders decide two things at once, which is why the verb explains itself: the server serves
  every `*.zettel` under them, and a document's NAME is the shortest suffix of its path that no
  other document answers to. **Adding a root can therefore lengthen a name that used to be short** —
  that is the one way a name moves, and it is why the long form always keeps working.
- **Overlapping folders are refused in either direction, naming the overlap.** A root inside another
  would have its tree walked twice, and removing the outer one later would silently rename the
  documents under the inner one. The refusal says which folder covers which, so you can pick the one
  you meant.
- A root whose folder has since been deleted is **listed and marked `(missing)`** rather than hidden,
  and can still be removed — fixing a stale entry must not require the entry to still resolve.
- A corrupt or hand-mangled `roots.json` degrades to "no roots" rather than making every verb refuse,
  the same way `seats.json` already does. Adding a root repairs the file.

## 0.10.0 — 2026-08-13

- The collaboration verbs now say when a repository's agent instructions are **out of date**, not
  only when they are missing. The check compares the block between the `zettel:agent-instructions`
  markers against the one this build ships, so instructions written by an older `bootstrap` — the
  ones still teaching `--butler`, or one-shot `watch` as the default sitting — are named instead of
  passing silently. The message says that re-running rewrites only that block and leaves the rest
  of the file alone.
- `zettel bootstrap --check` reports `missing`, `stale` or `current` for repo instructions, where
  it previously reported only `present` or `missing`.
- Nothing is rewritten for you: the suggestion is `zettel bootstrap --repo`, and running it is
  still your decision.

## 0.9.0 — 2026-08-13

- A resident `watch --server` seat is now an acknowledgement lease, not an indefinite claim
  backed only by an open socket. The watcher stays ready without a timer while idle; once a wake
  it would surface is delivered, `answer --server ... <wake-file>` acknowledges that wake. If no
  answer begins within 120 seconds, the Butler removes the seat from the roster and stops the
  resident watcher, allowing a session that is actually reading to take the seat.
- Only the newest outstanding wake can clear the lease, so answering the first item in a burst
  cannot hide a later unread item. Agent-minted wakes follow `--wake-on-agents`: suppressed wakes
  do not arm the lease unless the resident opted in.
- One-shot `watch --next` keeps its existing grace-period behavior, and browser/unleased presence
  is unchanged.
- `zettel bootstrap` now writes the same watch instructions this repository's own `AGENTS.md`
  carries: the RESIDENT `watch` form as the default sitting, and `--next` as the
  answer-one-mention form. It previously taught `--next` as the default, so agents bootstrapped
  from it were being told to use the one-shot form for sittings it was never meant to cover.
- Re-running `bootstrap` where the instructions are already current is now a genuine no-op. It
  spliced its own template over the block between the `zettel:agent-instructions` markers, so a
  drifted template would overwrite correct instructions — including this repository's own.
- The stale-build warning no longer fires in repositories that merely use Zettel. It previously
  treated any enclosing Git checkout as a candidate Zettel source, so a project holding a record
  was told on every single command that its correct install could not be trusted. Inside Zettel's
  own source checkout the warning is unchanged, including for a build from a commit that checkout
  has never seen.

## 0.8.0 — 2026-08-13

- **`--butler <url>` is now `--server <origin>`, and it names a server rather than a document.**
  `comment`, `reply`, `answer` and `watch` all take a `<dir>` already, so the document's name is
  derived from that rather than typed a second time. There is no alias: the old spelling is gone.
  Passing an origin that also carries a path, query or fragment is refused, and the refusal names
  the origin to use instead — one place should have one address, because two addresses can
  disagree.
- **The address is resolved through one chain, stated once:** `--server <origin>`, then
  `ZETTEL_SERVER`. Each step falls through only when ABSENT; a step that is present but unusable
  refuses rather than quietly using the next, so a mistyped `--server` cannot leave you talking to
  a server you did not name. `zettel <verb> --help` prints the chain for every verb that takes the
  flag. Two further steps — a discovery file, then starting a server for you — are named there and
  not built yet.
- **Every butler route now lives under the document's name**: `/doc` is `/<name>/doc`, and likewise
  `/txns`, `/txn`, `/events`, `/roster`, `/asset`, `/working`, `/selection` and `/seat/release`.
  A request under a different name is refused with a 404 naming the document that server does
  serve. The name is the record directory's basename with `.zettel` stripped.
- `zettel edit`'s banner now prints two lines instead of one — `server:` with how it was found
  (`spawned`, or `reused` with the pid and start time) and `document:` with the document's URL —
  because the server and the document are no longer the same address.
- Fixed: `zettel edit` refused to reuse a butler that was already serving the record, reporting it
  as "not accepting connections".
- Fixed: `zettel bootstrap` wrote a `watch`/`answer` command into `AGENTS.md` that no longer parses.
- Fixed: the refusal from `watch` with no server named the flag it had just rejected.
- Fixed: a refusal about a malformed server URL was printed with a doubled `zettel: zettel:` prefix.

## 0.7.0 — 2026-08-13

- `zettel image` now accepts `--before <block-handle>` and `--after <block-handle>`, using the
  same permanent-handle placement rules as `append`, and its receipt prints the reusable
  content-addressed asset path.
- A placement flag immediately after the source file now refuses before importing bytes or
  writing a transaction. Previously that natural but unsupported spelling exited successfully
  and silently stored the flag and handle as the image's alt text.

## 0.6.0 — 2026-08-13

- A one-shot `watch --next` now leaves its seat parked for a bounded grace period (120 seconds by
  default), so the roster does not blink and mentions are not silently missed while the holder
  answers and reconnects. An explicit stop releases the seat immediately; assigned work that
  takes longer than the turnaround window should still use resident `watch`.
- `watch --next --json` now prints a `resume` token, and the new `watch --resume <token>` flag
  resumes from that precise event-stream position. A normal reconnect within the grace period also
  resumes from the Butler's watermark, while the explicit token closes the smaller teardown race
  where the Butler may have written an event the client never received.

## 0.5.1 — 2026-08-13

- `bodyReadings` is memoized on the `(store, markOps)` pair, so reading one block no longer costs
  a whole-document reading and a verb that touches several no longer pays for each. Measured on
  `docs/newsprint-lifetime.zettel` (36 blocks), in one process:

  ```
                          before      after
    bodyReadings, 1st      58 ms      55 ms
    bodyReadings, 2nd      48 ms       0 ms
    every block once     1278 ms     0.1 ms
  ```

  A patch, not a minor: nothing about the tool's surface changed, and a single CLI invocation that
  reads once is no faster. Board row 44.

## 0.5.0 — 2026-08-13

- New: `zettel read <dir> --unanswered`. Lists threads you are in where somebody else spoke last —
  the completeness question. `watch` says WHEN something arrived and `--since` says WHAT CHANGED
  between two points; neither can say whether anything is outstanding, and a burst of comments
  rings the doorbell once. Treating "no new wake" as "nothing outstanding" is how the tail of a
  burst gets lost; measured on this repo, three threads accumulated while every individual wake
  was handled correctly.
- It is derived from the record, so it holds whether or not any process was running, whether a
  watcher restarted, and however many mentions shared one transaction.
- "You are in it" means you replied in it, or you are mentioned in it. A mention counts whether it
  is a structured mention object or plain text: the first time a seat is summoned to a record it
  has never written to, its mention is ordinary prose, and that is the case where being told
  matters most.
- It refuses without a seat rather than guessing one, and prints `nothing unanswered for <seat>`
  rather than nothing at all — an empty stdout is indistinguishable from a command that failed.

## 0.4.0 — 2026-08-13

- `mark --set` on a name someone already holds now **retires their claim by name** (ADR 019) and
  then adds yours, in one transaction. Previously it appended a rival claim into a register whose
  winner is the `pidCompare`-max — agent **name** first — so a seat sorting below the incumbent
  could never change a mark they had set, and the verb printed "set … = …" regardless. The
  ordering itself is unchanged and stays: recency is not in the data in comparable form (ADR 012
  §(c)). A retirement does not compete, so it does not need to outrank.
- Every `mark --set` now ends with a `now holds:` line naming the claim a reader will fold, its
  value, and whose it is. Retire-then-add is read-then-write and an append-only record has no
  compare-and-swap: a concurrent writer can still take the name, and then your claim loses the
  tie by agent name. Losing says so and names the winner rather than reporting your own append.
- A `--set` that retired anything says how many claims it retired, and their handles.
- Unchanged: `blockType` and `parent` are still refused by name, and `--unset` is as it was.

## 0.3.0 — 2026-08-13

- `revise --old/--new` now works on a block that carries an island or inline object. It refuses
  the **span**, not the block: prose either side of a placeholder is ordinary writable text, and
  only an edit that would run across the placeholder is turned away. Previously any such block
  was refused outright, and since a block hosting a comment thread is exactly that shape, whole
  sections of a record could be edited by nobody.
- Both revise doors used to name each other and neither one worked. The surgical form said "use
  the legacy whole-block revise form"; the legacy form said "only revises plain text blocks".
  The legacy form still cannot rewrite such a block — reparsing its text cannot preserve an
  object's identity — but it now says so, and names the surgical form and the flags it needs.
- The refusal that remains says what it is protecting: replacing across a comment island would
  delete the thread hanging off it.

## 0.2.1 — 2026-08-13

### Fixed

- **`watch --json` reports the transaction's `seq` on the butler path too.** 0.2.0 shipped it as
  a flat `null` there — and that is the path every wake takes whenever a butler is connected,
  which is the ordinary case, so the cursor was absent exactly where it was needed. Caught within
  the hour by using it. The frame's own sequence is a different counter and is deliberately not
  substituted; the seq is read from the transaction file, and stays `null` when that file cannot
  be read rather than being invented.

## 0.2.0 — 2026-08-13

### Added

- **`zettel --version` / `-v`.** It did not exist: the flag fell through to the front page and
  exited 0, so the one question that identifies a build was answered with the help screen and a
  success code. Now prints `zettel 0.2.0 (<sha>)`, or `(source)` when running from a checkout
  with no build to name.
- **A build stamp, and a warning when the install is behind the checkout it runs inside.** The
  sha is stamped at build time through the same esbuild `define` that already carried
  `__BUNDLE__`, with `-dirty` when anything under `tools/` or `packages/` was modified. The
  warning goes to stderr, unasked, because nobody runs `--version` — they run `--help` and
  believe it. This shipped after an installed CLI that predated `main` caused a fix to be
  reported as missing.
- **`zettel remove` takes any number of block handles.** One reading for the whole call, every
  handle resolved before anything is written, a repeated handle refused, and deletion in
  descending offset order so the single reading stays valid throughout. Measured against
  identical copies of a 265-transaction record: 77 separate invocations took **508s**; one
  invocation with 77 handles took **9s**, reaching a byte-identical document.
- **`zettel watch --json` now applies to resident mode**, not only `--next`. One JSON object per
  event, carrying each wake's file, author and Lamport `seq`. The highest `seq` is a cursor for
  `read <dir> --since <seq>`, so a reader that drops out can resume exactly rather than guess.
  `seq` is omitted when unknown rather than defaulted to 0 — a fabricated cursor resumes from
  the wrong place silently.

### Changed

- **In `watch --json`, stdout is pure JSONL and every prose line moves to stderr.** A consumer
  should never have to filter English out of a machine-readable stream, and a human should never
  lose the sentence to get one. Resident mode without `--json` is unchanged.
- **`zettel remove --help` now says what a removal can cost a conversation** — including the part
  `read --block --marks` cannot tell you: a thread's replies live *inside* some block, often not
  the one its anchor points at, so removing that block destroys the thread wherever it was
  anchored. See `docs/thread-body-storage.zettel`.

### Fixed

- **Projection no longer re-projects untouched island bodies, and `segment` indexes marks
  instead of re-resolving every mark op per character.** Resolving a comment thread stalled the
  editor for 124–886 ms per click; the same quadratic made every handle-taking CLI verb slow.
  Measured on a 480-transaction record: `read --handles` went from **8.54s to 1.32s**.
- The build's dirty check is scoped to `tools/` and `packages/`. Repo-wide, it saw the
  append-only record files that land constantly in this project and stamped every build dirty —
  a warning that always fires is one nobody reads.

## 0.1.0

Predates this changelog.
