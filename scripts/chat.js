// Talk to the agent by typing, no phone or Twilio needed. Same agent, tools and store as a call;
// SMS are printed instead of sent when Twilio isn't configured.
//   npm run chat                 # as a new caller
//   npm run chat -- +12065550100 # as this number (returning-caller memory applies)
// DEBUG_TOOLS=1 prints every tool call.

import readline from 'node:readline/promises';
import { startCall } from '../src/call.js';
import { MODEL, PROVIDER } from '../src/llm.js';

const phone = process.argv[2] || null;
const { ctx, agent, greeting } = startCall({ phone, callSid: 'CHAT' });
let ended = null;
ctx.onLanguage = (lang) => console.log(`\n[speech language → ${lang}]`);
ctx.onEnd = (info) => { ended = info; };

console.log(`(${PROVIDER}/${MODEL}${phone ? `, caller ${phone}` : ''}; Ctrl+C to quit)\n`);
console.log(`agent> ${greeting}\n`);
const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
while (!ended) {
  const text = (await rl.question('you> ')).trim();
  if (!text) continue;
  process.stdout.write('agent> ');
  const t0 = Date.now();
  let first = null;
  await agent.respond(text, (tok) => { first ??= Date.now() - t0; process.stdout.write(tok); });
  console.log(`\n  [first words after ${first ?? '-'} ms, done ${Date.now() - t0} ms]\n`);
}
console.log(`[call ends: ${ended.handoff ? `transfer to staff (${ended.reason})` : 'hang up'}]`);
rl.close();
