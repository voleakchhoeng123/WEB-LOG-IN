// The numbers behind the Dashboard, checked on their own at a fixed moment in time.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { openDb } = require('../src/db');
const { buildDashboard, periodFor, change, DAY, HOUR, TZ } = require('../src/dashboard');

// 12 Dec 2026, 12:30 in Cambodia (05:30 UTC). Local midnight that day is 11 Dec 17:00 UTC.
const NOW = Date.UTC(2026, 11, 12, 5, 30);
const TODAY = Date.UTC(2026, 11, 11, 17, 0);
const OLD = TODAY - 100 * DAY; // an account / product created long before any window

function fresh() {
  const db = openDb(':memory:');
  let n = 0;
  const api = {
    db,
    user(name, { admin = 0, at = OLD } = {}) {
      return Number(db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin) VALUES (?, ?, ?, ?, ?)')
        .run(`${name.toLowerCase().replace(/\W/g, '')}${++n}@x.com`, name, 'x', at, admin).lastInsertRowid);
    },
    product(name, { stock = 10, active = 1, created = OLD, cat = null, mode = 'manual', digital = 1 } = {}) {
      return Number(db.prepare(`INSERT INTO products (name, name_km, price_cents, stock, active, is_digital, delivery_mode, category_id, created_at)
        VALUES (?, NULL, 100, ?, ?, ?, ?, ?, ?)`).run(name, stock, active, digital, mode, cat, created).lastInsertRowid);
    },
    category(name) { return Number(db.prepare('INSERT INTO categories (name, created_at) VALUES (?, 1)').run(name).lastInsertRowid); },
    order({ user, status = 'paid', cents = 1000, at = NOW, method = 'aba', lines = [], digital = 1, info = '', gid = '', paidAt = null, province = '', name = 'Buyer' }) {
      const id = Number(db.prepare(`INSERT INTO orders (user_id, status, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate,
        ship_name, ship_phone, ship_province, ship_address, is_digital, contact, account_info, delivery_info, paid_at, created_at)
        VALUES (?, ?, ?, ?, 0, ?, 4100, ?, '012345678', ?, '', ?, '@x', ?, ?, ?, ?)`)
        .run(user, status, method, cents, cents, name, province, digital, gid, info, paidAt, at).lastInsertRowid);
      for (const [pid, qty, unit] of lines) {
        const p = db.prepare('SELECT name FROM products WHERE id = ?').get(pid);
        db.prepare('INSERT INTO order_items (order_id, product_id, name, unit_price_cents, qty) VALUES (?, ?, ?, ?, ?)').run(id, pid, p.name, unit ?? 100, qty);
      }
      return id;
    },
    item(product, value, order = null) {
      db.prepare('INSERT INTO stock_items (product_id, value, order_id, created_at) VALUES (?, ?, ?, 1)').run(product, value, order);
    },
  };
  return api;
}
const dash = (api, range = '7d') => buildDashboard(api.db, { range, now: NOW });

test('periods: the right number of bars, aligned to Cambodian midnight, unknown values fall back to 7 days', () => {
  const p = (r) => periodFor(r, NOW);
  assert.equal(p('today').buckets.length, 24);
  assert.equal(p('7d').buckets.length, 7);
  assert.equal(p('30d').buckets.length, 30);
  assert.equal(p('month').buckets.length, 12); // 1 to 12 December
  for (const bad of ['', undefined, 'year', '7D', "7d'; DROP", '__proto__']) assert.equal(p(bad).key, '7d', String(bad));

  assert.equal(p('today').from, TODAY);
  assert.equal(p('7d').from, TODAY - 6 * DAY);
  assert.equal(p('30d').from, TODAY - 29 * DAY);
  assert.equal(p('month').from, Date.UTC(2026, 10, 30, 17, 0)); // 1 Dec 00:00 in Cambodia
  for (const r of ['today', '7d', '30d', 'month']) {
    const x = p(r);
    x.buckets.forEach((b, i) => assert.equal(b.start, x.from + i * x.size, `${r} bar ${i}`)); // contiguous, no gaps
    assert.equal(x.to, NOW + 1);
  }
  assert.equal(p('today').unit, 'hour');
  assert.equal(p('7d').unit, 'day');
});

test('the earlier period has the same length and is cut at the same point', () => {
  const p = periodFor('7d', NOW);
  assert.equal(p.prevTo - p.prevFrom, p.to - p.from);
  assert.equal(p.prevFrom, p.from - 7 * DAY);
  const t = periodFor('today', NOW);
  assert.equal(t.prevFrom, TODAY - DAY);
  assert.equal(t.prevTo - t.prevFrom, t.to - t.from); // yesterday up to 12:30, not the whole day
  const m = periodFor('month', NOW);
  assert.equal(m.prevFrom, Date.UTC(2026, 9, 31, 17, 0)); // 1 Nov, Cambodia
  assert.equal(m.prevTo - m.prevFrom, m.to - m.from);
  // early in a month the earlier period can never run into the current month
  const early = periodFor('month', Date.UTC(2026, 11, 1, 3, 0)); // 1 Dec, 10:00 Cambodia
  assert.ok(early.prevTo <= early.from);
});

test('the earlier month of a 31-day vs 30-day month never overlaps the current one', () => {
  const now = Date.UTC(2026, 2, 31, 10, 0); // 31 March: February only has 28 days
  const m = periodFor('month', now);
  assert.ok(m.prevTo <= m.from, 'must stop at the end of February');
  assert.equal(m.prevFrom, Date.UTC(2026, 1, 1) - TZ);
});

test('change: up, down, flat, and "new" when there was nothing before', () => {
  assert.deepEqual(change(150, 100), { pct: 50, dir: 'up' });
  assert.deepEqual(change(80, 100), { pct: -20, dir: 'down' });
  assert.deepEqual(change(100, 100), { pct: 0, dir: 'flat' });
  assert.deepEqual(change(5, 0), { pct: null, dir: 'new' });
  assert.deepEqual(change(0, 0), { pct: null, dir: 'flat' });
  assert.deepEqual(change(0, 100), { pct: -100, dir: 'down' });
  assert.deepEqual(change(1003, 1000), { pct: 0, dir: 'flat' }); // rounds to 0%
  assert.deepEqual(change(2000, 1567), { pct: 28, dir: 'up' });
});

test('an empty shop gives zeros, never errors or NaN', () => {
  const d = dash(fresh());
  assert.deepEqual([d.stats.sales.cents, d.stats.orders.n, d.stats.average.cents, d.stats.buyers.n], [0, 0, 0, 0]);
  assert.deepEqual([d.toSend.count, d.unpaid.count, d.low.count, d.slow.count], [0, 0, 0, 0]);
  assert.equal(d.stats.sales.change.dir, 'flat');
  assert.equal(JSON.stringify(d).includes('NaN'), false);
  assert.ok(d.period.buckets.every((b) => b.cents === 0));
});

test('key numbers: only paid / shipped / delivered orders are sales; compared with the period before', () => {
  const a = fresh();
  const A = a.user('Anna'); const B = a.user('Bora'); const C = a.user('Chan'); const D = a.user('Dina');
  const from = TODAY - 6 * DAY;
  // this period
  a.order({ user: A, status: 'paid', cents: 1000, at: TODAY + HOUR });
  a.order({ user: D, status: 'shipped', cents: 2000, at: TODAY - DAY }); // Dina: her first ever purchase
  a.order({ user: A, status: 'delivered', cents: 3000, at: from }); // exactly at the start: counts
  a.order({ user: C, status: 'pending', cents: 9900, at: TODAY });   // not a sale
  a.order({ user: C, status: 'cancelled', cents: 9900, at: TODAY });
  a.order({ user: C, status: 'paid', cents: 9900, at: NOW + 1 });   // after "now": not yet
  // the period before
  a.order({ user: B, status: 'paid', cents: 2500, at: from - 2 * DAY });
  a.order({ user: B, status: 'delivered', cents: 1500, at: from - 5 * DAY });
  // 1 ms before the start: the earlier period is cut at the same time of day as "now" (same stretch a week ago),
  // so this order falls in the gap between the two windows and counts in neither. It is still in the all-time totals.
  a.order({ user: B, status: 'paid', cents: 700, at: from - 1 });
  // Anna bought before this period, so she is a returning buyer; Dina is new. (Bora only bought in the earlier period.)
  a.order({ user: A, status: 'delivered', cents: 500, at: from - 20 * DAY });
  a.user('Fresh One', { at: TODAY - 2 * DAY }); a.user('Fresh Two', { at: from }); a.user('Staff', { admin: 1, at: TODAY - DAY }); a.user('Old Timer', { at: from - 1 });

  const d = dash(a);
  const s = d.stats;
  assert.deepEqual([s.sales.cents, s.orders.n, s.average.cents], [6000, 3, 2000]);
  assert.deepEqual(s.sales.change, { pct: 50, dir: 'up' });    // 6000 vs 4000 (2500 + 1500)
  assert.deepEqual(s.orders.change, { pct: 50, dir: 'up' });   // 3 orders vs 2
  assert.deepEqual(s.average.change, { pct: 0, dir: 'flat' }); // 2000 vs 2000
  assert.equal(s.orders.cancelled, 1);
  assert.deepEqual({ buyers: s.buyers.n, returning: s.buyers.returning, fresh: s.buyers.fresh }, { buyers: 2, returning: 1, fresh: 1 });
  assert.equal(s.buyers.signups, 2); // staff and accounts outside the window are not sign-ups
  // all time has no date limit: it also includes the order dated after "now" (a $99 one that can't happen in real life)
  assert.deepEqual({ ...s.allTime }, { orders: 8, cents: 6000 + 4000 + 700 + 500 + 9900 });
});

test('the chart: orders land in the right bar, edges included / excluded correctly', () => {
  const a = fresh(); const u = a.user('Edge');
  const from = TODAY - 6 * DAY;
  a.order({ user: u, cents: 100, at: from });                  // first bar, first instant
  a.order({ user: u, cents: 10, at: from + DAY - 1 });         // first bar, last instant
  a.order({ user: u, cents: 200, at: from + DAY });            // second bar
  a.order({ user: u, cents: 400, at: NOW });                   // last bar (today), right now
  a.order({ user: u, cents: 800, at: NOW + 1 });               // the future: ignored
  a.order({ user: u, cents: 1600, at: from - 1 });             // before the window: ignored
  a.order({ user: u, status: 'pending', cents: 3200, at: TODAY }); // not a sale
  const bars = dash(a).period.buckets;
  assert.deepEqual(bars.map((b) => b.cents), [110, 200, 0, 0, 0, 0, 400]);

  const hours = dash(a, 'today').period.buckets;
  assert.equal(hours.length, 24);
  assert.equal(hours[12].cents, 400);                           // 12:30 is in the 12:00 bar
  assert.equal(hours.reduce((n, b) => n + b.cents, 0), 400);
  a.order({ user: u, cents: 5, at: TODAY });                    // 00:00 sharp
  a.order({ user: u, cents: 6, at: TODAY + HOUR - 1 });         // 00:59:59.999
  a.order({ user: u, cents: 7, at: TODAY + HOUR });             // 01:00
  const h2 = dash(a, 'today').period.buckets;
  assert.deepEqual([h2[0].cents, h2[1].cents], [11, 7]);
});

test('payment methods: totals per method, biggest first; only sales', () => {
  const a = fresh(); const u = a.user('Pay');
  a.order({ user: u, cents: 1000, method: 'aba' }); a.order({ user: u, cents: 3000, method: 'aba', status: 'delivered' });
  a.order({ user: u, cents: 2500, method: 'wing' }); a.order({ user: u, cents: 100, method: 'acleda' });
  a.order({ user: u, cents: 9999, method: 'cod', status: 'pending' }); a.order({ user: u, cents: 9999, method: 'cod', status: 'cancelled' });
  assert.deepEqual(dash(a).byMethod.map((m) => ({ ...m })), [
    { method: 'aba', orders: 2, cents: 4000 }, { method: 'wing', orders: 1, cents: 2500 }, { method: 'acleda', orders: 1, cents: 100 }]);
});

test('sales by category: item revenue only (no delivery fee), "no category" included, hidden products still count', () => {
  const a = fresh(); const u = a.user('Cat');
  const games = a.category('Games');
  const dia = a.product('Diamonds', { cat: games }); const mug = a.product('Mug'); const old = a.product('Retired', { cat: games, active: 0 });
  a.order({ user: u, cents: 9999, lines: [[dia, 3, 150], [mug, 1, 500]] });   // total_cents is not used: items are
  a.order({ user: u, cents: 1, lines: [[old, 2, 300]] });
  a.order({ user: u, status: 'pending', lines: [[dia, 9, 150]] });
  const rows = dash(a).byCategorySales.map((r) => ({ name: r.name, units: r.units, cents: r.cents }));
  assert.deepEqual(rows, [{ name: 'Games', units: 5, cents: 450 + 600 }, { name: null, units: 1, cents: 500 }]);
});

test('best sellers: most units first (then revenue), top 5, only sales in the period', () => {
  const a = fresh(); const u = a.user('Best');
  const ps = ['A', 'B', 'C', 'D', 'E', 'F'].map((n) => a.product(n));
  const buy = (p, qty, unit, o = {}) => a.order({ user: u, lines: [[ps[p], qty, unit]], ...o });
  buy(0, 5, 100); buy(1, 5, 300); buy(2, 9, 100); buy(3, 2, 100); buy(4, 1, 100); buy(5, 1, 50);
  buy(0, 99, 100, { status: 'pending' }); buy(1, 99, 100, { status: 'cancelled' });          // do not count
  buy(2, 99, 100, { at: TODAY - 7 * DAY });                                                 // before the 7 days
  const rows = dash(a).bestSellers.map((r) => [r.name, r.units, r.cents]);
  assert.deepEqual(rows, [['C', 9, 900], ['B', 5, 1500], ['A', 5, 500], ['D', 2, 200], ['E', 1, 100]]); // F misses the top 5
  assert.equal(dash(a, '30d').bestSellers[0].name, 'C'); // the longer period also sees the older sale of C
  assert.equal(dash(a, '30d').bestSellers[0].units, 108);
});

test('slow movers: on sale 30+ days, visible, and no sale in the last 30 days', () => {
  const a = fresh(); const u = a.user('Slow');
  const sold = a.product('Sold Lately'); const slow = a.product('Slow One', { created: NOW - 90 * DAY });
  const newbie = a.product('Brand New', { created: NOW - 5 * DAY }); const hidden = a.product('Hidden Slow', { active: 0 });
  const longAgo = a.product('Sold Long Ago');
  a.order({ user: u, lines: [[sold, 1]], at: NOW - 3 * DAY });
  a.order({ user: u, lines: [[longAgo, 1]], at: NOW - 45 * DAY });
  a.order({ user: u, status: 'pending', lines: [[slow, 1]], at: NOW - DAY }); // unpaid is not a sale
  const d = dash(a);
  assert.deepEqual(d.slow.rows.map((p) => p.name).sort(), ['Slow One', 'Sold Long Ago']);
  assert.equal(d.slow.count, 2);
  assert.ok(![newbie, hidden, sold].some((id) => d.slow.rows.some((r) => r.id === id)));
  for (let i = 0; i < 9; i++) a.product(`Filler ${i}`);
  const more = dash(a);
  assert.equal(more.slow.rows.length, 5);        // shows 5
  assert.equal(more.slow.count, 11);             // counts them all
});

test('to send or ship: paid orders that still need you, oldest payment first', () => {
  const a = fresh(); const u = a.user('Send');
  const code = a.product('Gift Code'); const listed = a.product('Link', { mode: 'items' }); const mug = a.product('Mug', { digital: 0 });
  const waiting = (o) => a.order({ user: u, ...o });
  const send = waiting({ lines: [[code, 2]], paidAt: NOW - 5 * HOUR, name: 'Needs Code' });                     // manual digital, nothing typed yet
  const topup = waiting({ lines: [[code, 1]], gid: '123456 (2043)', paidAt: NOW - 30 * HOUR, name: 'Top Up' });  // older, so first
  const ship = waiting({ digital: 0, province: 'Kampot', lines: [[mug, 1]], at: NOW - 2 * HOUR, name: 'Parcel' }); // no paid_at: falls back to when it was placed
  const done = waiting({ info: 'LOGIN: x / y', lines: [[code, 1]], name: 'Already Sent' });                      // code typed in: done
  const auto = waiting({ lines: [[listed, 1]], name: 'Auto Delivered' }); a.item(listed, 'link-1', auto);         // list item assigned: customer already sees it
  for (const status of ['pending', 'shipped', 'delivered', 'cancelled']) waiting({ status, name: `Not ${status}` });

  const t = dash(a).toSend;
  assert.equal(t.count, 3);
  assert.deepEqual(t.rows.map((o) => [o.ship_name, o.action]), [['Top Up', 'send'], ['Needs Code', 'send'], ['Parcel', 'ship']]);
  assert.deepEqual(t.rows.map((o) => Math.round(o.waited / HOUR)), [30, 5, 2]);
  assert.equal(t.rows[0].account_info, '123456 (2043)');
  assert.deepEqual(t.rows[1].lines.map((l) => `${l.name} x${l.qty}`), ['Gift Code x2']);
  assert.equal(t.rows[2].ship_province, 'Kampot');
  assert.ok(![done, auto].some((id) => t.rows.some((o) => o.id === id)));
  assert.ok(send && topup && ship);

  for (let i = 0; i < 10; i++) waiting({ lines: [[code, 1]], paidAt: NOW - i * HOUR });
  const lots = dash(a).toSend;
  assert.equal(lots.rows.length, 8); // shows 8
  assert.equal(lots.count, 13);      // counts all
});

test('waiting for payment: only pending orders, oldest first, with the items each one is holding', () => {
  const a = fresh(); const u = a.user('Unpaid'); const link = a.product('Link', { mode: 'items' });
  const old = a.order({ user: u, status: 'pending', at: NOW - 80 * HOUR, name: 'Old' });
  const mid = a.order({ user: u, status: 'pending', at: NOW - 30 * HOUR, name: 'Mid' });
  a.order({ user: u, status: 'pending', at: NOW - 2 * HOUR, name: 'New' });
  a.order({ user: u, status: 'paid', at: NOW - 200 * HOUR }); a.order({ user: u, status: 'cancelled', at: NOW - 300 * HOUR });
  a.item(link, 'a', old); a.item(link, 'b', old); a.item(link, 'c', mid); a.item(link, 'free'); // 'free' is not held
  const paid = a.order({ user: u, status: 'paid' }); a.item(link, 'sold', paid);               // held by a PAID order: not counted here
  const d = dash(a).unpaid;
  assert.equal(d.count, 3);
  assert.equal(d.held, 3);
  assert.deepEqual(d.rows.map((o) => [o.ship_name, o.held, Math.round(o.waited / HOUR)]), [['Old', 2, 80], ['Mid', 1, 30], ['New', 0, 2]]);
  for (let i = 0; i < 6; i++) a.order({ user: u, status: 'pending', at: NOW - i * HOUR });
  const more = dash(a).unpaid;
  assert.equal(more.rows.length, 5);
  assert.equal(more.count, 9);
});

test('running low: 5 or fewer, or selling so fast it will be gone within a week', () => {
  const a = fresh(); const u = a.user('Low');
  const sold = (p, qty, o = {}) => a.order({ user: u, lines: [[p, qty]], at: NOW - DAY, ...o });
  const out = a.product('Sold Out', { stock: 0 });
  const few = a.product('Few', { stock: 4 });
  const fast = a.product('Fast Seller', { stock: 20 });      // 70 sold in 14 days = 5 a day -> 4 days left
  const slowish = a.product('Slowish', { stock: 20 });       // 14 sold = 1 a day -> 20 days left: fine
  const cancelledOnly = a.product('Only Cancelled', { stock: 20 }); // cancelled sales do not show demand
  const hiddenLow = a.product('Hidden Low', { stock: 1, active: 0 });
  const edge = a.product('Edge', { stock: 6 });               // 14 sold = 1 a day -> 6 days: listed
  sold(fast, 70); sold(slowish, 14); sold(cancelledOnly, 140, { status: 'cancelled' }); sold(edge, 14);
  sold(few, 14);                                              // 4 left at 1 a day = 4 days
  sold(fast, 500, { at: NOW - 20 * DAY });                    // older than 14 days: not part of the pace
  const d = dash(a).low;
  assert.deepEqual(d.rows.map((p) => p.name), ['Sold Out', 'Few', 'Fast Seller', 'Edge']); // out first, then soonest to run out
  assert.deepEqual(d.rows.map((p) => (p.daysLeft === null ? null : Math.round(p.daysLeft))), [null, 4, 4, 6]);
  assert.equal(d.count, 4);
  assert.ok(![slowish, cancelledOnly, hiddenLow].some((id) => d.rows.some((p) => p.id === id)));
  assert.ok(out);

  for (let i = 0; i < 10; i++) a.product(`Almost ${i}`, { stock: 3 });
  const lots = dash(a).low;
  assert.equal(lots.rows.length, 8);
  assert.equal(lots.count, 14);
  assert.equal(lots.rows[0].name, 'Sold Out'); // the most urgent are always the ones shown
});

test('stock overview counts products on sale by how much is left, and by category', () => {
  const a = fresh(); const c = a.category('Games');
  a.product('Plenty', { stock: 50, cat: c }); a.product('Six', { stock: 6, cat: c }); a.product('Five', { stock: 5 });
  a.product('One', { stock: 1 }); a.product('Zero', { stock: 0 }); a.product('Hidden', { stock: 0, active: 0 });
  const d = dash(a);
  assert.deepEqual({ ...d.overview }, { total: 5, ok: 2, low: 2, out: 1 });
  const games = d.byCategoryStock.find((r) => r.name === 'Games');
  assert.deepEqual({ products: games.products, units: games.units, attention: games.attention }, { products: 2, units: 56, attention: 0 });
  const none = d.byCategoryStock.find((r) => r.id === null);
  assert.deepEqual({ products: none.products, units: none.units, attention: none.attention }, { products: 3, units: 6, attention: 3 });
});

test('recent orders and stock changes: newest first, five each', () => {
  const a = fresh(); const u = a.user('Recent'); const admin = a.user('Boss', { admin: 1 }); const p = a.product('Thing');
  for (let i = 0; i < 8; i++) a.order({ user: u });
  for (let i = 0; i < 8; i++) a.db.prepare('INSERT INTO stock_log (product_id, admin_id, old_stock, new_stock, created_at) VALUES (?, ?, ?, ?, ?)').run(p, admin, i, i + 1, NOW + i);
  const d = dash(a);
  assert.deepEqual(d.recent.map((o) => o.id), [8, 7, 6, 5, 4]);
  assert.deepEqual(d.changes.map((c) => c.new_stock), [8, 7, 6, 5, 4]);
});

test('hostile or odd range values never reach the database or break the numbers', () => {
  const a = fresh();
  for (const range of ["7d' OR '1'='1", '30d;DROP TABLE orders', '../../etc', 'month ', '\u0000', 'x'.repeat(5000), { toString: () => 'today' }]) {
    const d = buildDashboard(a.db, { range, now: NOW });
    assert.ok(['today', '7d', '30d', 'month'].includes(d.period.key));
  }
  assert.equal(a.db.prepare('SELECT COUNT(*) AS n FROM orders').get().n, 0);
});
