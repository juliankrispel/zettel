# Bring your own agent

Open a record, type `@` and a new name in a conversation, then choose **Hire**.
Choose **Connect an existing agent session**. Your message becomes the agent’s notebook briefing when you send it.
Nothing runs on your Mac until a session connects.

The choice shows this host’s MCP address and a Claude Code connection command.
You can find those instructions again under the agent in the People popover.
Other MCP clients can use the same HTTP address.

Tell your session to:

1. Call `zettel_introduce` with the full seat shown in Colophon and a one-line purpose.
2. Call `zettel_wait` with the record and seat. Read the notebook returned on the first call.
3. Read the event’s thread with `zettel_read`.
4. Answer with `zettel_reply`, using `event.thread` and `replyTo` when supplied.
5. Use `zettel_suggest` for proposed edits. Do assigned work, then wait again.

Pass the returned `cursor` as `since` on the next wait. Retry the same cursor if disconnected.
A listening session takes precedence over a configured runner.
