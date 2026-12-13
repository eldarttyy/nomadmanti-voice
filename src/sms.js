import twilio from 'twilio';
import { CONFIG } from './config.js';

const { accountSid, authToken, number } = CONFIG.twilio;
const client = accountSid && authToken ? twilio(accountSid, authToken) : null;

/** Send a text, or just log it when Twilio isn't configured (text-mode testing). Never throws. */
export async function sendSms(to, body) {
  if (!client || !number || !to) {
    console.log(`[sms dry-run] → ${to || '(no number)'}\n${body}\n`);
    return { dryRun: true };
  }
  try {
    const msg = await client.messages.create({ from: number, to, body });
    return { sid: msg.sid };
  } catch (err) {
    console.error(`[sms] to ${to} failed: ${err.message}`);
    return { error: err.message };
  }
}
