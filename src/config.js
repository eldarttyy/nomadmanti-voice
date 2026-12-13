import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;

export const CONFIG = {
  port: Number(env.PORT || 8830),
  publicUrl: (env.PUBLIC_URL || '').replace(/\/$/, ''),
  restaurantDir: path.resolve(ROOT, env.RESTAURANT_DIR || 'restaurant'),
  dataFile: path.resolve(ROOT, env.DATA_FILE || 'data/store.json'),
  staffPhone: env.STAFF_PHONE || '+14255186966',
  kitchenSms: env.KITCHEN_SMS || null,
  twilio: {
    accountSid: env.TWILIO_ACCOUNT_SID || '',
    authToken: env.TWILIO_AUTH_TOKEN || '',
    number: env.TWILIO_NUMBER || '',
    validate: env.TWILIO_VALIDATE !== '0',
  },
  // "multi": Deepgram detects the language of every utterance (the docs warn that with a fixed
  // language a caller who starts in another one "usually won't be heard"). Or a fixed code, e.g. en-US.
  transcriptionLanguage: env.TRANSCRIPTION_LANGUAGE || 'multi',
  voice: {
    ttsProvider: env.TTS_PROVIDER || '',
    en: env.VOICE_EN || '',
    ru: env.VOICE_RU || '',
    es: env.VOICE_ES || '',
  },
};

// Languages the agent can speak. ConversationRelay codes. Twilio has no Kyrgyz voice and no Kyrgyz
// transcription (checked Dec 2026), so the agent answers Kyrgyz speakers in Russian.
export const LANGUAGES = {
  en: { code: 'en-US', name: 'English' },
  ru: { code: 'ru-RU', name: 'Russian' },
  es: { code: 'es-US', name: 'Spanish' },
};
