import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePickup, pickupWindow, validateLine, priceLines, ORDER, toMin } from '../src/restaurant.js';
import { createCallContext, runTool } from '../src/tools.js';

const at = (hhmm, date = '2027-01-12', dow = 2) => ({ date, dow, minutes: toMin(hhmm) });

test('pickup window: prep time, slot rounding, opening and last pickup', () => {
  assert.deepEqual(pickupWindow(at('18:02')), { earliest: toMin('18:30'), latest: toMin(ORDER.lastPickup) });
  assert.equal(pickupWindow(at('08:00')).earliest, toMin(ORDER.open));
  assert.ok(pickupWindow(at('22:50')).closed);
});

test('parsePickup reads how people say times', () => {
  const now = at('17:00');
  assert.equal(parsePickup('asap', now), toMin('17:30'));
  assert.equal(parsePickup('7:30 PM', now), toMin('19:30'));
  assert.equal(parsePickup('7', now), toMin('19:00'));
  assert.equal(parsePickup('19:45', now), toMin('19:45'));
  assert.throws(() => parsePickup('5:10 pm', now), /earliest/);
  assert.throws(() => parsePickup('11:45 pm', now), /last pickup/);
  assert.throws(() => parsePickup('dinner time', now), /Could not read/);
});

test('validateLine demands required choices and matches them loosely', () => {
  assert.throws(() => validateLine({ item_id: 'manti', quantity: 1 }), /Black tea or Canned drink/);
  const line = validateLine({ item_id: 'manti', quantity: 2, options: { drink: 'tea' } });
  assert.deepEqual(line.options, { drink: 'Black tea' });
  assert.throws(() => validateLine({ item_id: 'pizza' }), /No dish/);
  assert.throws(() => validateLine({ item_id: 'manti', quantity: 0, options: { drink: 'tea' } }), /Quantity/);
});

test('prices are in cents with Seattle tax', () => {
  const p = priceLines([{ unit: 2299, qty: 2 }]);
  assert.equal(p.subtotal, 4598);
  assert.equal(p.tax, Math.round(4598 * ORDER.taxRate));
  assert.equal(p.total, p.subtotal + p.tax);
});

test('tools: add, merge, remove, and refuse unconfirmed orders', async () => {
  const ctx = createCallContext();
  await runTool('add_to_order', { item_id: 'manti', quantity: 1, options: { drink: 'Black tea' } }, ctx);
  await runTool('add_to_order', { item_id: 'manti', quantity: 2, options: { drink: 'black tea' } }, ctx);
  assert.equal(ctx.cart.length, 1);
  assert.equal(ctx.cart[0].qty, 3);
  const refused = await runTool('place_order', { customer_name: 'Aibek', pickup_time: 'asap', caller_confirmed: false }, ctx);
  assert.match(refused.error, /yes/);
  await runTool('remove_from_order', { item_id: 'manti', quantity: 3 }, ctx);
  assert.equal(ctx.cart.length, 0);
});
