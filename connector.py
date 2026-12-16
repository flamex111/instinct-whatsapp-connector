#!/usr/bin/env python3
"""
WhatsApp Agent connector prototype for Instinct.

What this does
--------------
Polls WhatsApp's personal Agent Platform API (Settings > Agents in WhatsApp,
API key per agent) for new messages, forwards each message to a pluggable
backend, and posts the backend's reply back into the same WhatsApp agent chat.

Backends
--------
- echo    : demo backend, replies with a canned Instinct-style message.
            Works with no keys at all in --demo mode.
- instinct: STUB. Instinct (instinct.com, Spear Street Technology) has no
            public developer API as of Dec 2026, so there is no official
            endpoint to forward to yet. The stub shows exactly where the
            Instinct team would plug in their internal message endpoint.

Usage
-----
  python3 connector.py --demo                 # no keys needed, simulated chat
  WHATSAPP_AGENT_API_KEY=... python3 connector.py --backend echo
  WHATSAPP_AGENT_API_KEY=... python3 connector.py --backend instinct --once

Environment
-----------
  WHATSAPP_AGENT_API_KEY   key from WhatsApp Settings > Agents > (agent) > API key
  WHATSAPP_AGENT_BASE_URL  default https://api.whatsapp.com/agent/v1
  INSTINCT_API_URL         (stub) internal Instinct endpoint, when it exists
  INSTINCT_API_KEY         (stub) Instinct-side credential, when it exists

Never hard-code keys. Never commit a real key.
"""

import argparse
import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request

BASE_URL = os.environ.get("WHATSAPP_AGENT_BASE_URL", "https://api.whatsapp.com/agent/v1")
MAX_TEXT = 4096          # per developer-manual reports
POLL_LIMIT_PER_MIN = 15  # GET /updates
SEND_LIMIT_PER_MIN = 12  # POST /messages


# --------------------------------------------------------------------------
# Backends: reply(text, sender_id) -> str
# --------------------------------------------------------------------------
class EchoBackend:
    """Demo backend so the full loop can be shown without Instinct access."""

    name = "echo (demo)"

    def reply(self, text, sender_id=None):
        lowered = text.lower()
        if any(w in lowered for w in ("hi", "hello", "hey")):
            return ("Hey! I'm Instinct, back in your WhatsApp through the "
                    "Settings > Agents connector. Ask me to book, buy, "
                    "call or follow up on something.")
        if "book" in lowered:
            return ("On it — in the real Instinct backend this is where I'd "
                    "check your calendar and make the booking, then confirm "
                    "here. (Demo reply: no booking was made.)")
        return (f"Got it: \"{text}\" — demo backend here. In production this "
                "message goes to Instinct's agent runtime and its real "
                "answer comes back to this chat.")


class InstinctBackend:
    """
    STUB — the one place Instinct's team needs to fill in.

    Instinct has no public API today, so this raises unless INSTINCT_API_URL
    is set. When Instinct exposes an internal endpoint (or an MCP-based
    channel), implement reply() as:

        POST $INSTINCT_API_URL
        Authorization: Bearer $INSTINCT_API_KEY
        {"user_id": <mapped Instinct user>, "text": text, "channel": "whatsapp-agent"}

    and return the agent's reply text. User mapping: the WhatsApp agent key
    is per-user (each person creates their own agent), so in production each
    Instinct user would paste their WhatsApp agent key into Instinct once,
    and Instinct's servers would run one poller per user (or a shared
    poller fleet keyed by agent id).
    """

    name = "instinct (stub)"

    def __init__(self):
        self.url = os.environ.get("INSTINCT_API_URL", "")
        self.key = os.environ.get("INSTINCT_API_KEY", "")

    def reply(self, text, sender_id=None):
        if not self.url:
            raise RuntimeError(
                "Instinct backend is a stub: set INSTINCT_API_URL to "
                "Instinct's internal message endpoint (does not exist "
                "publicly yet). Use --backend echo for the demo."
            )
        payload = json.dumps(
            {"user_id": sender_id, "text": text, "channel": "whatsapp-agent"}
        ).encode()
        req = urllib.request.Request(
            self.url,
            data=payload,
            method="POST",
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.key}",
            },
        )
        with urllib.request.urlopen(req, timeout=120) as resp:
            data = json.loads(resp.read().decode())
        # TODO(instinct): match the real response shape.
        return data.get("reply") or data.get("text") or ""


# --------------------------------------------------------------------------
# WhatsApp Agent Platform client
# --------------------------------------------------------------------------
class WhatsAppAgentClient:
    def __init__(self, api_key, base_url=BASE_URL):
        if not api_key:
            raise ValueError("WHATSAPP_AGENT_API_KEY is not set")
        self.api_key = api_key
        self.base_url = base_url.rstrip("/")

    def _request(self, method, path, params=None, body=None):
        url = self.base_url + path
        if params:
            url += "?" + urllib.parse.urlencode(params)
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(
            url,
            data=data,
            method=method,
            headers={
                "Authorization": f"Bearer {self.api_key}",
                "Content-Type": "application/json",
            },
        )
        try:
            with urllib.request.urlopen(req, timeout=30) as resp:
                raw = resp.read().decode()
                if resp.status == 204 or not raw:
                    return None  # long-poll timeout: nothing new
                return json.loads(raw)
        except urllib.error.HTTPError as e:
            detail = e.read().decode(errors="replace")[:500]
            raise RuntimeError(f"WhatsApp API {method} {path} -> HTTP {e.code}: {detail}")

    def get_updates(self, offset=0, limit=20, timeout=25):
        """Long-poll for new messages. Returns dict or None if nothing new."""
        return self._request(
            "GET", "/updates",
            params={"offset": offset, "limit": limit, "timeout": timeout},
        )

    def send_text(self, user_id, text, reply_to=None):
        """Send a text reply. Only the agent's creator can be messaged."""
        body = {"to": user_id, "type": "text", "text": {"body": text[:MAX_TEXT]}}
        if reply_to:
            body["context"] = {"message_id": reply_to}
        return self._request("POST", "/messages", body=body)


def extract_text_messages(updates):
    """Yield (sender_id, message_id, text) from an updates payload.

    Payload shape follows developer-manual reports / open-source clients;
    verify against the official manual before production use.
    """
    if not updates:
        return
    for msg in updates.get("messages", []):
        if msg.get("type") != "text":
            continue
        body = (msg.get("text") or {}).get("body", "").strip()
        if body:
            yield msg.get("from"), msg.get("id"), body


# --------------------------------------------------------------------------
# Main loop / demo
# --------------------------------------------------------------------------
def run_polling(client, backend, once=False):
    offset = 0
    min_poll_gap = 60.0 / POLL_LIMIT_PER_MIN
    print(f"Connector running: backend={backend.name}, base={client.base_url}")
    print("Waiting for messages in your WhatsApp agent chat... (Ctrl+C to stop)")
    while True:
        started = time.time()
        updates = client.get_updates(offset=offset)
        if updates:
            offset = updates.get("next_offset", offset)
            for sender, msg_id, text in extract_text_messages(updates):
                print(f"  <- {sender}: {text}")
                reply = backend.reply(text, sender_id=sender)
                client.send_text(sender, reply, reply_to=msg_id)
                print(f"  -> {reply[:120]}")
        if once:
            return
        elapsed = time.time() - started
        if elapsed < min_poll_gap:
            time.sleep(min_poll_gap - elapsed)


def run_demo(backend):
    """Simulated chat loop. No keys, no network."""
    print("DEMO MODE — simulated WhatsApp agent chat (no keys, no network)\n")
    fake_updates = {
        "next_offset": 3,
        "messages": [
            {"from": "demo-user", "id": "wamid.demo1", "type": "text",
             "text": {"body": "hey, are you back on WhatsApp?"}},
            {"from": "demo-user", "id": "wamid.demo2", "type": "text",
             "text": {"body": "book a table for 2 tomorrow at 8pm"}},
            {"from": "demo-user", "id": "wamid.demo3", "type": "text",
             "text": {"body": "remind me to call mom on Sunday"}},
        ],
    }
    for sender, msg_id, text in extract_text_messages(fake_updates):
        print(f"WhatsApp user : {text}")
        print(f"Instinct reply: {backend.reply(text, sender_id=sender)}\n")
    print("Demo OK: message in -> backend -> reply out, the full connector loop.")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[1])
    parser.add_argument("--demo", action="store_true",
                        help="run simulated chat, no keys needed")
    parser.add_argument("--backend", choices=["echo", "instinct"], default="echo")
    parser.add_argument("--once", action="store_true",
                        help="poll once and exit (for testing)")
    args = parser.parse_args(argv)

    backend = EchoBackend() if args.backend == "echo" else InstinctBackend()

    if args.demo:
        run_demo(backend)
        return 0

    api_key = os.environ.get("WHATSAPP_AGENT_API_KEY", "")
    if not api_key:
        print("Set WHATSAPP_AGENT_API_KEY (WhatsApp Settings > Agents > "
              "your agent > API key), or run with --demo.", file=sys.stderr)
        return 2
    client = WhatsAppAgentClient(api_key)
    try:
        run_polling(client, backend, once=args.once)
    except KeyboardInterrupt:
        print("\nStopped.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
