// The restaurant as the agent sees it: menu, hours, pickup rules, prices.
// Menu and order settings come from restaurant/: copies of the website's js/menu-data.js and
// js/site-config.js (same format its order page and Stripe backend use). `npm run sync-menu`
// refreshes them after a price change.

import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { CONFIG } from './config.js';

const load = (file) => import(pathToFileURL(path.join(CONFIG.restaurantDir, file)).href);
const { MENU, OPTION_GROUPS } = await load('menu-data.js');
const { ORDER, LINKS } = await load('site-config.js');

export { MENU, OPTION_GROUPS, ORDER };

// Not in the data files: from index.html ("Visit" section). Update both together.
export const INFO = {
  name: 'Nomad Manti',
  address: '800 NE 65th St, Seattle, WA',
  phone: LINKS.phone.replace(/^tel:/, ''),
  hours: 'open daily 11 AM to 11 PM',
  website: 'nomadmanti.com',
  facts: [
    'Every entrée includes bread and a choice of black tea or a canned drink.',
    'Food is cooked in small batches, so favourites can sell out early.',
    'Dine in, takeout (pickup) and catering.',
    'Phone orders are pickup only and paid at pickup.',
  ],
};

const ITEMS = new Map(MENU.flatMap((cat) => cat.items).map((item) => [item.id, item]));
export const findItem = (id) => ITEMS.get(id);

// ---------- time ----------
export const toMin = (hhmm) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m; };
export const fmtTime = (min) => {
  const h = Math.floor(min / 60);
  return `${h % 12 || 12}:${String(min % 60).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
};

/** The restaurant's local date, weekday (0 = Sunday) and minutes since midnight. NM_NOW fakes the clock (tests). */
export function restaurantNow(date = process.env.NM_NOW ? new Date(process.env.NM_NOW) : new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: ORDER.timezone, weekday: 'short', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(date).map((x) => [x.type, x.value]));
  return {
    date: `${p.year}-${p.month}-${p.day}`,
    dow: ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(p.weekday),
    minutes: Number(p.hour) * 60 + Number(p.minute),
  };
}

/** Today's pickup window: { earliest, latest } in minutes, or { closed: reason }. */
export function pickupWindow(now = restaurantNow()) {
  if (ORDER.closedDates?.includes(now.date)) return { closed: 'The restaurant is not taking orders today.' };
  const latest = toMin(ORDER.lastPickup);
  const ready = Math.max(now.minutes + ORDER.prepMinutes, toMin(ORDER.open));
  const earliest = Math.ceil(ready / ORDER.slotMinutes) * ORDER.slotMinutes;
  if (earliest > latest) return { closed: `Pickup orders are done for today; tomorrow pickup starts at ${fmtTime(toMin(ORDER.open))}.` };
  return { earliest, latest };
}

/**
 * Caller's pickup time → minutes. Accepts "asap", "19:30", "7:30 pm", "7". The restaurant is
 * open 11 AM–11 PM, so a bare hour below 11 means PM ("7" → 7 PM).
 */
export function parsePickup(input, now = restaurantNow()) {
  const win = pickupWindow(now);
  if (win.closed) throw new Error(win.closed);
  const window = ` Pickup today is from ${fmtTime(win.earliest)} to ${fmtTime(win.latest)}.`;
  const s = String(input ?? '').trim().toLowerCase();
  if (!s || /^(asap|now|soon|earliest|как можно|сейчас|сразу|азыр)/.test(s)) return win.earliest;
  if (/midnight|полноч|түн ортосу/.test(s)) throw new Error(`Midnight is too late.${window}`);
  if (/^noon|^полдень/.test(s)) return parsePickup('12:00 pm', now);
  const m = s.match(/^(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)?$/);
  if (!m) throw new Error(`Could not read the pickup time "${input}"; pass a clock time like "7:30 PM".${window}`);
  let h = Number(m[1]);
  const min = Number(m[2] || 0);
  if (m[3]?.startsWith('p') && h < 12) h += 12;
  else if (m[3]?.startsWith('a') && h === 12) throw new Error(`Midnight is too late.${window}`);
  else if (!m[3] && h < 11) h += 12;
  const t = h * 60 + min;
  if (t < win.earliest) throw new Error(`Too early.${window}`);
  if (t > win.latest) throw new Error(`Too late.${window}`);
  return t;
}

// ---------- order lines and money ----------
export const cents = (price) => Math.round(price * 100);
export const dollars = (c) => `$${(c / 100).toFixed(2)}`;

const availableToday = (item, now) =>
  !item.tags?.includes('weekend') || ORDER.weekendDays.includes(now.dow);

/**
 * Check one requested line against the menu. Throws an Error whose message the agent can act
 * on (ask the caller which drink, say a dish is weekend-only, …).
 */
export function validateLine({ item_id, quantity = 1, options = {}, note = '' }, now = restaurantNow()) {
  const item = findItem(item_id);
  if (!item) throw new Error(`No dish with id "${item_id}". Use an id from the menu.`);
  if (!availableToday(item, now)) throw new Error(`${item.name} is only cooked on Fridays and Saturdays.`);
  const qty = Number(quantity);
  if (!Number.isInteger(qty) || qty < 1 || qty > ORDER.maxQty) throw new Error(`Quantity must be 1 to ${ORDER.maxQty}.`);
  const chosen = {};
  for (const key of item.options || []) {
    const group = OPTION_GROUPS[key];
    const want = String(options[key] ?? '').toLowerCase();
    const match = group.choices.find((c) => c.toLowerCase() === want)
      || group.choices.find((c) => want && c.toLowerCase().includes(want));
    if (!match) throw new Error(`Ask the caller to choose ${group.label.toLowerCase()} for ${item.name}: ${group.choices.join(' or ')}.`);
    chosen[key] = match;
  }
  return { id: item.id, name: item.name, qty, options: chosen, note: String(note).slice(0, 200), unit: cents(item.price) };
}

export function priceLines(lines) {
  const subtotal = lines.reduce((sum, l) => sum + l.unit * l.qty, 0);
  const tax = Math.round(subtotal * ORDER.taxRate);
  return { subtotal, tax, total: subtotal + tax };
}

/** The menu as plain text for the system prompt (it's small enough to send whole). */
export function menuText(now = restaurantNow()) {
  return MENU.map((cat) => `${cat.label}:\n` + cat.items.map((item) => {
    const opts = (item.options || []).map((k) => `${OPTION_GROUPS[k].label}: ${OPTION_GROUPS[k].choices.join(' / ')}`);
    const flags = [
      item.tags?.includes('signature') && 'signature',
      item.tags?.includes('weekend') && (availableToday(item, now) ? 'Fri & Sat only' : 'NOT available today (Fri & Sat only)'),
    ].filter(Boolean);
    return `- id=${item.id} | ${item.name} (${item.native}) | ${dollars(cents(item.price))} | ${item.portion}`
      + `${flags.length ? ` | ${flags.join(', ')}` : ''}\n  ${item.desc}${opts.length ? `\n  Caller must choose: ${opts.join('; ')}` : ''}`;
  }).join('\n')).join('\n\n');
}
