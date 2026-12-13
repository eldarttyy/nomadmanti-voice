// The conversation loop: stream the model's reply token by token (so speech starts early),
// run any tool calls, feed results back, repeat until the model answers in words.

import { llm, MODEL, EXTRA_PARAMS } from './llm.js';
import { TOOLS, runTool } from './tools.js';

const MAX_STEPS = 6;
// When a turn needs a tool and nothing has been said yet, say this if the follow-up reply is slow,
// so the caller doesn't hear dead air.
const FILLER_MS = Number(process.env.FILLER_MS ?? 900);      // after a tool call
const SLOW_START_MS = Number(process.env.SLOW_START_MS ?? 2500); // model slow to start talking at all
const PROMISED_TRANSFER = /(переведу|соединю|соединяю|перевожу) вас|(transfer|connect)(ing)? you|le (comunico|transfiero)/i;
const FILLERS = { en: 'One moment.', ru: 'Секунду.', es: 'Un momento.' };
// Empty assistant turns are rejected by some providers, so a barged-in reply is never blank.
const cutOff = (heard) => (heard ? `${heard}… (interrupted)` : '(interrupted before speaking)');

export class Agent {
  constructor({ system, ctx, greeting }) {
    this.ctx = ctx;
    this.messages = [{ role: 'system', content: system }];
    if (greeting) this.messages.push({ role: 'assistant', content: greeting });
    this.controller = null;
    this.spoken = null;
  }

  /** Answer one caller utterance. onToken(text) receives speakable text as it streams. */
  async respond(userText, onToken = () => {}) {
    this.messages.push({ role: 'user', content: userText });
    this.ctx.turn = (this.ctx.turn || 0) + 1;
    this.spoken = null;
    let content = '';
    let saidSomething = false;
    let filler = null;
    const stopFiller = () => { clearTimeout(filler); filler = null; };
    const say = (text) => { stopFiller(); saidSomething = true; onToken(text); };
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        this.controller = new AbortController();
        if (step === 0 && !saidSomething && SLOW_START_MS >= 0) {
          filler = setTimeout(() => say(`${FILLERS[this.ctx.lang] || FILLERS.en} `), SLOW_START_MS);
        }
        const stream = await llm.chat.completions.create(
          { model: MODEL, messages: this.messages, tools: TOOLS, stream: true, temperature: 0.4, ...EXTRA_PARAMS },
          { signal: this.controller.signal },
        );
        content = '';
        const calls = [];
        for await (const chunk of stream) {
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) { content += delta.content; say(delta.content); }
          for (const tc of delta.tool_calls || []) {
            // Groq/OpenAI stream a call in pieces tagged with `index`. Gemini sends each call
            // whole, in its own chunk, with an id but no index.
            let k = tc.index;
            if (k === undefined) k = tc.id && !calls.some((c) => c?.id === tc.id) ? calls.length : Math.max(calls.length - 1, 0);
            const c = (calls[k] ??= { id: '', name: '', args: '', extra: undefined });
            if (tc.id) c.id = tc.id;
            if (tc.function?.name) c.name ||= tc.function.name;
            if (tc.function?.arguments) c.args += tc.function.arguments;
            // Gemini's thought_signature must be sent back with the call or the next request 400s.
            if (tc.extra_content) c.extra = tc.extra_content;
          }
        }

        const toolCalls = calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${step}_${i}` }));
        if (!toolCalls.length) {
          this.messages.push({ role: 'assistant', content });
          // Models sometimes say "I'll transfer you" without calling the tool; the caller would then
          // wait on a line that never transfers. Keep the promise for them.
          if (!this.ctx.transferring && PROMISED_TRANSFER.test(content)) {
            this.ctx.transferring = true;
            this.ctx.onEnd({ reason: `agent said it would transfer: "${content.slice(0, 80)}"`, handoff: true });
          }
          return content;
        }
        this.messages.push({
          role: 'assistant', content: content || null,
          tool_calls: toolCalls.map((c) => ({
            id: c.id, type: 'function', function: { name: c.name, arguments: c.args || '{}' },
            ...(c.extra && { extra_content: c.extra }),
          })),
        });
        for (const c of toolCalls) {
          let args = {};
          try { args = JSON.parse(c.args || '{}'); } catch { /* model sent bad JSON; tool will complain */ }
          const result = await runTool(c.name, args, this.ctx);
          this.ctx.toolLog?.push({ name: c.name, args, result });
          if (process.env.DEBUG_TOOLS) console.log(`\n[tool] ${c.name}(${JSON.stringify(args)}) → ${JSON.stringify(result)}`);
          this.messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result) });
        }
        if (content) onToken(' ');
        else if (!saidSomething && FILLER_MS >= 0) {
          filler = setTimeout(() => say(`${FILLERS[this.ctx.lang] || FILLERS.en} `), FILLER_MS);
        }
      }
      const fallback = 'Sorry, let me get someone from the restaurant to help you.';
      say(fallback);
      this.ctx.onEnd({ reason: 'agent loop limit', handoff: true });
      this.messages.push({ role: 'assistant', content: fallback });
      return fallback;
    } catch (err) {
      if (this.controller?.signal.aborted) {
        // The caller talked over us: remember only what they actually heard.
        const heard = this.spoken === null ? content : cutOff(this.spoken);
        this.messages.push({ role: 'assistant', content: heard || cutOff('') });
        return heard;
      }
      throw err;
    } finally {
      stopFiller();
      this.controller = null;
    }
  }

  /** Caller barged in. `heard` is the part of our reply that was spoken before they did. */
  interrupt(heard = '') {
    this.spoken = heard;
    if (this.controller) { this.controller.abort(); return; }
    const last = this.messages.at(-1);
    if (last?.role === 'assistant' && typeof last.content === 'string') last.content = cutOff(heard);
  }
}
