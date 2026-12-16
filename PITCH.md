# Pitch message for Instinct's founder

Send as-is, or trim to taste. Attach/link the connector folder.

---

Hi Noah,

I'm Krishna, an Instinct user from India. When Instinct got cut off from
WhatsApp here on December 14, I really felt it — WhatsApp is where I live
all day, and texting Instinct there was the whole magic.

So I built a small prototype that brings Instinct back into WhatsApp through
the door Meta itself opened: WhatsApp **Settings > Agents**, where a user
connects their own agent with an API key. My connector polls WhatsApp's
Agent Platform API for messages, forwards them to a backend, and posts the
reply back into the agent chat. It runs today with a demo backend
(`python3 connector.py --demo`, no keys needed), and there's one clearly
marked stub where Instinct's internal endpoint would plug in — that's the
only piece I can't build from outside, since Instinct has no public API.

Honest limits, so there's no surprise: the Agents feature is still rolling
out to limited accounts, the agent can only chat with its creator (no
groups), max 5 agents per account, and chats aren't end-to-end encrypted.
But for users like me who lost Instinct on WhatsApp, even a personal 1:1
channel would mean a lot.

The code is yours if it's useful — happy to walk through it, adapt it, or
just hand it over. Either way, thanks for building Instinct. It genuinely
changed how I get things done.

— Krishna Vijay
