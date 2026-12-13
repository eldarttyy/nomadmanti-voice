// One OpenAI-compatible client for either provider. Gemini and Groq both expose the
// Chat Completions API with streaming and tool calls, so the agent code doesn't care which.

import OpenAI from 'openai';

const env = process.env;
const PROVIDERS = {
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai/',
    apiKey: env.GEMINI_API_KEY,
    model: env.GEMINI_MODEL || 'gemini-2.5-flash',
    // Thinking adds seconds of dead air on a call; "none" turns it off on Flash models.
    extra: env.GEMINI_REASONING ? { reasoning_effort: env.GEMINI_REASONING } : {},
  },
  groq: {
    baseURL: 'https://api.groq.com/openai/v1',
    apiKey: env.GROQ_API_KEY,
    model: env.GROQ_MODEL || 'openai/gpt-oss-120b',
    // gpt-oss reasons before answering; "low" keeps that short for a phone call.
    extra: (env.GROQ_MODEL || 'openai/gpt-oss-120b').includes('gpt-oss') ? { reasoning_effort: env.GROQ_REASONING || 'low' } : {},
  },
};

export const PROVIDER = env.LLM_PROVIDER || 'gemini';
const p = PROVIDERS[PROVIDER];
if (!p) throw new Error(`LLM_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(', ')}`);
if (!p.apiKey) throw new Error(`Set ${PROVIDER.toUpperCase()}_API_KEY in .env`);

export const MODEL = p.model;
export const llm = new OpenAI({ baseURL: p.baseURL, apiKey: p.apiKey, maxRetries: Number(env.LLM_MAX_RETRIES ?? 1),
  // A stuck request is worse than a retry on a phone call.
  timeout: Number(env.LLM_TIMEOUT_MS ?? 6000) });
export const EXTRA_PARAMS = p.extra;
