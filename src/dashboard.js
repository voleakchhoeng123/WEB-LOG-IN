// Everything the admin Dashboard shows, worked out from the database. Read-only: nothing here changes data.
// "Sales" always means orders that are paid, shipped or delivered. Days are Cambodian days (UTC+7, no daylight saving).

const SALES = "('paid', 'shipped', 'delivered')";
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const TZ = 7 * HOUR;
const RANGES = ['today', '7d', '30d', 'month'];
const FORECAST_DAYS = 14;  // how far back we look to learn how fast something sells
const RUNNING_OUT_DAYS = 7; // "selling fast": it will be gone within this many days
const LOW_STOCK = 5;

const localMidnight = (ms) => Math.floor((ms + TZ) / DAY) * DAY - TZ;
// Start of the Cambodian month `offset` months from the one containing `ms`.
const monthStart = (ms, offset = 0) => {
  const d = new Date(ms + TZ);
  return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1) - TZ;
};

// The period being looked at, the matching period just before it (for "up 18%"), and the chart's bars.
// The earlier period is cut at the same point, so "today so far" is compared with "yesterday by the same time".
function periodFor(range, now = Date.now()) {
  const key = RANGES.includes(range) ? range : '7d';
  const today = localMidnight(now);
  let from; let prevFrom; let prevTo;
  if (key === 'today') { from = today; prevFrom = from - DAY; prevTo = now - DAY; }
  else if (key === '7d') { from = today - 6 * DAY; prevFrom = from - 7 * DAY; prevTo = now - 7 * DAY; }
  else if (key === '30d') { from = today - 29 * DAY; prevFrom = from - 30 * DAY; prevTo = now - 30 * DAY; }
  else { from = monthStart(now); prevFrom = monthStart(now, -1); prevTo = Math.min(prevFrom + (now - from), from - 1); }

  const unit = key === 'today' ? 'hour' : 'day';
  const size = unit === 'hour' ? HOUR : DAY;
  const last = key === 'today' ? from + DAY : today + 1; // today: all 24 hours; otherwise up to and including today
  const buckets = [];
  for (let start = from; start < last; start += size) buckets.push({ start, cents: 0 });
  return { key, unit, size, from, to: now + 1, prevFrom, prevTo: prevTo + 1, buckets };
}

// Change since the earlier period: { pct, dir } where dir is 'up', 'down', 'flat' or 'new' (nothing before, something now).
function change(now, before) {
  if (!before) return { pct: null, dir: now ? 'new' : 'flat' };
  const pct = Math.round(((now - before) / before) * 100);
  return { pct, dir: pct > 0 ? 'up' : pct < 0 ? 'down' : 'flat' };
}

// Paid orders that still need you: a code to send, or a parcel to ship.
// (Orders filled automatically from a list of links / codes are already visible to the customer, so they are not here.)
const WAITING = `FROM orders o WHERE o.status = 'paid' AND (o.is_digital = 0 OR
    (o.delivery_info = '' AND NOT EXISTS (SELECT 1 FROM stock_items s WHERE s.order_id = o.id)))`;
// kind: 'send' (digital), 'ship' (parcels) or '' (both). limit 0 = no limit.
function waitingOrders(db, { limit = 0, kind = '', now = Date.now() } = {}) {
  const extra = kind === 'send' ? ' AND o.is_digital = 1' : kind === 'ship' ? ' AND o.is_digital = 0' : '';
  const count = db.prepare(`SELECT COUNT(*) AS n ${WAITING}${extra}`).get().n;
  const rows = db.prepare(`SELECT o.*, COALESCE(o.paid_at, o.created_at) AS since ${WAITING}${extra} ORDER BY since${limit ? ' LIMIT ?' : ''}`)
    .all(...(limit ? [limit] : [])).map((o) => ({
      ...o, action: o.is_digital ? 'send' : 'ship', waited: now - o.since,
      lines: db.prepare('SELECT name, name_km, qty FROM order_items WHERE order_id = ? ORDER BY id').all(o.id),
    }));
  return { count, rows };
}

function buildDashboard(db, { range, now = Date.now() } = {}) {
  const one = (sql, ...args) => db.prepare(sql).get(...args);
  const all = (sql, ...args) => db.prepare(sql).all(...args);
  const p = periodFor(range, now);

  // ---- key numbers for the period, and the one before it ----
  const totals = (from, to) => one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS cents, COUNT(DISTINCT user_id) AS buyers
    FROM orders WHERE status IN ${SALES} AND created_at >= ? AND created_at < ?`, from, to);
  const cur = totals(p.from, p.to);
  const prev = totals(p.prevFrom, p.prevTo);
  const avg = (t) => (t.orders ? Math.round(t.cents / t.orders) : 0);
  const returning = one(`SELECT COUNT(DISTINCT o.user_id) AS n FROM orders o WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ?
    AND EXISTS (SELECT 1 FROM orders e WHERE e.user_id = o.user_id AND e.status IN ${SALES} AND e.created_at < ?)`, p.from, p.to, p.from).n;
  const cancelled = one("SELECT COUNT(*) AS n FROM orders WHERE status = 'cancelled' AND created_at >= ? AND created_at < ?", p.from, p.to).n;
  const signups = one('SELECT COUNT(*) AS n FROM users WHERE is_admin = 0 AND created_at >= ? AND created_at < ?', p.from, p.to).n;
  const allTime = one(`SELECT COUNT(*) AS orders, COALESCE(SUM(total_cents), 0) AS cents FROM orders WHERE status IN ${SALES}`);

  // Net profit = what the products sold for, minus what they cost you, minus payment fees, minus the discounts given
  // (coupons, bundle deals, member discounts). Delivery fees are not counted.
  // Products with no cost entered count as costing nothing, so we say how many of those there are.
  const profitOf = (from, to) => {
    const r = one(`SELECT COALESCE(SUM(oi.qty * (oi.unit_price_cents - COALESCE(oi.cost_cents, 0))), 0) AS gross,
      COUNT(DISTINCT CASE WHEN oi.cost_cents IS NULL THEN COALESCE(oi.product_id, 'n' || oi.name) END) AS nocost
      FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ?`, from, to);
    const o = one(`SELECT COALESCE(SUM(fee_cents), 0) AS fees, COALESCE(SUM(discount_cents + bundle_cents + loyalty_cents), 0) AS off
      FROM orders WHERE status IN ${SALES} AND created_at >= ? AND created_at < ?`, from, to);
    return { cents: r.gross - o.fees - o.off, fees: o.fees, discounts: o.off, missing: r.nocost };
  };
  const profitNow = profitOf(p.from, p.to);
  const profitBefore = profitOf(p.prevFrom, p.prevTo);
  const customers = one('SELECT COUNT(*) AS total, COALESCE(SUM(suspended_at IS NOT NULL), 0) AS suspended FROM users WHERE is_admin = 0');

  const stats = {
    profit: { ...profitNow, change: profitBefore.cents > 0 ? change(profitNow.cents, profitBefore.cents)
      : { pct: null, dir: profitNow.cents > profitBefore.cents ? 'new' : profitNow.cents < profitBefore.cents ? 'down' : 'flat' } },
    customers,
    sales: { cents: cur.cents, change: change(cur.cents, prev.cents) },
    orders: { n: cur.orders, change: change(cur.orders, prev.orders), cancelled },
    average: { cents: avg(cur), change: change(avg(cur), avg(prev)) },
    buyers: { n: cur.buyers, returning, fresh: cur.buyers - returning, signups },
    allTime,
  };

  // ---- sales chart ----
  // Each bar has the sales and the net profit (same rule as the Net profit number above).
  for (const r of all(`SELECT o.created_at, o.total_cents, o.fee_cents + o.discount_cents + o.bundle_cents + o.loyalty_cents AS minus,
      (SELECT COALESCE(SUM(oi.qty * (oi.unit_price_cents - COALESCE(oi.cost_cents, 0))), 0) FROM order_items oi WHERE oi.order_id = o.id) AS gross
      FROM orders o WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ?`, p.from, p.to)) {
    const bar = p.buckets[Math.floor((r.created_at - p.from) / p.size)];
    if (bar) { bar.cents += r.total_cents; bar.profit = (bar.profit || 0) + r.gross - r.minus; }
  }

  // ---- where the money came from ----
  const byMethod = all(`SELECT payment_method AS method, COUNT(*) AS orders, SUM(total_cents) AS cents FROM orders
    WHERE status IN ${SALES} AND created_at >= ? AND created_at < ? GROUP BY payment_method ORDER BY cents DESC`, p.from, p.to);
  const byCategorySales = all(`SELECT c.id, c.name, c.name_km, SUM(oi.qty) AS units, SUM(oi.qty * oi.unit_price_cents) AS cents
    FROM order_items oi JOIN orders o ON o.id = oi.order_id LEFT JOIN products pr ON pr.id = oi.product_id LEFT JOIN categories c ON c.id = pr.category_id
    WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ? GROUP BY c.id ORDER BY cents DESC`, p.from, p.to);
  const bestSellers = all(`SELECT oi.product_id, oi.name, oi.name_km, SUM(oi.qty) AS units, SUM(oi.qty * oi.unit_price_cents) AS cents
    FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.status IN ${SALES} AND o.created_at >= ? AND o.created_at < ?
    GROUP BY COALESCE(oi.product_id, 'n' || oi.name) ORDER BY units DESC, cents DESC, oi.name LIMIT 5`, p.from, p.to);
  // Products on sale for over 30 days with not one sale in the last 30
  const monthAgo = now - 30 * DAY;
  const slowWhere = `FROM products p WHERE p.active = 1 AND p.created_at < ? AND NOT EXISTS (SELECT 1 FROM order_items oi
    JOIN orders o ON o.id = oi.order_id WHERE oi.product_id = p.id AND o.status IN ${SALES} AND o.created_at >= ?)`;
  const slow = { count: one(`SELECT COUNT(*) AS n ${slowWhere}`, monthAgo, monthAgo).n, rows: all(`SELECT p.* ${slowWhere} ORDER BY p.created_at LIMIT 5`, monthAgo, monthAgo) };

  // ---- paid orders that still need you: a code to send, or a parcel to ship ----
  // (Orders filled automatically from a list of links / codes are already visible to the customer, so they are not here.)
  const toSend = waitingOrders(db, { limit: 8, now });

  // ---- top-up requests waiting for you to confirm the money arrived ----
  const topups = {
    count: one("SELECT COUNT(*) AS n FROM topup_requests WHERE status = 'pending'").n,
    rows: all(`SELECT r.*, u.name FROM topup_requests r JOIN users u ON u.id = r.user_id WHERE r.status = 'pending' ORDER BY r.id LIMIT 5`)
      .map((r) => ({ ...r, waited: now - r.created_at })),
  };

  // ---- unpaid orders (they hold their links / codes until paid or cancelled) ----
  const unpaid = {
    count: one("SELECT COUNT(*) AS n FROM orders WHERE status = 'pending'").n,
    held: one("SELECT COUNT(*) AS n FROM stock_items s JOIN orders o ON o.id = s.order_id WHERE o.status = 'pending'").n,
    rows: all(`SELECT o.*, (SELECT COUNT(*) FROM stock_items s WHERE s.order_id = o.id) AS held FROM orders o
      WHERE o.status = 'pending' ORDER BY o.created_at LIMIT 5`).map((o) => ({ ...o, waited: now - o.created_at })),
  };

  // ---- running low: 5 or fewer left, or selling so fast it will be gone within a week ----
  const rate = new Map(all(`SELECT oi.product_id AS id, SUM(oi.qty) AS units FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE o.status != 'cancelled' AND oi.product_id IS NOT NULL AND o.created_at >= ? GROUP BY oi.product_id`, now - FORECAST_DAYS * DAY)
    .map((r) => [r.id, r.units / FORECAST_DAYS])); // units per day
  const watch = all('SELECT * FROM products WHERE active = 1').map((pr) => {
    const perDay = rate.get(pr.id) || 0;
    return { ...pr, daysLeft: perDay > 0 && pr.stock > 0 ? pr.stock / perDay : null };
  }).filter((pr) => pr.stock <= LOW_STOCK || (pr.daysLeft !== null && pr.daysLeft <= RUNNING_OUT_DAYS))
    .sort((a, b) => (a.stock === 0) !== (b.stock === 0) ? (a.stock === 0 ? -1 : 1)
      : (a.daysLeft ?? Infinity) - (b.daysLeft ?? Infinity) || a.stock - b.stock || a.id - b.id);
  const low = { count: watch.length, rows: watch.slice(0, 8) };

  // ---- recent activity ----
  const recent = all('SELECT * FROM orders ORDER BY id DESC LIMIT 5');
  const changes = all(`SELECT l.*, pr.name, pr.name_km, u.email FROM stock_log l JOIN products pr ON pr.id = l.product_id
    JOIN users u ON u.id = l.admin_id ORDER BY l.id DESC LIMIT 5`);

  // ---- stock overview (products on sale) ----
  const overview = one(`SELECT COUNT(*) AS total, COALESCE(SUM(stock > ${LOW_STOCK}), 0) AS ok, COALESCE(SUM(stock BETWEEN 1 AND ${LOW_STOCK}), 0) AS low,
    COALESCE(SUM(stock < 1), 0) AS out FROM products WHERE active = 1`);
  const byCategoryStock = all(`SELECT c.id, c.name, c.name_km, COUNT(pr.id) AS products, COALESCE(SUM(pr.stock), 0) AS units,
    COALESCE(SUM(pr.stock <= ${LOW_STOCK}), 0) AS attention FROM products pr LEFT JOIN categories c ON c.id = pr.category_id
    WHERE pr.active = 1 GROUP BY c.id ORDER BY c.name COLLATE NOCASE`);

  return { period: p, stats, toSend, unpaid, topups, low, byMethod, byCategorySales, bestSellers, slow, recent, changes, overview, byCategoryStock };
}

module.exports = { buildDashboard, waitingOrders, SALES, periodFor, change, RANGES, LOW_STOCK, DAY, HOUR, TZ };
