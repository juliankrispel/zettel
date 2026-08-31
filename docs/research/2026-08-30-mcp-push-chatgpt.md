# Can a remote/hosted MCP server wake a ChatGPT session without the human typing first?

Research date: 2026-08-30. Scope: chatgpt.com / ChatGPT clients as MCP *host*, connecting
to third-party remote MCP servers (Developer Mode custom connectors / Apps SDK), not
OpenAI's own Responses API as an MCP *client* library for developers building their own apps.

---

## 1. Connector support

**What kinds of remote MCP servers, which surfaces, which tiers.**

- ChatGPT has three related but distinct connector surfaces:
  - **OpenAI-maintained Connectors** (Gmail, Google Calendar/Drive, Dropbox, Microsoft
    Teams/Outlook/SharePoint, Slack, GitHub, etc.) — OpenAI-authored MCP wrappers around
    those services.
  - **Developer Mode custom connectors** — point ChatGPT at *any* remote MCP server
    (public HTTPS endpoint, Streamable HTTP or SSE, OAuth or no-auth). This is the
    "can I point ChatGPT at my own hosted MCP server" surface.
  - **Apps SDK** — the framework third parties use to *build* an MCP server (with UI
    widgets) that shows up as an "app" inside ChatGPT; it is the producer side of the
    same Developer Mode connector mechanism.
- **Surfaces**: Developer Mode is **web only** — "No — web only" is the explicit FAQ
  answer on mobile availability. **Agent mode does not use custom apps** ("Agent mode
  will not use custom apps"); Deep Research can use custom connectors, but only for
  read/fetch, not write.
- **Tiers**: Developer Mode (custom MCP connectors generally) requires Plus, Pro,
  Business, Enterprise, or Edu — not available on Free. Within that, **full read+write
  MCP support is Business/Enterprise/Edu**; **Pro is read/fetch only** in developer mode
  (no write actions). Team-tier wording is inconsistent across OpenAI's own pages
  (one source lists Team among eligible plans for event-triggered tasks; the Developer
  Mode article's tier table does not mention Team for full MCP).

**Verdict: YES** — ChatGPT can connect to arbitrary remote MCP servers via Developer
Mode custom connectors, web surface only, gated by plan tier and by whether write
actions are allowed.

Sources:
- Developer mode and MCP apps in ChatGPT (OpenAI Help Center), fetched via proxy 2026-08-30: https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta
- Apps in ChatGPT / Connectors (OpenAI Help Center): https://help.openai.com/en/articles/11487775-connectors-in-chatgpt
- Build with the Apps SDK (OpenAI Help Center): https://help.openai.com/en/articles/12515353-build-with-the-apps-sdk
- MCP and Connectors (OpenAI API/Responses docs): https://developers.openai.com/api/docs/guides/tools-connectors-mcp

---

## 2. Server → client notifications

**Does ChatGPT's MCP client accept server-initiated JSON-RPC notifications, and are they
surfaced?**

- **Progress notifications (`notifications/progress`)**: explicitly and officially
  **not supported**. OpenAI staff on the OpenAI Developer Community forum, in response
  to a developer report that ChatGPT never sends a `progressToken` with tool calls:
  - 2026-01-08: *"We reviewed your request and can confirm that progress notification is
    not a supported feature yet."*
  - 2026-05-31 (reconfirmed, same thread): *"This isn't supported in ChatGPT right now
    ... ChatGPT doesn't currently expose/render MCP notifications/progress."*
  Recommended workaround from OpenAI: don't rely on progress; return fast and use a
  poll-for-result ("MCP Tasks") pattern instead.
- **`notifications/tools/list_changed`, `notifications/resources/updated`,
  `notifications/message` (logging)**: no OpenAI documentation states these are
  supported. The Apps SDK reference and changelog are silent on all of them — the only
  "notification" vocabulary in OpenAI's own docs is the **Apps SDK UI channel**
  (`ui/notifications/tool-input`, `ui/notifications/tool-result`), which is a
  postMessage/iframe protocol *inside an already-rendered widget during an active tool
  call*, not a general MCP server→client notification channel that can arrive between
  turns.
- Corroborating (secondary) community data point: a widely cited MCP-client capability
  matrix (apify/mcp-client-capabilities on GitHub) marks ChatGPT ❌ for the capabilities
  it tracks generally (sampling, elicitation, roots, discovery), consistent with the
  progress-notification finding, though that repo's table does not carry a dedicated
  notifications column, so it is corroboration only, not itself proof for notifications.

**Verdict:**
- Spec permits it: **YES** (Streamable HTTP explicitly allows the server to send
  `notifications` on the open POST/GET SSE stream, independent of the request that's
  being answered — see §5).
- Client declares/supports it: **NO** for progress notifications (official, dated,
  explicit). **UNKNOWN but leaning NO** for `list_changed` / `resources/updated` /
  logging — OpenAI's docs simply never mention them, and independent developer reports
  of "surprise" server-side state changes not being picked up (e.g. a report that a
  remote MCP app's tools "silently drop" from an old conversation's tool manifest,
  requiring a fresh conversation) are more consistent with ChatGPT re-deriving tool
  manifests per-turn than with it listening for `list_changed` events.
- Surfaced to model or user: **NO** evidence found of any case; the one closely
  documented notification type (progress) is confirmed dropped/unrendered by OpenAI
  itself.

Sources:
- "Progress Notifications Not Working in ChatGPT (MCP TS SDK 1.20.0)" — OpenAI Developer
  Community, OpenAI-staff replies dated 2026-01-08 and 2026-05-31: https://community.openai.com/t/progress-notifications-not-working-in-chatgpt-mcp-ts-sdk-1-20-0/1367559
- Apps SDK Reference (OpenAI Developers), fetched 2026-08-30 — documents only the UI
  `ui/notifications/*` postMessage channel: https://developers.openai.com/apps-sdk/reference
- Apps SDK / Plugin UI changelog (OpenAI Developers), fetched 2026-08-30 — no entries
  for MCP-level notifications support: https://developers.openai.com/apps-sdk/changelog/
- (Secondary, corroboration only) apify/mcp-client-capabilities, GitHub, accessed
  2026-08-30: https://github.com/apify/mcp-client-capabilities
- (Secondary, corroboration only) "Remote MCP app tools silently dropped from a
  conversation's tool manifest in long/old chats" — OpenAI Developer Community: https://community.openai.com/t/remote-mcp-app-tools-silently-dropped-from-a-conversations-tool-manifest-in-long-old-chats-model-can-name-them-but-cannot-call-them/1383851

---

## 3. Sampling (`sampling/createMessage`)

- No OpenAI primary documentation (Help Center, Apps SDK reference, Apps SDK changelog,
  MCP/Connectors guide) mentions ChatGPT declaring or handling the `sampling`
  capability at all.
- Secondary corroboration: apify/mcp-client-capabilities marks ChatGPT ❌ for sampling.
- This is consistent with product logic: sampling lets a *server* ask the *client's*
  model to run a completion — a capability that mainly matters for developer-facing MCP
  hosts (IDEs, agent frameworks), and OpenAI has not announced it for ChatGPT.

**Verdict: NO** (declared/supported) by secondary corroboration; primary docs are
**UNKNOWN** (silent, not a denial) — flagged as inferred-NO, not confirmed-NO, since no
OpenAI source directly states "ChatGPT does not support sampling."

Sources:
- Apps SDK Reference (OpenAI Developers), fetched 2026-08-30 (no sampling capability
  documented): https://developers.openai.com/apps-sdk/reference
- (Secondary) apify/mcp-client-capabilities, GitHub: https://github.com/apify/mcp-client-capabilities

---

## 4. Elicitation (`elicitation/create`)

- Same situation as sampling: no OpenAI primary doc states ChatGPT declares or handles
  `elicitation/create`. The only "ask the user for input" flow OpenAI documents is
  **inside a tool's own widget UI** (a rendered iframe component built by the connector
  author using Apps SDK primitives), which is a completely different mechanism from the
  MCP-native `elicitation` client capability — it requires the connector to have shipped
  a widget, and it only runs *during* an active tool call the user already triggered.
- Secondary corroboration: apify/mcp-client-capabilities marks ChatGPT ❌ for elicitation
  (both form and URL modes).

**Verdict: NO** (declared/supported) by secondary corroboration; primary docs
**UNKNOWN** (silent) for the same reason as sampling.

Sources:
- Apps SDK Reference (OpenAI Developers), fetched 2026-08-30: https://developers.openai.com/apps-sdk/reference
- (Secondary) apify/mcp-client-capabilities, GitHub: https://github.com/apify/mcp-client-capabilities
- MCP spec, Elicitation (client feature definition, for what the spec permits):
  https://modelcontextprotocol.io/specification/draft/client/elicitation

---

## 5. Transport: does ChatGPT hold a connection open between turns?

- **MCP spec (Streamable HTTP)** permits a server to hold a GET/SSE stream open
  indefinitely and push `notifications`/`requests` on it "at any time" that are
  unrelated to any concurrently-running client request — i.e., the spec has a real
  server-push mechanism *if* a long-lived stream exists.
- **Observed ChatGPT behavior is the opposite of long-lived.** Multiple independently
  reported developer accounts describe ChatGPT establishing a **brand-new MCP session
  for every single tool call** — a fresh `InitializeRequest`, a fresh `Mcp-Session-Id`,
  then session teardown — rather than keeping one session for the conversation the way
  Claude's MCP client does. One write-up puts session lifetime at "roughly one second —
  just long enough to shake hands, call a tool, and disappear." A separate OpenAI
  Developer Community thread (Nov–Dec 2025) reports ChatGPT reconnecting via a fresh SSE
  GET after ~1–2 hours idle, consistent with no connection being held open across idle
  periods, let alone across conversation turns.
- No OpenAI primary doc states or denies persistent connections; this entire finding
  rests on developer-observed behavior (secondary, but converging from multiple
  independent reports).

**Verdict:**
- Spec permits a persistent push channel: **YES**.
- Client declares/uses one: **UNKNOWN from primary docs** (not addressed).
- Observed real behavior: **NO** — connections are short-lived, opened fresh per tool
  call/turn and torn down after, which structurally forecloses an out-of-turn push:
  there is no standing connection for a server to push a notification down when nobody
  is mid-turn.

Sources:
- MCP Specification 2025-06-18, Streamable HTTP transport (spec permits server push on
  an open stream): https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- (Secondary) "ChatGPT Creates a New MCP Session for Every Tool Call. Claude Doesn't." —
  dev.to, accessed 2026-08-30: https://dev.to/cptrodgers/why-your-mcp-apps-feels-slower-on-chatgpt-than-claude-44hf
- (Secondary) "Stateless Streamable HTTP MCP Server: ... reconnect loop after long idle"
  — OpenAI Developer Community, posts Nov 25 2025 – Dec 10 2025: https://community.openai.com/t/stateless-streamable-http-mcp-server-token-refresh-works-after-short-idle-but-reconnect-loop-after-long-idle/1367543

---

## 6. Any async/background mechanism at all

- **ChatGPT Scheduled Tasks** is the one real async surface, and it is important but
  narrower than "an MCP server can wake a session":
  - **Timer-based tasks**: user sets a cron-like schedule; ChatGPT runs the task on its
    own clock. This is OpenAI-initiated polling, not a server push — an MCP server the
    task calls has no way to *change when* the task runs; it only returns data when
    asked.
  - **Event-triggered (webhook-based) tasks**, available in the "Work" surface: these
    *do* run without the user typing, triggered by "supported Gmail, Slack, or GitHub
    activity" (new Gmail message matching a filter, new Slack channel message, GitHub PR
    activity). Rate-limited to 30/hour, 720/day across all a user's event-triggered
    tasks. **Critically, this is explicitly scoped to OpenAI's own built-in Gmail/
    Slack/GitHub connectors** — no OpenAI documentation extends this webhook trigger
    surface to arbitrary custom/Developer-Mode MCP connectors. A hosted third-party MCP
    server cannot register itself as a webhook trigger source the way Gmail/Slack/GitHub
    can.
  - When a task (of either kind) runs, its output reaches the user via **push/email
    notification** (configurable in Settings > Notifications), not by silently
    "notifying" the model mid-conversation — it produces a new, separate conversation
    turn the user then opens.
  - Tasks are also documented as **not able to trigger further downstream external
    action**: "Tasks run inside ChatGPT only. They don't connect to external apps, send
    emails, or trigger downstream actions... you can't trigger downstream workflows" —
    this is about tasks pushing *out*, but it underscores the same architecture: Tasks
    is a bounded, OpenAI-controlled scheduler/webhook-relay, not a general inbound
    channel a third party's server can address.
- No other background/async mechanism was found: no ChatGPT "background agent mode"
  independent of Tasks, no documented webhook-into-conversation API for arbitrary
  connectors, no push-notification API exposed to MCP server authors.

**Verdict: PARTIAL YES, but not for a custom/hosted MCP server.** Async triggering into
a ChatGPT session without the user typing **does exist** (event-triggered Tasks), but
it is a closed system limited to OpenAI's own Gmail/Slack/GitHub connectors on the
"Work" tier — not a hook a third-party remote MCP server can plug into.

Sources:
- Scheduled tasks in ChatGPT (OpenAI Help Center), fetched via proxy 2026-08-30: https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt

---

## What this means for a server that wants to wake a session

Putting the six findings together, for **a hosted/remote MCP server that is not one of
OpenAI's own Gmail/Slack/GitHub connectors** (i.e., the "renudge" design case — a
custom server wanting to reach into an existing or dormant ChatGPT session):

1. There is no supported way to **push into an existing/dormant session**: sessions are
   torn down per tool call (§5), so there is usually no open connection to push through
   even if the client honored notifications — and the one notification type OpenAI has
   spoken about directly (progress) is confirmed unsupported (§2).
2. Sampling and elicitation — the two MCP primitives that would let a server ask the
   client's model to act, or prompt the user, mid-flow — show no evidence of being
   declared by ChatGPT (§3, §4). A widget's own in-tool-call UI is not a substitute: it
   only exists while the user is already actively invoking that tool.
3. The only real "wakes a session without a prior human keystroke" mechanism (§6,
   event-triggered Tasks) is closed to third-party MCP servers by design — it is scoped
   to OpenAI-built Gmail/Slack/GitHub connectors and gated to the "Work" surface.
4. **Net: for a custom/hosted MCP server today (2026-08-30), there is no supported
   mechanism to cause a ChatGPT session to produce a turn, notify the user, or process
   anything without the human typing into the chat first.** The one asynchronous path
   that exists in the product (event-triggered Tasks) is not extensible to arbitrary
   MCP servers per any documentation found; everything else in ChatGPT's MCP client is
   structurally pull-only, driven by the human's own message and a short-lived,
   per-call connection.
5. Design implication: a "renudge"-style feature that depends on a hosted MCP server
   proactively resurfacing something in ChatGPT cannot be built purely with MCP against
   ChatGPT today. The closest available lever is registering as (or piggybacking on) an
   OpenAI-native event-triggered connector class (Gmail/Slack/GitHub) if the use case
   can be reframed around one of those three, or falling back to an out-of-band channel
   (email/push notification the user reads and re-opens ChatGPT themselves) — which is
   exactly the shape Scheduled Tasks itself uses to notify.

---

## Sources (full list)

Primary:
- Developer mode and MCP apps in ChatGPT — OpenAI Help Center (fetched via proxy 2026-08-30): https://help.openai.com/en/articles/12584461-developer-mode-apps-and-full-mcp-connectors-in-chatgpt-beta
- Apps in ChatGPT / Connectors — OpenAI Help Center: https://help.openai.com/en/articles/11487775-connectors-in-chatgpt
- Scheduled tasks in ChatGPT — OpenAI Help Center (fetched via proxy 2026-08-30): https://help.openai.com/en/articles/10291617-scheduled-tasks-in-chatgpt
- Build with the Apps SDK — OpenAI Help Center: https://help.openai.com/en/articles/12515353-build-with-the-apps-sdk
- MCP and Connectors — OpenAI API / Responses docs: https://developers.openai.com/api/docs/guides/tools-connectors-mcp
- Building MCP servers for plugins and API integrations — OpenAI Developers: https://developers.openai.com/api/docs/mcp
- Apps SDK Reference — OpenAI Developers (fetched 2026-08-30): https://developers.openai.com/apps-sdk/reference
- Apps SDK / Plugin UI changelog — OpenAI Developers (fetched 2026-08-30): https://developers.openai.com/apps-sdk/changelog/
- "Progress Notifications Not Working in ChatGPT" — OpenAI Developer Community, OpenAI-staff replies dated 2026-01-08 and 2026-05-31 (treated as near-primary: official OpenAI staff statements): https://community.openai.com/t/progress-notifications-not-working-in-chatgpt-mcp-ts-sdk-1-20-0/1367559
- MCP Specification 2025-06-18, Streamable HTTP transport: https://modelcontextprotocol.io/specification/2025-06-18/basic/transports
- MCP Specification (draft), Elicitation: https://modelcontextprotocol.io/specification/draft/client/elicitation

Secondary (corroboration only, labelled as such throughout):
- apify/mcp-client-capabilities (GitHub index of MCP client capability support), accessed 2026-08-30: https://github.com/apify/mcp-client-capabilities
- "ChatGPT Creates a New MCP Session for Every Tool Call. Claude Doesn't." — dev.to, accessed 2026-08-30: https://dev.to/cptrodgers/why-your-mcp-apps-feels-slower-on-chatgpt-than-claude-44hf
- "Stateless Streamable HTTP MCP Server: ... reconnect loop after long idle" — OpenAI Developer Community thread, Nov 25 2025 – Dec 10 2025: https://community.openai.com/t/stateless-streamable-http-mcp-server-token-refresh-works-after-short-idle-but-reconnect-loop-after-long-idle/1367543
- "Remote MCP app tools silently dropped from a conversation's tool manifest in long/old chats" — OpenAI Developer Community: https://community.openai.com/t/remote-mcp-app-tools-silently-dropped-from-a-conversations-tool-manifest-in-long-old-chats-model-can-name-them-but-cannot-call-them/1383851
