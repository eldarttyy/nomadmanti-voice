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
See "Eval" below. Fourth run, Dec 12: **18/18 passed**; first words median 1.0 s, p90 1.4 s, max 2.5 s.
First run: 15/18, plus problems only visible by reading the transcripts (below).

What the eval caught and what was changed (Dec 12):
- **Orders placed without a yes**: the model read the order back, got the name and time, and placed it.
  Now code-enforced: `confirm_order` produces the read-back, `place_order` refuses until the caller has
  spoken since it, and again if the order changed.
- **"В плове орехов нет"** to a nut-allergy caller. Prompt rule: never claim a dish is free of anything;
  offer staff.
- **"I'll transfer you" without transferring.** Code now transfers whenever a reply promises it.
- Russian quality: switching between "записал" and "записала" (now a fixed female persona, `PERSONA_GENDER`), Kyrgyz
  letters and caller spellings in Russian replies ("гүйрү"), "800 NE 65th St" read inside Russian, a
  whole reply in Kyrgyz, an invented "orders until ten" instead of checking the time.
- ~15 s stalls on Gemini's free tier: 6 s request timeout + one retry, and a "Секунду." / "One moment."
  filler whenever the first words take over 2.5 s (0.9 s after a tool call).
- Groq's free tier (8,000 tokens/min) can't carry a call: one turn is 2–4k tokens. Default Groq model is
  now `openai/gpt-oss-120b` (Llama 3.3 70B was retired), for a paid Groq key.

## Before the demo: checked against Twilio's docs (Dec 17, 2026)
Verified in the ConversationRelay TwiML and WebSocket references:
- `interruptible="any"` and `dtmfDetection="true"` are valid values; `<Language code voice>` children are valid.
- `transcriptionLanguage="multi"` needs `transcriptionProvider="Deepgram"` (set). In that mode each prompt's
  `lang` is a bare tag (`"ru"`, not `"ru-RU"`); `relay.js` maps it to `ru-RU`, which has a `<Language>` entry.
  A reply `lang` with no TTS settings would fail with error 64106, so every language we speak has one.
- `lang` counts only on the **first** token of a reply (later tokens are ignored), which matches how the relay sends it.
- `{type:"end", handoffData:"<json string>"}` reaches the `<Connect action>` URL as `HandoffData`.
- A bad provider/voice pair means ConversationRelay never connects (error 64101 at `/handoff`). Change one voice at a time.
- `reportInputDuringAgentSpeech` now defaults to `none`; barge-in still works through `interruptible`.

Still only checkable on a real call: how the voices sound, what Deepgram makes of spoken Kyrgyz, and the
WebSocket upgrade signature (`/relay` doesn't check it yet).

### Languages (from Twilio's docs, Dec 2026)
- The line runs **auto-detect transcription** (`transcriptionLanguage="multi"`, Deepgram `nova-3-general`).
  With a fixed language, a caller who starts in another one "usually won't be heard" (Twilio's words).
  Each utterance arrives tagged (`prompt.lang`); the relay follows it, and every reply token carries
  `lang`, so the reply is spoken in that language. `TRANSCRIPTION_LANGUAGE=en-US` goes back to fixed mode.
- **Russian**: fully supported (default ElevenLabs voice; Google `ru-RU-Chirp3-HD-*`, Amazon `Maxim`/`Tatyana`).
- **Kyrgyz**: Twilio has **no Kyrgyz voice and no Kyrgyz transcription**. The agent understands Kyrgyz
  text and answers in Russian, which is how most Bishkek callers already mix. What Deepgram makes of
  spoken Kyrgyz has to be tried on a real call. Real Kyrgyz speech would need Media Streams + own STT/TTS.

### Eval: scripted calls against the real model
`node --env-file=.env scripts/eval.js [id-prefix…]` runs `eval/scenarios.js`: 18 calls in Russian,
Kyrgyz, mixed Kyrgyz-Russian and English→Russian, some written like raw speech recognition. Each is graded
(dishes, drinks, pickup time, transfer, reply language, must/must-not-say) with a fixed clock and a
throwaway store, and the full transcripts go to `eval/results/` for reading.

## Known gaps / next
- Ending/transfer waits a guessed time for speech to finish (`speechMs` in relay.js).
- Staff dashboard (today's phone orders) on Vercel; a call summary into caller memory.
- `data/store.json` is single-process; move to SQLite before real traffic.
- Allergy questions only go as far as the menu descriptions; everything else is transferred.
- Translations and phrasing should be checked by a native speaker; confirm hours/tax with the owner.

## License
Code: MIT (see `LICENSE`). The menu, prices and restaurant details in `restaurant/` belong to Nomad Manti
and are included as demo data with the owner's knowledge; they are not covered by the MIT license.
