// HTTP + WebSocket server Twilio talks to.
//   POST /voice    Twilio "A call comes in" webhook → TwiML that opens ConversationRelay
//   WS   /relay    the ConversationRelay session (src/relay.js)
//   POST /handoff  <Connect action>: after the relay ends, transfer to staff or hang up
//   GET  /health

import http from 'node:http';
import twilio from 'twilio';
import { WebSocketServer } from 'ws';
import { CONFIG } from './config.js';
import { handleRelay } from './relay.js';
import { greetingFor } from './prompt.js';
import { getCaller } from './store.js';
import { MODEL, PROVIDER } from './llm.js';

const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const attrs = (o) => Object.entries(o).filter(([, v]) => v).map(([k, v]) => ` ${k}="${xml(v)}"`).join('');

function readForm(req) {
  return new Promise((resolve, reject) => {
    let body = '';
    req.on('data', (c) => { body += c; if (body.length > 1e5) req.destroy(); });
    req.on('end', () => resolve(Object.fromEntries(new URLSearchParams(body))));
    req.on('error', reject);
  });
}

function twilioSigned(req, params) {
  if (!CONFIG.twilio.validate) return true;
  if (!CONFIG.twilio.authToken || !CONFIG.publicUrl) return false;
  return twilio.validateRequest(CONFIG.twilio.authToken, req.headers['x-twilio-signature'] || '', CONFIG.publicUrl + req.url, params);
}

function voiceTwiml(params) {
  const { voice } = CONFIG;
  const relayUrl = `${CONFIG.publicUrl.replace(/^http/, 'ws')}/relay`;
  return `<?xml version="1.0" encoding="UTF-8"?>
<Response>
  <Connect action="${xml(CONFIG.publicUrl)}/handoff">
    <ConversationRelay${attrs({
      url: relayUrl,
      welcomeGreeting: greetingFor(getCaller(params.From)),
      ...(CONFIG.transcriptionLanguage === 'multi'
        ? { ttsLanguage: 'en-US', transcriptionLanguage: 'multi', transcriptionProvider: 'Deepgram', speechModel: 'nova-3-general' }
        : { language: CONFIG.transcriptionLanguage }),
      ttsProvider: voice.ttsProvider,
      voice: voice.en,
      interruptible: 'any',
      dtmfDetection: 'true',
    })}>
      <Language${attrs({ code: 'ru-RU', voice: voice.ru })}/>
      <Language${attrs({ code: 'es-US', voice: voice.es })}/>
    </ConversationRelay>
  </Connect>
</Response>`;
}

function handoffTwiml(params) {
  let data = {};
  try { data = JSON.parse(params.HandoffData || '{}'); } catch { /* not ours */ }
  if (data.handoff) {
    console.log(`[handoff] ${params.CallSid}: ${data.reason} → ${CONFIG.staffPhone}`);
    return `<?xml version="1.0" encoding="UTF-8"?><Response><Dial>${xml(CONFIG.staffPhone)}</Dial></Response>`;
  }
  return '<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>';
}

const server = http.createServer(async (req, res) => {
  const path = req.url.split('?')[0];
  try {
    if (req.method === 'GET' && path === '/health') {
      res.writeHead(200, { 'content-type': 'application/json' });
      return res.end(JSON.stringify({ ok: true, provider: PROVIDER, model: MODEL }));
    }
    if (req.method === 'POST' && (path === '/voice' || path === '/handoff')) {
      const params = await readForm(req);
      if (!twilioSigned(req, params)) { res.writeHead(403); return res.end('bad signature'); }
      res.writeHead(200, { 'content-type': 'text/xml' });
      return res.end(path === '/voice' ? voiceTwiml(params) : handoffTwiml(params));
    }
    res.writeHead(404); res.end();
  } catch (err) {
    console.error(err);
    res.writeHead(500); res.end();
  }
});

const wss = new WebSocketServer({ noServer: true });
server.on('upgrade', (req, socket, head) => {
  if (req.url.split('?')[0] !== '/relay') return socket.destroy();
  wss.handleUpgrade(req, socket, head, (ws) => handleRelay(ws));
});

if (!CONFIG.publicUrl) console.warn('PUBLIC_URL is not set: Twilio cannot reach /relay until it is.');
server.listen(CONFIG.port, '127.0.0.1', () =>
  console.log(`NomadManti voice on http://127.0.0.1:${CONFIG.port} (${PROVIDER}/${MODEL}) → public ${CONFIG.publicUrl || '(unset)'}`));
