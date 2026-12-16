/**
 * Instinct × WhatsApp Agents — 1-click self-setup Worker (prototype).
 *
 * Flow (Tab-style):
 *   1. Instinct sends the user a private one-time link:
 *        https://<this-worker>/connect?t=<one-time-token>
 *      (minted by POST /api/links, called by Instinct's backend only)
 *   2. User creates the agent in WhatsApp (Settings > Agents > Add an
 *      agent, name "Instinct"), copies the API key, pastes it into the
 *      setup page.
 *   3. POST /api/connect validates + burns the one-time token, encrypts
 *      the WhatsApp key with AES-GCM (master secret), stores ciphertext.
 *      The plaintext key is never logged and never returned.
 *   4. A cron trigger polls WhatsApp's Agent API per connected user,
 *      forwards text to the backend (demo echo, or Instinct stub), and
 *      posts the reply back into the agent chat.
 *   5. User says "disconnect WhatsApp agent" in chat (or calls
 *      POST /api/disconnect) -> stored key is deleted immediately.
 *
 * Bindings (see wrangler.toml):
 *   KV: SETUP_TOKENS  — sha256(token) -> {userId, exp}, TTL, single-use
 *   KV: CONNECTIONS   — userId -> {ciphertext, iv, offset, createdAt}
 *   Secret: MASTER_KEY_B64   — 32-byte AES-GCM key, base64
 *   Secret: ADMIN_SECRET     — guards POST /api/links (Instinct backend)
 *   Vars:   WHATSAPP_AGENT_BASE_URL (default https://api.whatsapp.com/agent/v1)
 *           INSTINCT_API_URL / INSTINCT_API_KEY (stub, when they exist)
 *
 * SECURITY: never console.log keys/tokens. Errors return generic text.
 */

const WA_BASE_DEFAULT = "https://api.whatsapp.com/agent/v1";
const TOKEN_TTL_SECONDS = 15 * 60;
const MAX_TEXT = 4096;

// ---------- small helpers ----------
const enc = new TextEncoder();
const dec = new TextDecoder();

function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
  });
}

function b64(bytes) {
  let s = "";
  for (const b of new Uint8Array(bytes)) s += String.fromCharCode(b);
  return btoa(s);
}
function unb64(str) {
  const s = atob(str);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

async function sha256Hex(text) {
  const digest = await crypto.subtle.digest("SHA-256", enc.encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function randomToken() {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return b64(bytes).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

async function masterKey(env) {
  return crypto.subtle.importKey("raw", unb64(env.MASTER_KEY_B64), "AES-GCM", false, [
    "encrypt",
    "decrypt",
  ]);
}

async function encryptKey(env, plaintext) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv },
    await masterKey(env),
    enc.encode(plaintext)
  );
  return { ciphertext: b64(ct), iv: b64(iv) };
}

async function decryptKey(env, record) {
  const pt = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: unb64(record.iv) },
    await masterKey(env),
    unb64(record.ciphertext)
  );
  return dec.decode(pt);
}

// ---------- backends ----------
function demoReply(text) {
  const t = text.toLowerCase();
  if (/\b(hi|hello|hey)\b/.test(t))
    return "Hey! I'm Instinct, back in your WhatsApp through the Settings > Agents connector. Ask me to book, buy, call or follow up on something.";
  if (t.includes("book"))
    return "On it — in the real Instinct backend this is where I'd check your calendar and make the booking, then confirm here. (Demo reply: no booking was made.)";
  return `Got it: "${text}" — demo backend here. In production this message goes to Instinct's agent runtime and its real answer comes back to this chat.`;
}

async function backendReply(env, userId, text) {
  if (env.INSTINCT_API_URL) {
    // TODO(instinct): point at the internal message endpoint when it
    // exists; match the real request/response shape then.
    const res = await fetch(env.INSTINCT_API_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.INSTINCT_API_KEY || ""}`,
      },
      body: JSON.stringify({ user_id: userId, text, channel: "whatsapp-agent" }),
    });
    if (!res.ok) throw new Error("instinct backend error");
    const data = await res.json();
    return data.reply || data.text || "";
  }
  return demoReply(text);
}

// ---------- WhatsApp Agent API ----------
async function waRequest(env, apiKey, method, path, { params, body } = {}) {
  const base = (env.WHATSAPP_AGENT_BASE_URL || WA_BASE_DEFAULT).replace(/\/$/, "");
  const url = new URL(base + path);
  if (params) for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  const res = await fetch(url, {
    method,
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 204) return null;
  if (!res.ok) throw new Error(`whatsapp api ${method} ${path} -> ${res.status}`);
  const text = await res.text();
  return text ? JSON.parse(text) : null;
}

const waGetUpdates = (env, key, offset) =>
  waRequest(env, key, "GET", "/updates", { params: { offset, limit: 20, timeout: 5 } });

const waSendText = (env, key, to, text, replyTo) =>
  waRequest(env, key, "POST", "/messages", {
    body: {
      to,
      type: "text",
      text: { body: text.slice(0, MAX_TEXT) },
      ...(replyTo ? { context: { message_id: replyTo } } : {}),
    },
  });

// ---------- routes ----------
async function handleMintLink(request, env) {
  // Called by Instinct's backend when a user asks to connect WhatsApp.
  if (request.headers.get("Authorization") !== `Bearer ${env.ADMIN_SECRET}`)
    return json({ error: "unauthorized" }, 401);
  const { userId } = await request.json().catch(() => ({}));
  if (!userId) return json({ error: "userId required" }, 400);

  const token = randomToken();
  await env.SETUP_TOKENS.put(
    await sha256Hex(token),
    JSON.stringify({ userId, exp: Date.now() + TOKEN_TTL_SECONDS * 1000 }),
    { expirationTtl: TOKEN_TTL_SECONDS }
  );
  const origin = new URL(request.url).origin;
  return json({ url: `${origin}/connect?t=${token}`, expiresInSeconds: TOKEN_TTL_SECONDS });
}

async function handleConnect(request, env) {
  const { token, key } = await request.json().catch(() => ({}));
  if (!token || !key || typeof key !== "string" || key.length < 10)
    return json({ error: "Paste the full API key from WhatsApp and try again." }, 400);

  const tokenHash = await sha256Hex(token);
  const raw = await env.SETUP_TOKENS.get(tokenHash);
  if (!raw) return json({ error: "This link was already used or has expired. Ask Instinct for a fresh one." }, 410);
  const { userId, exp } = JSON.parse(raw);
  if (Date.now() > exp) {
    await env.SETUP_TOKENS.delete(tokenHash);
    return json({ error: "This link has expired. Ask Instinct for a fresh one." }, 410);
  }

  // Verify the key works before storing (one cheap poll). Never log it.
  try {
    await waGetUpdates(env, key.trim(), 0);
  } catch {
    return json({ error: "WhatsApp did not accept that key. Copy it again from Settings > Agents and retry." }, 422);
  }

  const sealed = await encryptKey(env, key.trim());
  await env.CONNECTIONS.put(
    userId,
    JSON.stringify({ ...sealed, offset: 0, createdAt: new Date().toISOString() })
  );
  await env.SETUP_TOKENS.delete(tokenHash); // one-time: link self-destructs
  return json({ ok: true });
}

async function handleDisconnect(request, env) {
  if (request.headers.get("Authorization") !== `Bearer ${env.ADMIN_SECRET}`)
    return json({ error: "unauthorized" }, 401);
  const { userId } = await request.json().catch(() => ({}));
  if (!userId) return json({ error: "userId required" }, 400);
  await env.CONNECTIONS.delete(userId);
  return json({ ok: true });
}

// ---------- poller (cron) ----------
async function pollUser(env, userId, record) {
  const apiKey = await decryptKey(env, record);
  const updates = await waGetUpdates(env, apiKey, record.offset || 0);
  if (!updates) return;
  let offset = updates.next_offset ?? record.offset ?? 0;

  for (const msg of updates.messages || []) {
    if (msg.type !== "text") continue;
    const text = (msg.text?.body || "").trim();
    if (!text) continue;

    if (/disconnect whatsapp agent/i.test(text)) {
      await waSendText(env, apiKey, msg.from,
        "Disconnected. Your WhatsApp agent key has been deleted from the connector. " +
        "You can also remove the agent in WhatsApp Settings > Agents.", msg.id);
      await env.CONNECTIONS.delete(userId);
      return;
    }
    const reply = await backendReply(env, userId, text);
    if (reply) await waSendText(env, apiKey, msg.from, reply, msg.id);
  }

  if (offset !== record.offset)
    await env.CONNECTIONS.put(userId, JSON.stringify({ ...record, offset }));
}

async function pollAll(env) {
  let cursor;
  do {
    const page = await env.CONNECTIONS.list({ cursor });
    for (const { name: userId } of page.keys) {
      const raw = await env.CONNECTIONS.get(userId);
      if (!raw) continue;
      try {
        await pollUser(env, userId, JSON.parse(raw));
      } catch {
        // Per-user failure (revoked key, rate limit): skip this round.
        // Production: count failures, prompt user to regenerate key.
      }
    }
    cursor = page.list_complete ? undefined : page.cursor;
  } while (cursor);
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (request.method === "POST" && pathname === "/api/links") return handleMintLink(request, env);
    if (request.method === "POST" && pathname === "/api/connect") return handleConnect(request, env);
    if (request.method === "POST" && pathname === "/api/disconnect") return handleDisconnect(request, env);
    if (pathname === "/connect" || pathname === "/")
      return new Response(env.SETUP_HTML || "Setup page: serve setup/index.html here (Workers static assets).", {
        headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
      });
    return json({ error: "not found" }, 404);
  },

  // Cron: every minute (WhatsApp allows ~15 polls/min per agent).
  // Fast replies while active, near-zero cost when idle.
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(pollAll(env));
  },
};
