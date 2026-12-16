# Security design — 1-click WhatsApp Agents setup

The WhatsApp agent API key is a password: whoever holds it can read and
reply in that user's agent chat. The setup flow is designed so the key is
exposed as little as possible.

## One-time private link

- Instinct's backend mints a link per user: `/connect?t=<token>`.
  The token is 32 random bytes; only its **SHA-256 hash** is stored
  server-side, with a **15-minute TTL**.
- The link is **single-use**: the token record is deleted the moment
  setup succeeds (and on expiry). Reopening it shows "already used".
- Minting/disconnect endpoints require an admin secret and are never
  exposed to users directly.

## Key handling

- The user pastes the key into a password field on an HTTPS page; it is
  POSTed once to `/api/connect`, verified with one WhatsApp API call,
  then **encrypted with AES-256-GCM** (master key held as a Worker
  secret) and stored as ciphertext + IV only.
- The plaintext key is **never logged**, never returned in any response,
  never put in URLs, and error messages never echo it.
- The setup page clears the input immediately after submit and sets
  `Cache-Control: no-store`.

## Disconnect / revocation

- Saying **"disconnect WhatsApp agent"** in the chat deletes the stored
  ciphertext immediately and confirms in-chat.
- Users can also remove the agent or regenerate the key anytime in
  WhatsApp `Settings > Agents` — a regenerated/removed key makes the
  stored copy useless.
- Production TODO: detect repeated poll auth failures and prompt the
  user to reconnect instead of retrying forever.

## Honest limits

- Agent chats are **not end-to-end encrypted** (Meta manages them) and
  are creator-only: no groups, no other chats, max 5 agents/account.
- Availability of `Settings > Agents` is limited by country/account.
- Payload shapes follow developer-manual reports; verify against the
  official manual / a real key before production.
- This prototype is not affiliated with Instinct or Meta.
