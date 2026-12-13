import { Agent } from './agent.js';
import { buildSystemPrompt, greetingFor } from './prompt.js';
import { createCallContext } from './tools.js';
import { getCaller, noteCall } from './store.js';

/** Everything one call needs: per-call context (cart, callbacks) and the agent that talks. */
export function startCall({ phone = null, callSid = null } = {}) {
  const caller = getCaller(phone);
  noteCall(phone);
  const ctx = createCallContext({ phone, callSid, caller });
  const greeting = greetingFor(caller);
  const agent = new Agent({ system: buildSystemPrompt({ caller }), ctx, greeting });
  return { ctx, agent, greeting };
}
