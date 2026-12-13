// What the agent can do during a call. Schemas go to the LLM; runTool executes them against
// the call's context (cart, caller, callbacks into the phone connection).

import { randomInt } from 'node:crypto';
import { CONFIG, LANGUAGES } from './config.js';
import { ORDER, INFO, validateLine, priceLines, parsePickup, pickupWindow, restaurantNow, fmtTime, dollars } from './restaurant.js';
import { saveOrder, listOrders } from './store.js';
import { sendSms } from './sms.js';

const fn = (name, description, properties = {}, required = []) =>
  ({ type: 'function', function: { name, description, parameters: { type: 'object', properties, required } } });

export const TOOLS = [
  fn('add_to_order', 'Add a dish to the caller\'s pickup order. Call it once per dish as the caller orders.', {
    item_id: { type: 'string', description: 'Menu id, e.g. "manti"' },
    quantity: { type: 'integer', minimum: 1 },
    options: { type: 'object', description: 'Required choices by group key, e.g. {"drink": "Black tea"}. ONLY choices the caller actually said: never guess. Leave a choice out and the tool tells you what to ask.', additionalProperties: { type: 'string' } },
    note: { type: 'string', description: 'Kitchen note, e.g. "no onion"' },
  }, ['item_id', 'quantity']),
  fn('remove_from_order', 'Remove a dish from the order (all of it, or reduce by quantity).', {
    item_id: { type: 'string' },
    quantity: { type: 'integer', minimum: 1, description: 'How many to remove; omit to remove the line' },
  }, ['item_id']),
  fn('review_order', 'Get the current order with subtotal, tax, total and the pickup window, to read back to the caller.'),
  fn('confirm_order', 'When the order is complete and you have a name and pickup time: check them and get the read-back. Then read it to the caller and ask if it is right. Does NOT place the order.', {
    customer_name: { type: 'string' },
    pickup_time: { type: 'string', description: '"asap" or a time like "7:30 PM"' },
  }, ['customer_name', 'pickup_time']),
  fn('place_order', 'Send the confirmed order to the kitchen. Only in the turn where the caller said yes to your confirm_order read-back.'),
  fn('switch_language', 'Switch the phone call\'s speech language when the caller speaks or asks for another language.', {
    language: { type: 'string', enum: Object.keys(LANGUAGES) },
  }, ['language']),
  fn('transfer_to_staff', 'Hand the call to a person at the restaurant: caller asks for one, catering, complaints, anything you cannot handle.', {
    reason: { type: 'string' },
  }, ['reason']),
  fn('end_call', 'Hang up after you have said goodbye.'),
];

/** Fresh per-call state. The phone relay (or the text REPL) fills in the callbacks. */
export function createCallContext({ phone = null, callSid = null, caller = null } = {}) {
  return {
    phone, callSid, caller,
    cart: [],
    cartVersion: 0, // bumps on every cart change, so a read-back goes stale when the order changes
    turn: 0,        // caller utterances so far (the agent counts them)
    pending: null,  // the read-back the caller is being asked to confirm
    lang: 'en',
    placed: null,
    onLanguage: () => {},
    onEnd: () => {}, // ({ reason, handoff }) — handoff: true means transfer to staff
  };
}

const cartView = (cart) => {
  const p = priceLines(cart);
  return {
    items: cart.map((l) => ({ item_id: l.id, name: l.name, qty: l.qty, options: l.options, note: l.note || undefined, line_total: dollars(l.unit * l.qty) })),
    subtotal: dollars(p.subtotal), tax: dollars(p.tax), total: dollars(p.total),
  };
};

const HANDLERS = {
  add_to_order(args, ctx) {
    const line = validateLine(args);
    const same = ctx.cart.find((l) => l.id === line.id && JSON.stringify(l.options) === JSON.stringify(line.options) && l.note === line.note);
    if (same) same.qty = Math.min(same.qty + line.qty, ORDER.maxQty); else ctx.cart.push(line);
    ctx.cartVersion += 1;
    return { ok: true, order: cartView(ctx.cart) };
  },

  remove_from_order({ item_id, quantity }, ctx) {
    const i = ctx.cart.findIndex((l) => l.id === item_id);
    if (i < 0) return { error: `${item_id} is not in the order.` };
    if (quantity && ctx.cart[i].qty > quantity) ctx.cart[i].qty -= quantity; else ctx.cart.splice(i, 1);
    ctx.cartVersion += 1;
    return { ok: true, order: cartView(ctx.cart) };
  },

  review_order(_args, ctx) {
    const win = pickupWindow();
    return {
      order: cartView(ctx.cart),
      pickup: win.closed ? { closed: win.closed } : { earliest: fmtTime(win.earliest), latest: fmtTime(win.latest) },
      payment: 'Pay at pickup.',
    };
  },

  confirm_order({ customer_name, pickup_time }, ctx) {
    if (ctx.placed) return { error: `Order ${ctx.placed} was already placed on this call.` };
    if (!ctx.cart.length) return { error: 'The order is empty.' };
    const name = String(customer_name || '').trim().slice(0, 60);
    if (!name) return { error: 'Ask for a name for the order.' };
    const pickup = fmtTime(parsePickup(pickup_time)); // throws with a speakable reason
    ctx.pending = { version: ctx.cartVersion, turn: ctx.turn, name, pickupInput: pickup_time };
    return {
      read_back: { ...cartView(ctx.cart), name, pickup, payment: 'pay at pickup' },
      next: 'Read the dishes, total, name and pickup time back in one or two sentences and ask if it is right. Call place_order only after the caller says yes.',
    };
  },

  async place_order(_args, ctx) {
    if (ctx.placed) return { error: `Order ${ctx.placed} was already placed on this call.` };
    const p = ctx.pending;
    if (!p) return { error: 'Call confirm_order first, read it back, and wait for the caller to say yes.' };
    if (p.version !== ctx.cartVersion) return { error: 'The order changed since the read-back. Call confirm_order again and read it back.' };
    if (ctx.turn <= p.turn) return { error: 'The caller has not answered the read-back yet. Ask if it is right and wait.' };
    const name = p.name;
    const now = restaurantNow();
    const pickup = fmtTime(parsePickup(p.pickupInput, now)); // re-check: the time may have passed

    // Short and all digits, so it's easy to say and hear on the phone.
    const taken = new Set(listOrders().map((o) => o.id));
    let id;
    do id = `NM-${String(randomInt(1000, 10000))}`; while (taken.has(id));
    const money = priceLines(ctx.cart);
    const summary = ctx.cart.map((l) =>
      `${l.qty}× ${l.name}${Object.values(l.options).length ? ` (${Object.values(l.options).join(', ')})` : ''}${l.note ? ` — ${l.note}` : ''}`);
    const order = {
      id, source: 'phone', createdAt: new Date().toISOString(), date: now.date,
      name, phone: ctx.phone, pickup, lang: ctx.lang, lines: ctx.cart, summary,
      subtotal: money.subtotal, tax: money.tax, total: money.total, payment: 'pay at pickup',
    };
    saveOrder(order);
    ctx.placed = id;

    const kitchen = CONFIG.kitchenSms || ORDER.sms;
    await Promise.all([
      sendSms(kitchen, `PHONE ORDER ${id} — pickup ${pickup}\n${name} ${ctx.phone || ''}\n${summary.join('\n')}\nTotal ${dollars(money.total)} (pay at pickup)`),
      ctx.phone && sendSms(ctx.phone, `${INFO.name}: order ${id} confirmed for pickup at ${pickup}.\n${summary.join('\n')}\nTotal ${dollars(money.total)}, pay at pickup. ${INFO.address}`),
    ]);
    // Digits spaced out, so the model says "six, zero, six, five", not "six thousand sixty-five".
    return { ok: true, order_number: id.slice(3), say_order_number_as: id.slice(3).split('').join(', '), pickup, total: dollars(money.total), texted_caller: Boolean(ctx.phone) };
  },

  switch_language({ language }, ctx) {
    if (!LANGUAGES[language]) return { error: `Unsupported language ${language}.` };
    ctx.lang = language;
    ctx.onLanguage(language);
    return { ok: true, now_speaking: LANGUAGES[language].name };
  },

  transfer_to_staff({ reason }, ctx) {
    ctx.transferring = true;
    ctx.onEnd({ reason, handoff: true });
    return { ok: true, note: 'Tell the caller you are connecting them now, in one short sentence.' };
  },

  end_call(_args, ctx) {
    ctx.onEnd({ reason: 'goodbye', handoff: false });
    return { ok: true };
  },
};

export async function runTool(name, args, ctx) {
  const handler = HANDLERS[name];
  if (!handler) return { error: `Unknown tool ${name}` };
  try {
    return await handler(args || {}, ctx);
  } catch (err) {
    return { error: err.message };
  }
}
