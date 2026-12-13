// One ConversationRelay WebSocket = one phone call. Twilio does speech-to-text and
// text-to-speech; this side only ever sees and sends text.
//
// Twilio → us: setup | prompt | interrupt | dtmf | error
// us → Twilio: text (streamed tokens) | language | end

import { startCall } from './call.js';
import { CONFIG, LANGUAGES } from './config.js';

// Rough time for TTS to finish a reply before we hang up or transfer (Twilio would cut it off).
const speechMs = (text) => Math.min(1500 + text.length * 70, 12000);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const AUTO = CONFIG.transcriptionLanguage === 'multi';
// "ru-RU" / "ru" → "ru"; null for languages we don't speak (the agent then answers in its current one).
const ourLang = (tag) => { const k = String(tag || '').slice(0, 2).toLowerCase(); return LANGUAGES[k] ? k : null; };

export function handleRelay(ws) {
  let call = null;
  let ending = null;
  let turn = Promise.resolve();
  const send = (msg) => ws.readyState === 1 && ws.send(JSON.stringify(msg));
  const log = (...a) => console.log(`[call ${call?.ctx.callSid?.slice(-6) ?? '------'}]`, ...a);

  async function runTurn(text) {
    if (!call || ending) return;
    log('caller:', text);
    let reply = '';
    try {
      // Every token carries the language it should be spoken in; the first one fixes it for the reply.
      reply = await call.agent.respond(text, (token) =>
        send({ type: 'text', token, last: false, lang: LANGUAGES[call.ctx.lang].code }));
    } catch (err) {
      log('agent error:', err.message);
      reply = call.ctx.lang === 'ru' ? 'Извините, у меня неполадки. Соединяю вас с рестораном.'
        : call.ctx.lang === 'es' ? 'Lo siento, tengo un problema. Le comunico con el restaurante.'
        : 'Sorry, I\'m having trouble. Let me connect you to the restaurant.';
      send({ type: 'text', token: reply, last: false, lang: LANGUAGES[call.ctx.lang].code });
      ending ??= { reason: `agent error: ${err.message}`, handoff: true };
    }
    send({ type: 'text', token: '', last: true });
    log('agent:', reply);
    if (ending) {
      await sleep(speechMs(reply));
      send({ type: 'end', handoffData: JSON.stringify(ending) });
    }
  }

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    switch (msg.type) {
      case 'setup':
        call = startCall({ phone: msg.from, callSid: msg.callSid });
        // With auto-detect the transcriber already hears every language, and each reply carries its own
        // `lang`, so a switch only moves the default TTS language. Fixed mode must move both.
        call.ctx.onLanguage = (lang) => send(AUTO
          ? { type: 'language', ttsLanguage: LANGUAGES[lang].code }
          : { type: 'language', ttsLanguage: LANGUAGES[lang].code, transcriptionLanguage: LANGUAGES[lang].code });
        call.ctx.onEnd = (info) => { ending ??= info; };
        log(`setup from ${msg.from}${call.ctx.caller ? ' (returning)' : ''}`);
        break;
      case 'prompt': {
        // Auto-detect tags each utterance; follow the caller without waiting for the model to ask.
        const detected = AUTO && ourLang(msg.lang);
        turn = turn.then(() => {
          if (detected && call && detected !== call.ctx.lang) { call.ctx.lang = detected; log(`language → ${detected}`); }
          return runTurn(msg.voicePrompt);
        });
        break;
      }
      case 'dtmf':
        turn = turn.then(() => runTurn(`(caller pressed ${msg.digit} on the keypad)`));
        break;
      case 'interrupt':
        call?.agent.interrupt(msg.utteranceUntilInterrupt || '');
        break;
      case 'error':
        log('twilio error:', msg.description);
        break;
    }
  });

  ws.on('close', () => {
    call?.agent.interrupt('');
    log('closed', call?.ctx.placed ? `order ${call.ctx.placed}` : 'no order');
  });
}
