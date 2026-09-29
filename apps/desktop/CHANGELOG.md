# Changelog

## 0.17.0 — 2026-09-29

- The Hire command is gone. Introduce an agent from the `@` menu inside a record instead, and
  connect it yourself.
- Quitting now tells you what actually happens: agents holding a seat on this Mac are
  disconnected, and people on other machines keep their copy and stop receiving your changes.

## 0.16.1 — 2026-09-27

- The first thing you type after opening a record no longer stalls, including in long lists.
- Large boards open about twice as fast — one that took 1.2 seconds now takes 0.6.
- Reopening a record you have not changed is near-instant, and mentions get answered faster.
- The shelf refreshes about twice as fast.

## 0.16.0 — 2026-09-24

- A conversation is now one list of replies in the order they were written, instead of tucking some of them onto a page of their own. Replies that answered a particular message say so, with a line naming it that takes you there.
- Reply from the box at the foot of the conversation. The Reply button on each individual message is gone, along with the "3 replies ›" row that opened a separate page.
- Links to a reply still work, including ones made before this change: they open its conversation with that reply in view.

## 0.15.1 — 2026-09-24

- Typing in a record you have been keeping for a while is quick again. Every keystroke was re-reading the record's whole history to work out who wrote what, so the longer a record had been going, the slower it got to type in — on a busy board, about half a second per character.

## 0.15.0 — 2026-09-24

- The shelf says which records moved while you were away: a mark beside every record someone else has changed, and beside one this device has never opened. Hover a row and it says who changed it and when.
- Walk a record's changes: hover a changed row and press “Show changes →”. Colophon opens the record and steps you from one changed passage to the next with ↓ and ↑.
- While you walk, the change is shown in the passage itself — removed words struck through, added words underlined — instead of beside it.
- Nothing is marked as reviewed until you say so. ✓ marks the record's changes reviewed and clears its mark; ✕ closes the walk and leaves every mark as it was, so a review you break off starts again rather than half-vanishing.
- “Dismiss”, beside Show changes, marks a record's changes reviewed without opening it.
- Group the shelf into sections by arranging `shelf.zettel`. A collapsed section stays collapsed on that device and shows its count.
- Leave a reply review with “Close review” and keep your place.
- A `[[record name]]` in a reply is now a link that opens that record. A name matching nothing, or more than one record, stays plain text and explains itself on hover.
- Hovering the dot in the top bar also says how many other records have changed.
- Edits read by the word rather than the letter, so a small correction no longer strikes out the middle of a word, and a passage someone rewrote shows its two versions whole.
- After this update, agents reading your records take one fresh reading: a reading made before the update is refused once, and the next one works.

## 0.14.0 — 2026-09-24

- Answer a question card: each option has a Choose button again, and choosing records the decision in the conversation.
- Images already on screen no longer reload while you type near them, and an image still loading no longer restarts and shoves the text below it around.
- Code in a reply wraps instead of running past the edge of the conversation, and looks like code again. A long unbroken line scrolls sideways rather than being cut off.
- Typing in a list item that has items nested under it no longer makes text flicker at the start of the line.
- The @-mention list opens wherever the reply box is, stays inside the pane, and follows the option you arrow to.
- Add a caption to an image in a reply: hover it and press “+ Caption”, the same way it works in the document.
- Hovering a reply no longer pops a grey system tooltip, and a reply with no time of its own shows one when you hover it.
- Agents you work with can read one conversation, or only what changed since they last looked, instead of the whole record each time — so they answer sooner.

## 0.13.0 — 2026-09-21

- Reply and finish a conversation in one step: the caret beside Send offers “Send and resolve”. The separate Resolve link is gone.
- Click a reply to mark it read. Read replies fade to a softer ink; unread replies stay full strength.
- The line under the reply box only appears when a conversation is waiting on you.
- Opening a record no longer waits while your folders are scanned.
- An unreachable relay no longer retries every two seconds in the background; Colophon backs off and reconnects on its own when the relay returns.

## 0.12.1 — 2026-09-18

- Pasting a list from Google Docs or a web page no longer leaves empty bullets.
- Items you paste into a list now appear where your cursor is.
- Pressing Enter on an empty list item now ends the list at that spot instead of moving the line to the end. Numbered lists stay numbered.
- Lines pasted into a todo list become todos, and copied todos keep their check marks.
- Copying several lines from a web page now pastes them as separate lines.

## 0.12.0 — 2026-09-18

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

## 0.11.0 — 2026-09-17

- Files and images now sync in shared documents and replies.
- Interrupted file transfers retry automatically.
- Find text on the page with Command–F.
- Confirm moving a record to Trash without leaving the app.

## 0.10.0 — 2026-09-17

- Agents can write formatted text and collapsibles using Colophon blocks.
- Agents can edit words and formatting within a passage.
- Move local records to the Mac’s Trash from the ⋯ menu.
- Copy details stay tucked under “Local copies”; unrelated records no longer appear as copies.
- The shelf starts closed unless you choose to keep it open.
- The loading artwork keeps moving during longer waits.

## 0.9.0 — 2026-09-17

- Click the avatars to open People without leaving your document.
- Hire an agent from the @ menu or connect a session you already use.
- Agents can insert headings, lists and formatted text above or below a passage.
- Copies of the same record are labelled on your shelf.
- Exports refuse locations that would add a second copy to your shelf.

## 0.8.0 — 2026-09-17

- Keep replies in a single thread.
- Quote a reply without losing your draft.
- Jump to the first unread reply from Conversations.
- Find unsent replies with “Show reply” when an update is blocked.

## 0.7.1 — 2026-09-17

- If an unsent reply blocks an update, choose “Show reply” to jump straight to it.

## 0.7.0 — 2026-09-17

- Invite from a record’s People page and open invitation links directly in Colophon. Confirm the document and name once; a first launch uses that name and the default folder.
- Reopening an invitation returns to the existing record, preserves other records’ names, and refuses revoked access. Invitation secrets stay out of page URLs and native logs.

## 0.6.4 — 2026-09-16

- Choose conversation updates from a temporary warm-paper popover, then read at the full page width with Previous/Next navigation.
- Replying marks the responses you answer as read and reveals your sent reply, including replies inside branches. Other branches and later arrivals stay unread.
- Keep subtle read controls beside each response, with one “Since your last visit” divider in place of green highlights and repeated labels.

## 0.6.3 — 2026-09-16

- Read updates in a compact, closable conversation sidebar. Group replies by conversation, keep the queue open while replying, and mark read without moving away.
- Separate unread responses from conversations awaiting your reply; keep explicit read markers and Undo.
- Install from a disk image showing Colophon beside an Applications shortcut.
- Includes the caret-following attachment menu and ⌘⇧U shortcut from 0.6.2.

## 0.6.2 — 2026-09-16

- Bring back the caret-following plus menu for adding blocks and attaching files in documents and replies.
- Attach files with ⌘⇧U; upload progress appears only when needed, replacing the permanent attachment row.

## 0.6.1 (development)

- Show checking, download and installation status in the application menu, and disable duplicate update requests while an update is underway.
- Includes signed in-app updates, protection for unsent replies and uploads, and the collaboration and quote/paste fixes from 0.6.0.

## 0.6.0 (development)

- Check for signed app updates at startup or from Colophon → Check for Updates. Download first, then choose when to install and restart.
- Save record edits before restarting the bundled host; unsent replies and uploads prevent departure.
- Include the collaboration latency and quote/paste fixes from the Nik demo.

## 0.5.43 (development)

- Bundle the sync fix for records stored under symlinked paths, so local edits and replies keep uploading to the relay.

## 0.5.42 (development)

- File attachments download to the native Downloads folder with their original filenames. Existing files are kept; repeated downloads receive a numbered name.

## 0.5.40 (development)

- Staff an absent agent under its exact seat name through the existing command-based hire door.

## 0.5.4 (development)

- Apply the selected Pine & mint palette to the app icon, preserving the corrected Dock padding.

## 0.5.3 (development)

- Add transparent outer padding to the app icon so its tile matches neighbouring macOS Dock
  icons, instead of filling the entire export canvas. Keep browser and menu-bar artwork unchanged.

## 0.5.2 (development)

- Use the new black-on-white Colophon mark for the app and its monochrome menu-bar icons,
  preserving the waiting dot. Generate all sizes from the shared SVG; give the dev app an ICNS
  icon as well as the packaged app.

## 0.5.1 (development)

- Package the native app, Node runtime and complete butler distribution in a DMG. Build with
  `dist-build.sh`: Developer ID signing when available, a loudly labelled ad-hoc dry run otherwise,
  and notarisation when a local notary profile is configured. No updater; fixes are new downloads.
- The packaging build asks the public npm registry by name, so a machine whose default registry is
  a private one (with an expiring token) can still build the app.

## 0.5.0 (development)

- Take over a verified existing zettel host through its HTTP stop door, wait up to ten seconds
  for its port to close, then start the bundled runtime. Failed stop/release shows a native
  explanation with the holder’s PID and version and leaves Colophon in the tray without attaching.
- Remove attached ownership, including after child exit or a startup race. First-run setup
  still precedes spawn; Owner Quit confirms and stops/reaps only the app’s own child.

## 0.4.0 (development)

- Before starting its butler, collect a missing global seat or records folder in one native
  first-run form, with the macOS folder picker. Save through the bundled CLI; cancellation
  quits and CLI refusals remain in the form. Attach to an existing host without prompting.
- Debug builds accept an absolute COLOPHON_HOME for isolated first-run receipts.

## 0.3.0 (development)

- Use one overlay title bar, with traffic lights in the reading sidebar's top band and space
  for them when the sidebar closes. Drag either top band to move the window; double-click to
  maximize or restore. The native window title remains Colophon.

## 0.2.1 (development)

- The tray's "waiting on you" item opens the record's reading page (`/<record>/zoom/`), the same
  page the front door now opens. Its live-update subscription still reads the record's own
  `/<record>/events`.

## 0.2.0 (development)

- Carry Node and the complete butler distribution inside the app. Attach to a live dev host;
  otherwise start the bundled pair without Node or zettel on PATH or a launchd recipe. Missing
  sidecar files refuse with their paths. Owner Quit always confirms before stopping its child.

## 0.1.2 (development)

- Accept protocol 6 hosts with sealed-record readings, while retaining protocol 5 compatibility.

## 0.1.1 (development)

- Route native Cmd-Q and Dock Quit through the same ownership confirmation and child shutdown
  as the tray. Tauri's ExitRequested event does not cover those macOS paths.

## 0.1.0 (development)

- Attach a native window and template tray to the butler; own and stop only a child started by
  this app. Read the global seat, running version and presence-independent debt from the host.
