# Research: Can a remote MCP server wake a Claude.ai / Claude Desktop / Claude Code session without a human typing first?

Date: 2026-08-30. Primary sources: modelcontextprotocol.io (spec + blog + roadmap), the
`modelcontextprotocol/modelcontextprotocol` GitHub repo (spec source + issue discussions),
`anthropics/claude-code` and `anthropics/claude-ai-mcp` GitHub issue trackers, claude.com /
platform.claude.com docs, code.claude.com docs. Secondary sources (blog posts, aggregator sites)
are labelled as such.

---

## 1. The spec's server→client surface, current revision

**Current protocol revision: `2026-07-28`** ("Current" status; released 2026-07-28).
Source: [modelcontextprotocol.io/specification/versioning](https://modelcontextprotocol.io/specification/versioning) (fetched 2026-08-30).

This is a **major architectural break** from every prior revision (2024-11-05, 2025-03-26,
2025-06-18, 2025-11-25): MCP moved from a stateful, bidirectional, session-ID-based protocol to a
**stateless request/response protocol**. Quote: *"MCP is a stateless protocol: all the
information needed to process a request is contained in the request itself... Servers MUST NOT
rely on prior requests over the same connection to establish context."* The `initialize`/
`initialized` handshake and `Mcp-Session-Id` header are retired; every request now self-declares
its protocol version and capabilities via `_meta` fields.
Source: [specification/2026-07-28/basic](https://modelcontextprotocol.io/specification/2026-07-28/basic), fetched 2026-08-30.

### Server-initiated mechanisms, by revision

**Prior revisions (2025-03-26 / 2025-06-18 / 2025-11-25 — what is actually deployed today, see §3–5):**
- `sampling/createMessage` — server asks client to run an LLM completion (deprecated as of 2026-07-28, see below)
- `elicitation/create` — server asks client to collect structured user input mid-call
- `roots/list` — server asks client for filesystem/URI roots
- `notifications/message` (logging)
- `notifications/resources/updated`, `notifications/resources/list_changed`
- `notifications/tools/list_changed`
- `notifications/prompts/list_changed`
- `notifications/progress`
- `notifications/cancelled` (either direction)
- Streamable HTTP transport (2025-06-18+) lets a client open a hanging **GET** SSE stream on the
  MCP endpoint, on which *"the server MAY send JSON-RPC requests and notifications... without the
  client first sending data via HTTP POST."* This is the closest thing to true idle-time push in
  the deployed spec — but it requires the **client** to have opened and be holding that GET stream.
  Source: [specification/2025-06-18/basic/transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports), fetched 2026-08-30.

**Current revision (2026-07-28) — brand new, not yet in production clients (§3–5):**
- `sampling`, `roots`, and `logging` are now **Deprecated** (SEP-2577, deprecated 2026-07-28,
  earliest removal 2027-07-28+). Migration path given: "Integrate directly with LLM provider
  APIs" (for sampling) and "Log to stderr / use OpenTelemetry" (for logging).
- `elicitation` is **not deprecated**, but server-initiated requests (elicitation, sampling,
  roots) were redesigned into **Multi Round-Trip Requests (MRTR)**: instead of the server opening
  a new inbound request, a `tools/call` (etc.) response comes back with `resultType:
  "input_required"`, the client collects input, and **re-issues the original request** with
  answers attached. No open bidirectional stream is used or needed.
- `subscriptions/listen` (new) replaces `resources/subscribe` and the old GET-SSE endpoint: the
  client sends a request naming which notification types it wants
  (`toolsListChanged`, `promptsListChanged`, `resourcesListChanged`, `resourceSubscriptions`),
  the server acks, and then streams matching notifications on that **already-open, client-opened**
  request until the client (or server) closes it. It is a client-initiated long-lived pull, not an
  unsolicited server push to a disconnected client — the note in the spec is explicit that state
  "needs to span multiple requests... MUST be referenced by an explicit identifier," and on
  reconnect after a stdio disconnect *"the server holds no subscription state across
  reconnections."* Source: [specification/2026-07-28/basic/patterns/subscriptions](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions), fetched 2026-08-30.
- `tasks` is now an official **extension** (`io.modelcontextprotocol/tasks`), poll-based, for
  long-running work — still not unsolicited push to an idle client.
- **Notably absent from the current spec, and called out explicitly on the roadmap as future
  work, not shipped:** a general server-initiated "wake" / webhook primitive. Quote from the MCP
  roadmap (last updated 2026-08-22): *"Server-initiated events: Triggers & Events WG. Channels
  and subscriptions for push delivery, including webhooks... we need extensions that let servers
  tell clients when work has finished, without relying purely on expensive client-side polling."*
  This is listed under "This roadmap period" — i.e. **not yet specified, let alone shipped.**
  Source: [modelcontextprotocol.io/development/roadmap](https://modelcontextprotocol.io/development/roadmap), fetched 2026-08-30.

**Verdict for Q1:** SPEC PERMITS a server, while a client holds an open stream (old GET-SSE, or
new `subscriptions/listen`), to push notifications and even new requests. SPEC DOES NOT (in any
revision, including brand-new 2026-07-28) define a way for a server to reach a client that is not
currently holding an open connection/request — that is explicitly future/roadmap work, unbuilt as
of 2026-08-30.

---

## 2. Which mechanisms require a declared client capability, and what happens without one

**Prior revisions (2025-06-18, currently deployed):** capabilities are declared once, in the
`initialize` request/response, as a nested object (`sampling: {}`, `elicitation: {}`, `roots:
{listChanged: true}` client-side; `logging`, `resources: {subscribe, listChanged}`, `tools:
{listChanged}`, `prompts: {listChanged}` server-side). Normative text: *"Both parties MUST...
Only use capabilities that were successfully negotiated."* The spec does not spell out a wire
error for a violation here (no equivalent of `-32021`); it's an implementation-level MUST, so in
practice a server that calls `sampling/createMessage` on a client that never declared `sampling`
gets an implementation-defined error or silent failure depending on the SDK.
Source: [specification/2025-06-18/basic/lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle), fetched 2026-08-30.

**Current revision (2026-07-28):** this got formalized. Every request now carries
`io.modelcontextprotocol/clientCapabilities` in `_meta` (required). *"A server MUST NOT rely on
capabilities the client has not declared. If processing a request requires a capability the
client did not include..., the server MUST return a `MissingRequiredClientCapabilityError`
(`-32021`) whose `data.requiredCapabilities` lists the missing capabilities. On HTTP, the response
status MUST be `400 Bad Request`."*
Source: [specification/2026-07-28/basic](https://modelcontextprotocol.io/specification/2026-07-28/basic), fetched 2026-08-30.

**Verdict for Q2:** SPEC PERMITS/REQUIRES explicit capability declaration for sampling, elicitation
and roots on the client side; server-side list-changed/subscribe/logging capabilities are declared
by the server. Sending a message type the other side never declared a capability for is a
protocol violation — under the new spec it is a defined, machine-readable error (`-32021`); under
the old spec it's an undefined-behavior MUST violation.

---

## 3. Claude.ai (web / "Cowork") custom connectors: declared capabilities

**Primary source:** the merged PR that updated Anthropic's own client-capability documentation in
the official MCP docs repo. Diff (merged 2026-03-14 20:40 UTC, `modelcontextprotocol/
modelcontextprotocol` PR #2398, "Update MCP client capability documentation for Claude Code
(Elicitation), Claude Desktop (Roots), claude.ai (Apps)"):

```
Claude.ai
- supports="Resources, Prompts, Tools, CIMD, DCR"
+ supports="Resources, Prompts, Tools, Apps, CIMD, DCR"
```

**Claude.ai declares: Resources, Prompts, Tools, Apps (MCP Apps/UI extension), CIMD (Client ID
Metadata Documents, an auth mechanism), DCR (Dynamic Client Registration, an auth mechanism). It
does NOT declare Sampling. It does NOT declare Elicitation. It does NOT declare Roots.**

Corroboration: a still-open, actively-updated GitHub issue in Anthropic's own repo,
[`anthropics/claude-ai-mcp#153` "Elicitation Support"](https://github.com/anthropics/claude-ai-mcp/issues/153)
(created 2026-04-06, i.e. *after* the March capability-doc update above; last updated 2026-08-12,
i.e. 18 days before this research), explicitly requests adding elicitation to Claude.ai and
confirms it is not yet supported.

I could not find (nor did the merged-PR history, nor GitHub search, surface) any later
capability-doc change adding Sampling or Elicitation to Claude.ai between March and August 2026.
The upstream `docs/clients.mdx` file that carried this matrix has since been removed from the
`modelcontextprotocol/modelcontextprotocol` repo entirely (a 404 on the live page and an empty
git-tree search both confirm this), consistent with the docs site being restructured around the
2026-07-28 spec launch — so there is no fresher canonical snapshot to check against, but nothing
found contradicts the March 2026 state.

**Server notifications:** No public Anthropic documentation describes whether/how
`resources/updated`, `tools/list_changed`, etc. are surfaced to the model or user in Claude.ai. No
capability for sampling means Claude.ai's MCP client cannot be asked by a server to run a nested
LLM call. No elicitation capability means a server cannot open a structured mid-call input dialog
in Claude.ai chat (this is exactly what issue #153 is asking for).

**Verdict for Q3:** Sampling — **NO** (not declared). Elicitation — **NO** (not declared, and an
open, unresolved feature request confirms this as of 2026-08-12). Notifications surfaced to
model/user — **UNKNOWN**, undocumented; the absence of any declared push-adjacent capability
(sampling/elicitation) and Claude.ai's architectural kinship with the fully-stateless API MCP
connector (§6, tool-calls-only) makes "dropped/ignored" the best-supported inference, but this is
inference, not a documented fact.

---

## 4. Claude Desktop and Claude Code: same questions

From the same PR #2398 diff (merged 2026-03-14):

```
Claude Code
- supports="Resources, Prompts, Tools, Roots, Instructions, Discovery, DCR"
+ supports="Resources, Prompts, Tools, Roots, Elicitation, Instructions, Discovery, DCR"

Claude Desktop App
- supports="Resources, Prompts, Tools, Apps, DCR"
+ supports="Resources, Prompts, Tools, Roots, Apps, DCR"
```

**Claude Code declares: Resources, Prompts, Tools, Roots, Elicitation, Instructions, Discovery,
DCR. No Sampling.**
**Claude Desktop declares: Resources, Prompts, Tools, Roots, Apps, DCR. No Sampling, no
Elicitation.**

Corroborating changelog: Claude Code CLI **2.1.76** (released ~2026-03-14, matching the PR date)
shipped MCP elicitation support — *"MCP servers can now request structured input mid-task via an
interactive dialog (form fields or browser URL)"* plus new `Elicitation`/`ElicitationResult` hooks
to intercept/override responses. (Secondary corroboration: multiple changelog aggregator sites,
consistent with each other and with the primary-source PR.)

**None of the three first-party Claude clients (Code, Desktop, Claude.ai) declare `sampling`, in
any revision, as of 2026-08-30.** This is also independently confirmed by the (now-orphaned but
still web-cached) community-maintained `docs/clients.mdx` snapshot, and by direct GitHub search
turning up zero PRs adding a `Sampling` capability to any Anthropic client.

**Elicitation is mid-call only, not idle-time push.** Elicitation fires only as part of an
in-flight tool call the model itself initiated; it cannot be used by a server to originate a new
turn in an otherwise-idle session. This matters for the "wake" question: even Claude Code's
elicitation support does not let a server interrupt an idle session — it only lets a server pause
a call the model already made.

**Verdict for Q4:** Sampling — **NO** for all three (Code, Desktop, Claude.ai). Elicitation — Claude
Code **YES** (since v2.1.76, 2026-03-14, mid-call only); Claude Desktop **NO** (declares Roots
instead — a Desktop-specific GitHub feature request for elicitation, `anthropics/claude-
code#41110`, was opened 2026-03-30 and closed 2026-04-07 as "completed" with no visible fix
commentary in the public record, so its resolution is **UNKNOWN**, but the capability-doc
snapshot for Desktop as of the same window does not list Elicitation); Claude.ai **NO** (open
issue as of 2026-08-12).

---

## 5. Connection lifetime: does Claude.ai hold a persistent session, or connect per-turn?

No Anthropic documentation states this explicitly for the Claude.ai chat product (UNKNOWN by
direct evidence). What is documented, and what bears on it:

- The **transport layer permits** persistence: Streamable HTTP (2025-06-18/2025-11-25, what's
  actually deployed — see below) supports an `Mcp-Session-Id` and an open GET/SSE stream that
  could in principle live between user turns.
- The **API-based MCP connector** (`mcp_servers` in the Messages API, beta header
  `mcp-client-2025-11-20`) is explicit that it is stateless and minimal: *"Of the feature set of
  the MCP specification, only tool calls are currently supported."* No sampling, no elicitation,
  no resource subscriptions, no persistent session across API calls — each Messages API call is
  its own request. This is the closest documented first-party analog to how Claude.ai's own
  connector plumbing likely behaves, since Claude.ai's chat product is built as an agentic loop
  over the same primitives, but it is **not the same code path** as the Claude.ai web client, so
  this is corroboration, not proof.
  Source: [platform.claude.com/docs/en/agents-and-tools/mcp-connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector), fetched 2026-08-30.
- The `mcp-client-2025-11-20` beta header name and its cross-references to `specification/2025-
  11-25/...` in Anthropic's own docs indicate Anthropic's **currently-deployed protocol target is
  2025-11-25** (or thereabouts), not the brand-new stateless 2026-07-28 revision. Anthropic's own
  blog post announcing 2026-07-28 (dated 2026-07-28) says only *"Support is being rolled out
  across Claude products soon"* — no committed date, and 33 days later (2026-08-30) there is no
  further public confirmation that any Claude surface has switched.
  Source: [claude.com/blog/bringing-mcp-2026-07-28-to-claude](https://claude.com/blog/bringing-mcp-2026-07-28-to-claude), fetched 2026-08-30 (this migration announcement is the clearest primary signal of Anthropic's intent to move toward the new spec, but it documents intent/rollout, not a completed cutover).
- **Direct, first-party, dated evidence that idle-time delivery does not reach the model today**
  comes from Anthropic's own issue tracker (§6): a 2026-08 comment states *"Inbound notifications
  are received by the Claude Code CLI client today but never injected into the model's context —
  a truly-idle agent stays deaf until its next user turn."* This describes Claude Code
  specifically (not Claude.ai), but it is the single most concrete, recent, and technically
  specific data point in this whole investigation: the **transport-level connection may well be
  open and receiving frames**, but nothing wakes the **model turn**.

**Verdict for Q5:** SPEC permits persistent connections (old GET/SSE; new `subscriptions/listen`
while a request is held open). CLIENT declaration: **UNKNOWN** for Claude.ai specifically (not
documented either way). **OBSERVED** behaviour, for the one surface with public first-party
testimony (Claude Code): the client can receive notification frames while a session is otherwise
idle, but **does not surface them into the conversation** until the user's next turn — i.e.
functionally equivalent to no push, from the model/user's point of view.

---

## 6. Anything async/scheduled on the Anthropic side that carries external state into a session without the human prompting

**Yes — but it is a distinct, first-party Anthropic product, not an MCP server capability, and it
starts new sessions rather than waking existing ones.**

**Claude Code Routines** (research preview, first documented capability ~April 2026, per the
`experimental-cc-routine-2026-04-01` beta header): a saved Claude Code configuration (prompt +
repos + connectors + environment) that runs autonomously on Anthropic-managed cloud infrastructure
when triggered by:
- **Schedule** — cron, minimum interval **one hour**; also one-off future-timestamp runs.
- **API** — POST to a per-routine `/fire` endpoint with a bearer token; starts a **new session**
  and returns a session URL.
- **GitHub event** — PR/release webhooks from the installed Claude GitHub App; *"Claude Code
  doesn't reuse sessions across events, so two PR updates produce two independent sessions."*

Explicitly: *"Each run creates a new session alongside your other sessions"* — this is genuinely
autonomous, human-absent execution (*"there is no permission-mode picker and no approval prompts
during a run"*), but it is **not a wake of an existing idle conversation**; it is a fresh session
every time, and it is Anthropic's own product surface (Claude Code on the web/cloud), not
something a third-party remote MCP server can invoke on its own — the routine has to be
pre-configured by the user, and the fired prompt is explicitly *not* treated as live user input
(*"the fired prompt is not live user input and can't act as approval or consent for actions during
the run"*).
Source: [code.claude.com/docs/en/routines](https://code.claude.com/docs/en/routines), fetched 2026-08-30 (includes an explicit "Routines are in research preview" caveat).

A related, separate Anthropic product — **Claude Managed Agents webhooks** — has an *outbound*
direction (Anthropic → external app, e.g. `session.status_idled`) and an *inbound* direction
(external event → `/fire` a routine, i.e. the same mechanism as above, new session). Per secondary
analysis (hookdeck.com blog, dated post-announcement, not independently re-verified against a
primary Anthropic source in this pass): *"These webhooks start new runs — they do not inject
messages into existing conversations."*

**Verdict for Q6:** YES, an async/scheduled/webhook-triggered mechanism exists (Claude Code
Routines), and it can act without a human typing at trigger time. It is Anthropic's own
automation product, explicitly separate from MCP, and it always spawns an isolated new session —
it does not resume, inject into, or wake an existing idle conversation.

---

## What this means for a server that wants to "wake" a session

1. **No remote/hosted MCP server can, today, cause an existing idle Claude.ai / Claude Desktop /
   Claude Code / "cowork" session to act without the human having typed into it first.** This is
   confirmed by: (a) none of the three first-party clients declaring `sampling`; (b) only Claude
   Code declaring `elicitation`, and elicitation only fires mid-call, never against an idle
   session; (c) the MCP spec itself, at its newest (2026-07-28) revision, explicitly naming
   general server-initiated push/webhooks as **unshipped roadmap work**, not a current feature;
   and (d) direct, dated (2026-08), first-party testimony on Anthropic's own issue tracker that
   Claude Code's client *receives* inbound MCP notifications at the transport level but does
   *not* inject them into the model's context while idle — closed as `not_planned`.
2. **The one legitimate "acts without a human typing" path on the Claude side is Anthropic's own
   Routines product** (schedule/API/GitHub-webhook triggered), and it is architecturally a
   **new-session spawner**, not a wake primitive — useful for "do X periodically / on this
   external event," useless for "nudge the human's existing conversation." It also requires the
   user to have pre-authored the routine; a third-party MCP server cannot register one on its own
   behalf.
3. **If the design goal is "a remote MCP server should be able to re-engage a user proactively,"**
   the only two honest options today are: (a) rely on a genuinely out-of-band channel (email,
   Slack, push notification from your own backend) that gets the human to open a fresh turn
   themselves, or (b) if the user is on Claude Code specifically, have them pre-configure a
   Routine with an API trigger the server can `/fire` — which still surfaces as a **new** session,
   not a message dropped into their current one.
4. **This is a live, tracked, first-party gap, not a settled "no forever."** The MCP Triggers &
   Events Working Group has server-initiated push/webhooks as an explicit current-roadmap-period
   priority (as of the 2026-08-22 roadmap update), and Anthropic's own Den Delimarsky (MCP Core
   Maintainer) has personally triaged and consolidated multiple community feature requests asking
   for exactly this. A design that depends on this should treat it as "not available, actively
   requested, no committed ship date" — worth re-checking, not worth building against as a stable
   absence.

---

## Sources

Primary:
- [modelcontextprotocol.io/specification/versioning](https://modelcontextprotocol.io/specification/versioning) — current revision `2026-07-28`
- [modelcontextprotocol.io/specification/2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28) — spec overview, feature list
- [modelcontextprotocol.io/specification/2026-07-28/basic](https://modelcontextprotocol.io/specification/2026-07-28/basic) — statelessness, `_meta`, `MissingRequiredClientCapabilityError`
- [modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions](https://modelcontextprotocol.io/specification/2026-07-28/basic/patterns/subscriptions) — `subscriptions/listen`
- [modelcontextprotocol.io/specification/2026-07-28/deprecated](https://modelcontextprotocol.io/specification/2026-07-28/deprecated) — Sampling/Roots/Logging deprecated 2026-07-28
- [modelcontextprotocol.io/development/roadmap](https://modelcontextprotocol.io/development/roadmap) — server-initiated push named as unshipped roadmap item (updated 2026-08-22)
- [modelcontextprotocol.io/specification/2025-06-18/basic/transports](https://modelcontextprotocol.io/specification/2025-06-18/basic/transports) — GET/SSE unsolicited server push, session management (deployed-era spec)
- [modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle](https://modelcontextprotocol.io/specification/2025-06-18/basic/lifecycle) — capability negotiation (deployed-era spec)
- [modelcontextprotocol.io/specification/2025-06-18/basic/utilities](https://modelcontextprotocol.io/specification/2025-06-18/basic/utilities) — notification/message-pattern catalogue
- GitHub `modelcontextprotocol/modelcontextprotocol` PR [#2398](https://github.com/modelcontextprotocol/modelcontextprotocol/pull/2398) (merged 2026-03-14) — authoritative capability diff for Claude Code / Claude Desktop / Claude.ai
- GitHub `anthropics/claude-ai-mcp` issue [#153](https://github.com/anthropics/claude-ai-mcp/issues/153) — Claude.ai elicitation still unsupported (open, created 2026-04-06, updated 2026-08-12)
- GitHub `anthropics/claude-code` issue [#41110](https://github.com/anthropics/claude-code/issues/41110) — Desktop elicitation request (closed 2026-04-07, resolution unclear from public record)
- GitHub `anthropics/claude-code` issue [#36665](https://github.com/anthropics/claude-code/issues/36665) — "MCP server push notifications," closed `not_planned`, maintainer (Den Delimarsky, `localden`) consolidates into #35072
- GitHub `anthropics/claude-code` issue [#35072](https://github.com/anthropics/claude-code/issues/35072) — consolidated tracking issue; closed `not_planned` (updated 2026-08-02); contains the direct quote "Inbound notifications are received by the Claude Code CLI client today but never injected into the model's context — a truly-idle agent stays deaf until its next user turn"
- [claude.com/docs/connectors/custom/remote-mcp](https://claude.com/docs/connectors/custom/remote-mcp) — Claude.ai custom connector setup docs (no capability/lifetime detail)
- [platform.claude.com/docs/en/agents-and-tools/mcp-connector](https://platform.claude.com/docs/en/agents-and-tools/mcp-connector) — API MCP connector: tool-calls-only, stateless, beta header `mcp-client-2025-11-20`
- [claude.com/blog/bringing-mcp-2026-07-28-to-claude](https://claude.com/blog/bringing-mcp-2026-07-28-to-claude) (2026-07-28) — Anthropic's own migration announcement, "rolling out soon," no committed cutover date
- [code.claude.com/docs/en/routines](https://code.claude.com/docs/en/routines) — Claude Code Routines: schedule/API/GitHub triggers, always a new session, research preview
- GitHub `anthropics/claude-code` search: `2.1.76` changelog (elicitation support) — corroborated by X/Threads changelog mirrors and claudeupdates.dev (secondary, but internally consistent with the primary PR #2398 date)

Secondary (labelled, used only for corroboration):
- [hookdeck.com/blog/anthropic-managed-agent-webhooks](https://hookdeck.com/blog/anthropic-managed-agent-webhooks) — Managed Agents webhooks are new-session-only, not conversation injection
- Various changelog aggregator sites (claudeupdates.dev, aibuilderhub.dev, claude-world.com, gradually.ai) — consistent secondary corroboration of Claude Code 2.1.76 elicitation ship date
