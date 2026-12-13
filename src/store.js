// Tiny JSON-file store: phone orders and what we remember about callers.
// Fine for a demo with one process; swap for SQLite/Postgres before real traffic.

import fs from 'node:fs';
import path from 'node:path';
import { CONFIG } from './config.js';

let db = { orders: [], callers: {} };
try { db = JSON.parse(fs.readFileSync(CONFIG.dataFile, 'utf8')); } catch { /* first run */ }

function save() {
  fs.mkdirSync(path.dirname(CONFIG.dataFile), { recursive: true });
  const tmp = `${CONFIG.dataFile}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(db, null, 2));
  fs.renameSync(tmp, CONFIG.dataFile);
}

/** { name, orders: [{ id, items, at }], calls } or null. Keyed by the caller's E.164 number. */
export const getCaller = (phone) => (phone && db.callers[phone]) || null;

export function noteCall(phone) {
  if (!phone) return;
  const c = (db.callers[phone] ??= { name: null, orders: [], calls: 0 });
  c.calls += 1;
  c.lastCall = new Date().toISOString();
  save();
}

export function saveOrder(order) {
  db.orders.push(order);
  if (order.phone) {
    const c = (db.callers[order.phone] ??= { name: null, orders: [], calls: 0 });
    c.name = order.name || c.name;
    c.orders = [...c.orders, { id: order.id, items: order.summary, at: order.createdAt }].slice(-5);
  }
  save();
}

export const listOrders = () => db.orders;
