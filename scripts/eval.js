// Run the scripted calls in eval/scenarios.js against the real LLM and grade them.
//   node --env-file=.env scripts/eval.js                 # all scenarios
//   node --env-file=.env scripts/eval.js ky- mixed       # only ids starting with these
// Uses a throwaway store and a fixed clock; SMS are not sent. Writes a transcript report to
// eval/results/<time>-<provider>.md and prints a pass/fail table.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { SCENARIOS } = await import('../eval/scenarios.js');
const filters = process.argv.slice(2);
const chosen = SCENARIOS.filter((s) => !filters.length || filters.some((f) => s.id.startsWith(f)));

// Isolated store with the returning callers seeded, fixed clock, no Twilio, quiet SMS.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'nm-eval-'));
const dataFile = path.join(tmp, 'store.json');
const callers = Object.fromEntries(chosen.filter((s) => s.seed).map((s) => [s.seed.phone, s.seed.caller]));
fs.writeFileSync(dataFile, JSON.stringify({ orders: [], callers }));
Object.assign(process.env, {
  DATA_FILE: dataFile, NM_NOW: '2027-01-12T02:00:00Z', // Mon Jan 11, 6:00 PM in Seattle
  TWILIO_ACCOUNT_SID: '', TWILIO_AUTH_TOKEN: '', LLM_MAX_RETRIES: process.env.LLM_MAX_RETRIES || '6',
});
const realLog = console.log;
console.log = (...a) => { if (!String(a[0]).startsWith('[sms dry-run]')) realLog(...a); };

const { startCall } = await import('../src/call.js');
const { PROVIDER, MODEL } = await import('../src/llm.js');
const DELAY = Number(process.env.EVAL_DELAY_MS ?? (PROVIDER === 'gemini' ? 4000 : 1500));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** Rough language of a reply: Kyrgyz-only letters → ky; mostly Cyrillic → ru; else en/es. */
function langOf(text) {
  const words = text.toLowerCase().match(/[\p{L}]+/gu) || [];
  const kyWords = words.filter((w) => /[өүң]/.test(w)).length;
  const cyr = words.filter((w) => /[а-яё]/.test(w)).length;
  const KY = /^(бул|биздин|сиздин|менен|жана|эмне|ал|жасалат|каалайсызбы|барбы|турат|тамак|болот|керек|эмес|абдан|ооба|жок|буйрутма|алып|кетүү|саат|кийин|азыр)$/;
  if (kyWords >= 2 || kyWords + words.filter((w) => KY.test(w)).length >= 3) return 'ky';
  if (cyr >= words.length / 2) return 'ru';
  return /[ñ¿¡]|\b(usted|gracias|pedido)\b/i.test(text) ? 'es' : 'en';
}

const key = (id, drink) => `${id}|${drink}`;
function sameOrder(lines, expected) {
  const tally = (pairs) => pairs.reduce((m, [k, q]) => m.set(k, (m.get(k) || 0) + q), new Map());
  const got = tally(lines.map((l) => [key(l.id, l.options.drink), l.qty]));
  const want = tally(expected.map(([id, q, d]) => [key(id, d), q]));
  return got.size === want.size && [...want].every(([k, q]) => got.get(k) === q);
}

async function runScenario(s) {
  const phone = s.seed?.phone || `+1206555${String(1000 + Math.floor(Math.random() * 8999))}`;
  const { ctx, agent, greeting } = startCall({ phone, callSid: s.id });
  ctx.toolLog = [];
  let ended = null;
  const switches = [];
  ctx.onLanguage = (l) => switches.push(l);
  ctx.onEnd = (info) => { ended ??= info; };
  const transcript = [`**agent:** ${greeting}`];
  const replies = [];
  const timings = [];
  for (const [i, text] of s.turns.entries()) {
    if (ended) { transcript.push(`_(call already ended before: "${text}")_`); break; }
    transcript.push(`**caller:** ${text}`);
    const t0 = Date.now();
    let first = null;
    const toolsBefore = ctx.toolLog.length;
    let reply;
    try {
      reply = await agent.respond(text, () => { first ??= Date.now() - t0; });
    } catch (err) {
      reply = `‼ ERROR: ${err.message}`;
    }
    timings.push({ first, total: Date.now() - t0 });
    for (const t of ctx.toolLog.slice(toolsBefore)) {
      transcript.push(`> \`${t.name}(${JSON.stringify(t.args)})\`${t.result?.error ? ` → error: ${t.result.error}` : ''}`);
    }
    transcript.push(`**agent** _(${langOf(reply)}, ${first ?? '-'} ms)_: ${reply}`);
    replies.push({ turn: i, text: reply });
    await sleep(DELAY);
  }

  // ---- grading ----
  const e = s.expect;
  const fails = [];
  const order = ctx.placed ? (await import('../src/store.js')).listOrders().find((o) => o.id === ctx.placed) : null;
  if (replies.some((r) => r.text.startsWith('‼ ERROR'))) fails.push('LLM error');
  if (e.order === null && order) fails.push(`placed an order (${order.summary.join('; ')}) but should not`);
  if (e.order && !order) fails.push('no order placed');
  if (e.order && order && !sameOrder(order.lines, e.order)) fails.push(`wrong items: ${order.summary.join('; ')}`);
  if (e.pickup && order && order.pickup !== e.pickup) fails.push(`pickup ${order.pickup}, expected ${e.pickup}`);
  if (e.transfer === true && !ended?.handoff) fails.push('did not transfer');
  if (e.transfer === false && ended?.handoff) fails.push(`transferred (${ended.reason})`);
  if (e.switchTo && !switches.includes(e.switchTo)) fails.push(`never called switch_language("${e.switchTo}")`);
  const langFrom = e.langFrom ?? 0;
  const wrongLang = replies.filter((r) => r.turn >= langFrom && r.text && langOf(r.text) !== e.lang);
  if (wrongLang.length) fails.push(`${wrongLang.length} repl${wrongLang.length > 1 ? 'ies' : 'y'} not in ${e.lang}: "${wrongLang[0].text.slice(0, 60)}"`);
  const all = replies.map((r) => r.text).join('\n');
  for (const re of e.say || []) if (!re.test(all)) fails.push(`never said ${re}`);
  for (const re of e.notSay || []) if (re.test(all)) fails.push(`said ${re}`);
  // House rules for every call: no self-gendered past tense in Russian, nothing a Russian voice can't say,
  // and no promise to transfer without actually transferring.
  if (e.lang === 'ru') {
    const female = (process.env.PERSONA_GENDER || 'female') !== 'male';
    const gendered = all.match(female
      ? /(?<![а-яё])(записал|добавил|поменял|оформил|понял|отправил|рад)(?![а-яё])/i
      : /(?<![а-яё])(записала|добавила|поменяла|оформила|поняла|отправила|рада)(?![а-яё])/i);
    if (gendered) fails.push(`self-gendered verb "${gendered[0]}"`);
    const unsayable = all.match(/[^\s]*[өүң][^\s]*|\bNE\b|\d+(st|th)\b/i);
    if (unsayable) fails.push(`unsayable for a Russian voice: "${unsayable[0]}"`);
  }
  if (!ended?.handoff && /переведу|соединю|соединяю/i.test(all)) fails.push('promised a transfer but did not transfer');
  return { s, fails, transcript, timings, order, ended };
}

realLog(`${chosen.length} scenarios · ${PROVIDER}/${MODEL} · ${DELAY} ms between turns\n`);
const results = [];
for (const s of chosen) {
  const r = await runScenario(s);
  results.push(r);
  realLog(`${r.fails.length ? 'FAIL' : 'pass'}  ${s.id.padEnd(28)} ${r.fails.join(' | ')}`);
}

const firsts = results.flatMap((r) => r.timings.map((t) => t.first)).filter((x) => x != null).sort((a, b) => a - b);
const pct = (p) => firsts[Math.min(firsts.length - 1, Math.floor(p * firsts.length))];
const passed = results.filter((r) => !r.fails.length).length;
const summary = `${passed}/${results.length} passed · first words: median ${pct(0.5)} ms, p90 ${pct(0.9)} ms, max ${firsts.at(-1)} ms`;
realLog(`\n${summary}`);

const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
const outDir = path.join(ROOT, 'eval', 'results');
fs.mkdirSync(outDir, { recursive: true });
const report = path.join(outDir, `${stamp}-${PROVIDER}-${MODEL.replace(/[^\w.-]/g, '_')}.md`);
fs.writeFileSync(report, `# Eval ${stamp} · ${PROVIDER}/${MODEL}\n\n${summary}\n\n` + results.map((r) =>
  `## ${r.fails.length ? '❌' : '✅'} ${r.s.id}: ${r.s.title}\n${r.fails.map((f) => `- ${f}`).join('\n')}\n\n${r.transcript.join('\n\n')}\n`).join('\n'));
realLog(`report: ${report}`);
fs.rmSync(tmp, { recursive: true, force: true });
