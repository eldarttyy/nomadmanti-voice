# NomadManti — voice agent

A phone host for **Nomad Manti** (800 NE 65th St, Seattle). Guests call a Twilio number and talk to an
AI that answers menu questions, takes **pickup orders** (pay at pickup), texts the order to the kitchen
and a confirmation to the caller, remembers regulars by phone number, switches to Russian or Spanish,
and hands the call to staff for catering, complaints or anything it can't do.

Built for the **Twilio Voice AI Hackathon** (Devpost, Track 1: The Voice AI Agent), due
**Jan 25, 2027, 5:00 PM PST**. Started 2026-12-12; the rules want work new since 2026-12-01.

```
caller ⇄ Twilio number ⇄ ConversationRelay (Twilio: speech-to-text, text-to-speech, barge-in)
                              │  WebSocket, text only
                              ▼
          src/server.js ── src/relay.js ── src/agent.js ⇄ Gemini / Groq (OpenAI-compatible, streamed)
                                               │ tools (src/tools.js)
                     menu + prices ◀── restaurant/menu-data.js, site-config.js
                     orders, callers ── data/store.json
                     SMS ── Twilio Messaging (kitchen + caller)
                     transfer ── <Connect action=/handoff> → <Dial> staff phone
```

## Files
| Path | What |
|---|---|
| `src/server.js` | `POST /voice` (TwiML that starts ConversationRelay), `WS /relay`, `POST /handoff`, `GET /health` |
| `src/relay.js` | One call: ConversationRelay messages ⇄ the agent; streams tokens; ends or transfers the call |
| `src/agent.js` | LLM loop: stream reply, run tool calls, repeat; handles barge-in so history = what was heard |
| `src/tools.js` | `add_to_order`, `remove_from_order`, `review_order`, `place_order`, `switch_language`, `transfer_to_staff`, `end_call` |
| `src/prompt.js` | System prompt (phone style, rules, live pickup window, menu, returning-caller info) + greeting |
| `src/restaurant.js` | Menu, hours, pickup times, prices, read from `restaurant/` |
| `restaurant/` | Copies of the website's `js/menu-data.js` and `js/site-config.js` (same format). After a price change on the site, `npm run sync-menu` |
| `src/llm.js` | Gemini or Groq via the OpenAI SDK (`LLM_PROVIDER`) |
| `src/store.js`, `src/sms.js` | JSON-file store; SMS (prints instead of sending when Twilio isn't configured) |
| `scripts/chat.js` | **Talk to the agent by typing**, no phone needed |

## Run it
```bash
npm install
cp .env.example .env        # add GEMINI_API_KEY (or GROQ_API_KEY + LLM_PROVIDER=groq)
npm test                    # pickup times, option checks, prices, cart tools
npm run chat                # type as a caller; DEBUG_TOOLS=1 npm run chat shows tool calls
npm run chat -- +12065550100   # as a specific number (order once, call again → "welcome back")
npm start                   # the server Twilio calls, on 127.0.0.1:8830
```

### Put it on a real phone number
1. **Twilio account**: free trials don't include ConversationRelay. Request the **$25 promo code** at
   https://forms.gle/ovVrkQKSnznaJCSC8 (one per entrant, by Jan 22, 2027 12:00 PM PT, about 3 business
   days, none sent Dec 23 – Jan 4; the code expires Jan 25, 5 PM PT). Redeem: Console → Billing → Add more
   funds → Redeem promo code. Charges beyond the code are yours. Then buy a US number and copy Account SID,
   Auth Token and the number into `.env`.
2. **Public URL**: Twilio needs https + wss to this machine. Tailscale Funnel (port 10000 is already used
   by another service here, 443 is free):
   ```bash
   tailscale funnel --bg --https=443 http://127.0.0.1:8830
   ```
   Then `PUBLIC_URL=https://fedora.tail304310.ts.net` in `.env`, and `npm start`.
3. Twilio Console → the number → Voice → "A call comes in": **Webhook, POST,** `https://fedora.tail304310.ts.net/voice`.
4. Call it.

Gotchas:
- **SMS from a US 10-digit number to US phones needs A2P 10DLC registration**, which takes days.
  Start it early, or use a toll-free number (toll-free verification), or demo with dry-run SMS.
- `/voice` and `/handoff` reject requests without a valid `X-Twilio-Signature` (needs `TWILIO_AUTH_TOKEN`
  and the exact `PUBLIC_URL`). `TWILIO_VALIDATE=0` turns that off for local curl tests only.

## Measured so far (text mode, gemini-2.5-flash, thinking off)
- First words in **~0.8–1.3 s** for plain answers and single tool calls; **2.5–4 s** when a turn needs a
  tool call and then a reply (two model round trips). One turn with five tool calls took 8 s.
- Full flows worked: order → read-back → confirm → SMS; returning caller greeted by name and offered
  "the usual"; Russian switch; catering → transfer.
- Try `LLM_PROVIDER=groq` for speed, and `GEMINI_MODEL=gemini-2.5-flash-lite`.

## Before the demo: check against Twilio's current docs (Jan 7 build session)
Written from memory of the ConversationRelay API; verify on a real call:
- `interruptible="any"`, `dtmfDetection="true"` attribute values; `<Language>` children; the default
  TTS/STT providers and which voices sound good in English / Russian / Spanish (`TTS_PROVIDER`, `VOICE_*`).
- `language` message switching mid-call; `end` with `handoffData` reaching `/handoff` as `HandoffData`.
- WebSocket upgrade signature (Twilio signs it too; `/relay` doesn't check it yet).

### Kyrgyz
Not wired into the call. Check whether ConversationRelay's providers have Kyrgyz (`ky-KG`) speech; if not,
Kyrgyz callers get Russian (the prompt already does that). Real Kyrgyz would mean Media Streams with your
own speech-to-text and Meta MMS-TTS (`kir`), a bigger build.

## Known gaps / next
- Ending/transfer waits a guessed time for speech to finish (`speechMs` in relay.js).
- Filler while tools run ("one sec, let me add that") to hide the 2–4 s tool turns.
- Staff dashboard (today's phone orders) on Vercel; a call summary into caller memory.
- `data/store.json` is single-process; move to SQLite before real traffic.
- Allergy questions only go as far as the menu descriptions; everything else is transferred.
- Translations and phrasing should be checked by a native speaker; confirm hours/tax with the owner.

## License
Code: MIT (see `LICENSE`). The menu, prices and restaurant details in `restaurant/` belong to Nomad Manti
and are included as demo data with the owner's knowledge; they are not covered by the MIT license.
