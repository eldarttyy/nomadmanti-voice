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
  assert.throws(() => parsePickup('5:10 pm', now), /Too early\. Pickup today is from 5:30 PM to 10:30 PM/);
  assert.throws(() => parsePickup('11:45 pm', now), /Too late/);
  assert.throws(() => parsePickup('midnight', now), /10:30 PM/);
  assert.throws(() => parsePickup('12:00 AM', now), /too late/);
  assert.equal(parsePickup('как можно скорее', now), toMin('17:30'));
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

test('tools: add, merge, remove', async () => {
  const ctx = createCallContext();
  await runTool('add_to_order', { item_id: 'manti', quantity: 1, options: { drink: 'Black tea' } }, ctx);
  await runTool('add_to_order', { item_id: 'manti', quantity: 2, options: { drink: 'black tea' } }, ctx);
  assert.equal(ctx.cart.length, 1);
  assert.equal(ctx.cart[0].qty, 3);
  await runTool('remove_from_order', { item_id: 'manti', quantity: 3 }, ctx);
  assert.equal(ctx.cart.length, 0);
});

test('place_order needs a read-back the caller answered, for the current order', async () => {
  process.env.NM_NOW = '2027-01-12T02:00:00Z'; // Mon 6:00 PM in Seattle
  const ctx = createCallContext();
  ctx.turn = 1;
  await runTool('add_to_order', { item_id: 'manti', quantity: 1, options: { drink: 'Black tea' } }, ctx);
  assert.match((await runTool('place_order', {}, ctx)).error, /confirm_order first/);
  const rb = await runTool('confirm_order', { customer_name: 'Aibek', pickup_time: '7 pm' }, ctx);
  assert.equal(rb.read_back.pickup, '7:00 PM');
  assert.match((await runTool('place_order', {}, ctx)).error, /not answered/); // same turn as the read-back
  ctx.turn = 2;
  await runTool('add_to_order', { item_id: 'pilaf', quantity: 1, options: { drink: 'tea' } }, ctx);
  assert.match((await runTool('place_order', {}, ctx)).error, /changed/);
  delete process.env.NM_NOW;
});
