// The conversation loop: stream the model's reply token by token (so speech starts early),
// run any tool calls, feed results back, repeat until the model answers in words.

import { llm, MODEL, EXTRA_PARAMS } from './llm.js';
import { TOOLS, runTool } from './tools.js';

const MAX_STEPS = 6;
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
    this.spoken = null;
    let content = '';
    try {
      for (let step = 0; step < MAX_STEPS; step++) {
        this.controller = new AbortController();
        const stream = await llm.chat.completions.create(
          { model: MODEL, messages: this.messages, tools: TOOLS, stream: true, temperature: 0.4, ...EXTRA_PARAMS },
          { signal: this.controller.signal },
        );
        content = '';
        const calls = [];
        for await (const chunk of stream) {
          const delta = chunk.choices?.[0]?.delta;
          if (!delta) continue;
          if (delta.content) { content += delta.content; onToken(delta.content); }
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
          if (process.env.DEBUG_TOOLS) console.log(`\n[tool] ${c.name}(${JSON.stringify(args)}) → ${JSON.stringify(result)}`);
          this.messages.push({ role: 'tool', tool_call_id: c.id, content: JSON.stringify(result) });
        }
        if (content) onToken(' ');
      }
      const fallback = 'Sorry, let me get someone from the restaurant to help you.';
      onToken(fallback);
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
