# Instinct × WhatsApp Agent Connector (prototype)

A small, working prototype that brings an AI agent back into WhatsApp through
WhatsApp's **personal Agent Platform** (`Settings > Agents`), after Meta
removed general-purpose assistants like Instinct from the WhatsApp Business
API in most countries on **14 December 2026** (it remains on WhatsApp only in
Europe, Brazil and Türkiye).

Built by Krishna Vijay, an Instinct user, as a demo to offer the Instinct team.
It is **not** affiliated with Instinct or Meta.

## How it works

```
┌────────────────┐   user creates agent,     ┌──────────────────────┐
│  WhatsApp app  │   copies API key          │  This connector      │
│ Settings>Agents│ ────────────────────────► │  (polls + replies)   │
└───────┬────────┘                           └──────────┬───────────┘
        │  agent chat (1:1, only the creator)           │ message text
        │                                               ▼
        │  GET  /agent/v1/updates            ┌──────────────────────┐
        │ ◄──────────────────────────────────│  Backend             │
        │  POST /agent/v1/messages           │  echo (demo)   OR    │
        │ ──────────────────────────────────►│  Instinct runtime    │
        └────────────────────────────────────└──────────────────────┘
```

1. The user creates an agent in WhatsApp (`Settings > Agents > Add an agent`)
   and gets an API key. The agent appears as its own chat in their chat list.
2. This connector long-polls `GET https://api.whatsapp.com/agent/v1/updates`
   with that key.
3. Each incoming text is forwarded to a pluggable backend.
4. The backend's reply is posted back with `POST /agent/v1/messages`.

## Run the demo (no keys, no network)

```bash
python3 connector.py --demo     # simulated chat loop
python3 test_connector.py       # 4 small tests
```

Python 3, standard library only.

## Run it for real (echo backend)

1. In WhatsApp: **Settings → Agents → Add an agent**, name it (e.g.
   "Instinct"), tap **Add**. Copy the API key (also under the agent chat's
   **Chat info → API key**).
2. ```bash
   WHATSAPP_AGENT_API_KEY=<your key> python3 connector.py --backend echo
   ```
3. Message your new agent chat in WhatsApp — the demo backend replies.

Never paste the key into chats or commit it. Treat it like a password:
anyone holding it can read and reply in that agent chat. Regenerate it in
WhatsApp if it leaks.

## 1-click self-setup (Tab-style)

`setup/index.html` + `worker/worker.js` add a hosted, no-install flow —
the same shape other agents (e.g. Tab) shipped after the Business API
cutoff:

1. User asks Instinct to connect WhatsApp; Instinct's backend mints a
   **private one-time link** (`POST /api/links`) and sends it over an
   existing channel (app / iMessage / Telegram).
2. User updates WhatsApp, goes to **Settings → Agents → Add an agent**,
   names it **Instinct**, copies the API key.
3. User pastes the key into the setup page. The Worker verifies it,
   stores it **AES-GCM-encrypted**, and the link **deletes itself**.
4. A cron poller forwards messages to the backend (demo echo today,
   Instinct stub ready) and posts replies back. Saying
   **"disconnect WhatsApp agent"** in chat deletes the stored key.

Deploy sketch: `cd worker && wrangler deploy` after creating the two KV
namespaces and setting `MASTER_KEY_B64` / `ADMIN_SECRET` secrets (see
`worker/wrangler.toml`). Security design: [SECURITY.md](SECURITY.md).

## Honest limits (read before promising anything)

- **Limited availability.** WhatsApp's Help Center says third-party agents are
  available only in limited countries/accounts; if `Settings > Agents` is
  missing, the account doesn't have it yet. Some December 2026 reports say
  adding *new* agents was paused while existing ones keep working — this
  could not be confirmed from an official page, so treat availability as
  uncertain and check on the actual phone.
- **Creator-only.** The agent can only chat with the person who created it.
  It cannot join groups, message contacts, or read other chats. This is a
  personal channel, not a replacement for the old Business API presence.
- **5 agents max** per WhatsApp account.
- **Not end-to-end encrypted.** Agent conversations are managed by a Meta
  service; WhatsApp states they are not E2E encrypted.
- **Rate limits** (per developer-manual reports): ~15 update polls/min,
  ~12 sends/min, text up to 4,096 characters. The connector respects the
  poll limit; production needs send-queueing too.
- **Payload shapes are unverified.** Endpoint paths, auth style and limits
  come from reports of Meta's Agent Platform Developer Manual (v1,
  25 Aug 2026) and open-source clients built against it — the manual itself
  was not publicly fetchable during this research. Verify field names
  against the official manual / a real key before production.

## What the Instinct team would need to productionize

1. **An internal message endpoint.** Instinct has no public developer API
   (checked Dec 2026). The `InstinctBackend` class in `connector.py` is a
   stub with a marked TODO: point it at an internal endpoint that accepts
   `{user_id, text, channel}` and returns the agent's reply. That is the
   only Instinct-side piece this prototype cannot supply.
2. **Key onboarding UX.** Each user creates their own WhatsApp agent and
   pastes the key into Instinct once (secure vault storage, like Instinct's
   existing connected-services flow). One poller per user, or a sharded
   poller fleet keyed by agent id.
3. **Media + voice.** This prototype is text-only. The platform reportedly
   supports media download/upload; Instinct's voice-note and image flows
   would need those paths.
4. **Reliability.** Offset persistence across restarts, dedupe by message id,
   backoff on 429/5xx, send queueing under the 12/min limit, key-revocation
   detection (prompt user to regenerate).
5. **Policy check.** Confirm with Meta that a user-connected personal agent
   operated by a company backend is within the Third Party Agents terms —
   the whole point is to use the sanctioned personal-agent door, not to
   route around the Business API ban.

## Sources

- WhatsApp Help Center, "How to add, remove, and manage third-party agents"
  — Settings > Agents flow, API key, 5-agent limit, limited countries:
  https://faq.whatsapp.com/1022679690578731/?cms_platform=iphone
- Reports of the WhatsApp Agent Platform Developer Manual v1 (25 Aug 2026):
  base URL `https://api.whatsapp.com/agent/v1`, `GET /updates`,
  `POST /messages`, rate limits, creator-only 403 behaviour:
  https://www.clawmessenger.com/blog/whatsapp-ai-ban and the open-source
  client https://pkg.go.dev/github.com/quailyquaily/mistermorph@v0.3.117/internal/whatsappapi
- Instinct removal from WhatsApp (14 Dec 2026, except Europe/Brazil/Türkiye)
  and Settings > Agents as the remaining door:
  https://enjoy.dev/blog/whatsapp-ai-agents-december-14/
- Instinct has no public developer API / docs (checked Dec 2026); some
  accounts have MCP *connections* (Instinct as MCP client) in settings:
  https://velofy.co/research/papers/instinct-agent/ ,
  https://docs.speechischeap.com/mcp/instinct.md

Anything not listed above (exact JSON field names, media limits, whether
adding agents is currently paused) is marked unverified in the code/README
and should be confirmed against official docs or a live key.
