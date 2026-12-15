// Shop routes: catalog, cart, checkout, orders and the admin pages.
const { esc, views } = require('./views');
const { usd, khr, parseUsd } = require('./money');
const { t, productNames, localDescription } = require('./i18n');
const { PROVINCES, STATUSES, STATUS_LABEL, PAYMENT_ORDER, PAYMENT_LABEL, PRODUCT_TYPES, DELIVERY_MODES, productTypeKey, TYPE_SQL } = require('./shopData');
const { shopViews: sv, orderNo, MAX_QTY } = require('./shopViews');
const { buildDashboard, SALES } = require('./dashboard');
const { createActivity } = require('./activity');
const { createSettings } = require('./settings');
const { createWallet } = require('./wallet');
const { createTgActions } = require('./tgActions');
const { createExtras } = require('./extras');
const { createPromos, livePrice } = require('./promos');
const { registerPromos } = require('./promosRoutes');
const { registerExtras } = require('./extrasRoutes');
const { gate, can, firstAllowedPath } = require('./staff');
const { registerStaff } = require('./staffRoutes');
const { registerAccount } = require('./account');
const { registerAdminExtra } = require('./adminExtra');
const { registerBackoffice, createChat } = require('./backoffice');
const { adminViews: av } = require('./adminViews');

// Thrown inside a transaction to show a friendly message and undo everything.
class ShopError extends Error {}

const toId = (v) => {
  const n = Number(String(v ?? '').trim());
  return Number.isSafeInteger(n) && n > 0 ? n : null;
};
const text = (v) => String(v ?? '').trim();

const { normalizePhone } = require('./phone');
const { createProofs, registerProofs } = require('./proofs');
const { qrSvg } = require('./khqr');
const { createKhqrPay } = require('./khqrPay');
const { createPhotos, registerPhotos, imageOf } = require('./photos');
const { createPayQr, registerPayQr } = require('./payQr');
const { createCoupons, normCode } = require('./coupons');

// How the shop can be sorted (?sort=...). Popular = most units sold in paid orders during the last 90 days.
const MY_ORDERS_PER_PAGE = 20;
const { pageOf } = require('./views');
const SORTS = {
  new: 'id DESC',
  price_asc: 'price_cents ASC, id DESC',
  price_desc: 'price_cents DESC, id DESC',
  popular: `(SELECT COALESCE(SUM(oi.qty), 0) FROM order_items oi JOIN orders o ON o.id = oi.order_id
    WHERE oi.product_id = products.id AND o.status IN ('paid', 'shipped', 'delivered') AND o.created_at > unixepoch('now', '-90 days') * 1000) DESC, id DESC`,
};

function registerShop(app, { db, render, csrfToken, flash, limiter, shop, notifier, notices, backups, bakong: bakongCfg = {} }) {
  const q = {
    product: db.prepare('SELECT * FROM products WHERE id = ?'),
    // One statement per sort order (the ORDER BY comes from this fixed list, never from the address bar).
    search: Object.fromEntries(Object.entries(SORTS).map(([k, order]) => [k, db.prepare(`SELECT * FROM products WHERE active = 1
      AND (name LIKE ? ESCAPE '\\' OR name_km LIKE ? ESCAPE '\\')
      AND (? = '' OR ${TYPE_SQL} = ?) AND (? = 0 OR category_id = ?) ORDER BY ${order}`)])),
    typesPresent: db.prepare(`SELECT DISTINCT ${TYPE_SQL} AS t FROM products WHERE active = 1`),
    countAllProducts: db.prepare('SELECT COUNT(*) AS n FROM products'),
    // Categories (for browsing the shop)
    categoriesAll: db.prepare(`SELECT c.*, (SELECT COUNT(*) FROM products p WHERE p.category_id = c.id) AS n
      FROM categories c ORDER BY c.name COLLATE NOCASE`),
    categoriesShop: db.prepare(`SELECT c.* FROM categories c WHERE EXISTS
      (SELECT 1 FROM products p WHERE p.category_id = c.id AND p.active = 1) ORDER BY c.name COLLATE NOCASE`),
    uncategorisedActive: db.prepare('SELECT COUNT(*) AS n FROM products WHERE active = 1 AND category_id IS NULL'),
    categoryOne: db.prepare('SELECT * FROM categories WHERE id = ?'),
    categoryByName: db.prepare('SELECT * FROM categories WHERE name = ? COLLATE NOCASE'),
    categoryInsert: db.prepare('INSERT INTO categories (name, name_km, created_at) VALUES (?, ?, ?)'),
    categoryUpdate: db.prepare('UPDATE categories SET name = ?, name_km = ? WHERE id = ?'),
    categoryDelete: db.prepare('DELETE FROM categories WHERE id = ?'),
    categoryClear: db.prepare('UPDATE products SET category_id = NULL WHERE category_id = ?'),
    categoryCount: db.prepare('SELECT COUNT(*) AS n FROM products WHERE category_id = ?'),
    // Dashboard summary
    setDescriptionKm: db.prepare('UPDATE products SET description_km = ? WHERE id = ?'),
    insertProduct: db.prepare(`INSERT INTO products (name, name_km, description, price_cents, stock, image_url, active, is_digital, product_type, delivery_mode, category_id, cost_cents, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    updateProduct: db.prepare(`UPDATE products SET name = ?, name_km = ?, description = ?, price_cents = ?,
      image_url = ?, active = ?, is_digital = ?, product_type = ?, delivery_mode = ?, category_id = ?, cost_cents = ? WHERE id = ?`),
    takeStock: db.prepare('UPDATE products SET stock = stock - ? WHERE id = ? AND stock >= ?'),
    giveStock: db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?'),
    insertOrder: db.prepare(`INSERT INTO orders (user_id, payment_method, subtotal_cents, delivery_cents, total_cents, khr_rate,
      ship_name, ship_phone, ship_province, ship_address, note, is_digital, contact, account_info, fee_cents, coupon_code, discount_cents,
      bundle_cents, loyalty_cents, loyalty_level, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`),
    setDelivery: db.prepare('UPDATE orders SET delivery_info = ? WHERE id = ?'),
    setStock: db.prepare('UPDATE products SET stock = ? WHERE id = ?'),
    addStock: db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?'),
    setMode: db.prepare('UPDATE products SET delivery_mode = ? WHERE id = ?'),
    // Item-based stock: every unit is a specific link / code / login.
    itemAdd: db.prepare('INSERT OR IGNORE INTO stock_items (product_id, value, created_at, expires_at) VALUES (?, ?, ?, ?)'),
    itemsFree: db.prepare('SELECT * FROM stock_items WHERE product_id = ? AND order_id IS NULL AND expired_at IS NULL ORDER BY id'),
    itemsExpired: db.prepare('SELECT * FROM stock_items WHERE product_id = ? AND order_id IS NULL AND expired_at IS NOT NULL ORDER BY id'),
    itemExpire: db.prepare('UPDATE stock_items SET expired_at = ? WHERE id = ? AND order_id IS NULL AND expired_at IS NULL'),
    itemRestore: db.prepare('UPDATE stock_items SET expired_at = NULL, expires_at = NULL WHERE id = ? AND order_id IS NULL AND expired_at IS NOT NULL'),
    sweepList: db.prepare('SELECT DISTINCT product_id FROM stock_items WHERE expires_at IS NOT NULL AND expires_at <= ? AND expired_at IS NULL AND order_id IS NULL'),
    sweepMark: db.prepare('UPDATE stock_items SET expired_at = expires_at WHERE expires_at IS NOT NULL AND expires_at <= ? AND expired_at IS NULL AND order_id IS NULL'),
    itemsGiven: db.prepare(`SELECT si.*, o.status AS order_status, o.paid_at, u.email, u.name AS customer FROM stock_items si
      JOIN orders o ON o.id = si.order_id JOIN users u ON u.id = o.user_id WHERE si.product_id = ? ORDER BY si.id DESC LIMIT 100`),
    itemCounts: db.prepare(`SELECT COALESCE(SUM(si.order_id IS NULL AND si.expired_at IS NULL), 0) AS available,
      COALESCE(SUM(si.order_id IS NOT NULL AND o.status = 'pending'), 0) AS reserved,
      COALESCE(SUM(si.order_id IS NOT NULL AND o.status != 'pending'), 0) AS sold,
      COALESCE(SUM(si.order_id IS NULL AND si.expired_at IS NOT NULL), 0) AS expired
      FROM stock_items si LEFT JOIN orders o ON o.id = si.order_id WHERE si.product_id = ?`),
    itemGivenCount: db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE product_id = ? AND order_id IS NOT NULL'),
    itemOne: db.prepare('SELECT * FROM stock_items WHERE id = ? AND product_id = ?'),
    itemDelete: db.prepare('DELETE FROM stock_items WHERE id = ? AND order_id IS NULL'),
    itemAssign: db.prepare(`UPDATE stock_items SET order_id = ?, assigned_at = ? WHERE id IN
      (SELECT id FROM stock_items WHERE product_id = ? AND order_id IS NULL AND expired_at IS NULL
        AND (expires_at IS NULL OR expires_at > ?) ORDER BY expires_at IS NULL, expires_at, id LIMIT ?)`),
    itemRelease: db.prepare('UPDATE stock_items SET order_id = NULL, assigned_at = NULL WHERE order_id = ? AND product_id = ?'),
    itemsOfOrder: db.prepare(`SELECT si.*, p.name, p.name_km FROM stock_items si JOIN products p ON p.id = si.product_id
      WHERE si.order_id = ? ORDER BY si.product_id, si.id`),
    itemCountForOrder: db.prepare('SELECT COUNT(*) AS n FROM stock_items WHERE order_id = ? AND product_id = ?'),
    // For an "items" product the stock number is always the count of items still for sale.
    syncStock: db.prepare('UPDATE products SET stock = (SELECT COUNT(*) FROM stock_items WHERE product_id = products.id AND order_id IS NULL AND expired_at IS NULL) WHERE id = ?'),
    insertStockLog: db.prepare('INSERT INTO stock_log (product_id, admin_id, old_stock, new_stock, created_at) VALUES (?, ?, ?, ?, ?)'),
    insertItem: db.prepare('INSERT INTO order_items (order_id, product_id, name, name_km, unit_price_cents, qty, cost_cents) VALUES (?, ?, ?, ?, ?, ?, ?)'),
    order: db.prepare('SELECT o.*, u.email, u.name AS user_name FROM orders o JOIN users u ON u.id = o.user_id WHERE o.id = ?'),
    items: db.prepare('SELECT * FROM order_items WHERE order_id = ? ORDER BY id'),
    myOrders: db.prepare('SELECT * FROM orders WHERE user_id = ? ORDER BY id DESC LIMIT ? OFFSET ?'),
    myOrderCount: db.prepare('SELECT COUNT(*) AS n FROM orders WHERE user_id = ?'),
    setStatus: db.prepare('UPDATE orders SET status = ? WHERE id = ?'),
    setRefund: db.prepare('UPDATE orders SET refund_cents = ? WHERE id = ?'),
    setPaidAt: db.prepare('UPDATE orders SET paid_at = ?, paid_by = ? WHERE id = ? AND paid_at IS NULL'), // only the first time
  };

  const rate = shop.khrRate;
  const settings = createSettings(db, shop.payments);
  const activity = createActivity(db);
  const wallet = createWallet(db);
  const proofs = createProofs(db);
  const photos = createPhotos(db);
  registerPhotos(app, { photos });
  const payQr = createPayQr(db);
  registerPayQr(app, { payQr });
  const coupons = createCoupons(db);
  // Read on every request, so a change on the Payments page applies straight away.
  const methods = () => PAYMENT_ORDER.filter((m) => settings.payments()[m].enabled);
  // Digital orders have nothing to ship, so no address or delivery fee, and cash on delivery makes no sense.
  const methodsFor = (digital) => {
    const all = [...(settings.khqr().enabled ? ['khqr'] : []), ...methods()]; // KHQR first: the quickest way to pay
    const online = all.filter((m) => m !== 'cod');
    return !digital ? all : online.length ? online : ['manual'];
  };
  // Links and codes whose expiry date has passed stop being for sale; the stock number follows.
  function sweepExpired(now = Date.now()) {
    const ids = q.sweepList.all(now);
    if (!ids.length) return;
    tx(() => { q.sweepMark.run(now); for (const r of ids) q.syncStock.run(r.product_id); });
  }
  app.use((req, res, next) => { if (/^\/(shop|cart|checkout|admin)(\/|$)/.test(req.path)) sweepExpired(); next(); });
  // Unpaid orders are cancelled after the time limit set on the Payments page, so their stock goes back on sale.
  // Cash on delivery is paid on arrival and balance orders are paid at once, so neither is ever touched. Nor is an
  // order the shop has started on (delivery details saved), one with a payment screenshot waiting to be checked,
  // or one placed before the rule was switched on.
  const deadlineOf = (o, cfg = settings.orderExpiry()) => (cfg.enabled && o.status === 'pending' && !['cod', 'wallet'].includes(o.payment_method)
    && !o.delivery_info && o.created_at >= cfg.since && !proofs.ofOrder(o.id) ? o.created_at + cfg.hours * 3600 * 1000 : null);
  function expireUnpaid(now = Date.now()) {
    const cfg = settings.orderExpiry();
    if (!cfg.enabled) return 0;
    const due = db.prepare(`SELECT * FROM orders WHERE status = 'pending' AND created_at >= ? AND created_at <= ?`)
      .all(cfg.since, now - cfg.hours * 3600 * 1000).filter((o) => deadlineOf(o, cfg) !== null);
    let n = 0;
    for (const o of due) {
      tx(() => {
        const done = db.prepare("UPDATE orders SET status = 'cancelled', auto_cancelled_at = ? WHERE id = ? AND status = 'pending'").run(now, o.id);
        if (done.changes !== 1) return;
        restock(o.id, { paid: false });
        activity.log(null, 'order.expired', { id: o.id });
        notifier.queue('expired', o.id);
        n += 1;
      });
      if (q.order.get(o.id).auto_cancelled_at === now) notices.add(o.user_id, 'order.expired', o.id);
    }
    if (n) notifier.scan();
    return n;
  }
  // ---------- Bakong KHQR (orders here, top-ups in account.js) ----------
  const khqrPay = createKhqrPay({ db, settings, bakongCfg, notifier, notices, activity, tx, wallet, rate,
    readyOf: (o) => !!o.delivery_info || q.itemsOfOrder.all(o.id).length > 0 });
  const ensureQr = (o) => khqrPay.ensure('order', o);
  const checkOne = (o) => khqrPay.check('order', o);
  const checkKhqr = () => khqrPay.checkAll();
  app.locals.checkKhqr = checkKhqr;

  app.locals.expireUnpaid = expireUnpaid; // also run once a minute by server.js
  // Approve / Reject buttons under Telegram top-up messages (started by server.js).
  // Buy again, saved player IDs, reviews, back-in-stock alerts and the customer's own Telegram updates (extras.js).
  const extras = createExtras({ db, notices, notifier });
  // Flash sales, bundles, invite rewards and member levels (promos.js).
  const promos = createPromos({ db, wallet, notices, tx });
  app.locals.promos = promos;
  // Bundle savings and the member discount for a cart: { bundle, member, cents }.
  const offersFor = (req, lines) => {
    const bundle = promos.cartDeals(lines);
    const member = req.user && !req.user.is_admin ? promos.memberDiscount(req.user.id, sumLines(lines) - bundle.cents) : { cents: 0, level: null };
    return { bundle, member, cents: bundle.cents + member.cents };
  };
  if (notifier.configured) notices.setTelegram(extras.send);
  app.locals.tgActions = createTgActions({ db, notifier, wallet, notices, activity, tx, onMessage: extras.onMessage, log: (m) => console.error(m) });
  // Customers waiting for a sold-out product hear about it right after the change that put it back (and once a minute).
  // Invite rewards are given once the friend's first order is paid (checked the same way).
  app.use((req, res, next) => { if (req.method === 'POST') res.on('finish', () => { extras.scanStock(); promos.scanReferrals(); }); next(); });
  setInterval(() => { extras.scanStock(); promos.scanReferrals(); }, 60 * 1000).unref();
  app.use((req, res, next) => { if (/^\/((shop|cart|checkout|orders|admin)(\/|$)|$)/.test(req.path)) expireUnpaid(); next(); });
  // After every change that can move stock (a sale, a stock edit, a cancellation) check whether anything just ran low,
  // and tell the shop's Telegram once. Runs after the answer has gone out, so it can never slow a page down.
  app.use((req, res, next) => { if (req.method === 'POST' && notifier.configured) res.on('finish', () => { notifier.scan(); }); next(); });
  // Staff can only open the admin pages their role includes (Owners: everything). Checked here for every admin address.
  const notPermitted = (req, res) => res.status(403).send(render(req, 'Not allowed', views.message({
    heading: 'Not allowed', text: 'You do not have permission to open this page.' })));
  app.use(gate(notPermitted));
  // Paying from the account balance: always known to checkout, never listed in the admin's payment settings.
  const walletInfo = (req, subtotal, digital) => {
    const balance = wallet.balance(req.user.id);
    const total = subtotal + (digital ? 0 : Math.min(shop.deliveryPhnomPenh, shop.deliveryProvince));
    return { balance, enough: balance >= total, need: Math.max(0, total - balance) };
  };
  // The coupon typed at checkout, checked against this cart: { code, discount, coupon } or { code, discount: 0, error }.
  const couponFor = (req, code, subtotal) => {
    if (!code) return { code: '', discount: 0 };
    const r = coupons.check(code, req.user.id, subtotal);
    return r.error ? { code, discount: 0, error: t(r.error, { min: usd(r.min || 0) }) } : { code: r.coupon.code, discount: r.discount, coupon: r.coupon };
  };
  const allDigital = (lines) => lines.length > 0 && lines.every((l) => l.product.is_digital);
  // A game top-up cannot be delivered without the player's ID.
  const needsAccountId = (lines) => lines.some((l) => productTypeKey(l.product) === 'topup');
  const deliveryFee = (province) => (province === 'Phnom Penh' ? shop.deliveryPhnomPenh : shop.deliveryProvince);

  function tx(fn) {
    db.exec('BEGIN IMMEDIATE');
    try { const r = fn(); db.exec('COMMIT'); return r; } catch (e) { db.exec('ROLLBACK'); throw e; }
  }
  // Put an order's goods back on sale. `paid` says whether the order had already been paid.
  // A link or code the customer may already have seen is never put back on sale (it could be sold twice).
  const restock = (orderId, { paid }) => {
    for (const i of q.items.all(orderId)) {
      if (!i.product_id) continue;
      if (q.itemCountForOrder.get(orderId, i.product_id).n > 0) { // this line was filled from a list of items
        if (paid) continue;
        q.itemRelease.run(orderId, i.product_id);
        q.syncStock.run(i.product_id);
      } else {
        q.giveStock.run(i.qty, i.product_id);
      }
    }
  };
  const wasPaid = (status) => ['paid', 'shipped', 'delivered'].includes(status);
  // A cancelled order that was paid from the balance gives the money back to the balance. Call inside the transaction.
  // `paidOther`: an order paid by KHQR / bank / cash that the admin chose to refund to the balance.
  const refundWallet = (o, adminId = null, { paidOther = false } = {}) => {
    if ((o.payment_method !== 'wallet' && !paidOther) || o.status === 'cancelled') return false;
    if (wallet.move(o.user_id, o.total_cents, 'refund', { ref: `order:${o.id}`, adminId }) === null) {
      throw new ShopError(t('The money could not be returned to the balance (it would go over the limit). Nothing was changed.'));
    }
    q.setRefund.run(o.total_cents, o.id);
    return true;
  };

  const requireUser = (req, res, next) => {
    if (req.user) return next();
    flash(req, 'error', t('Please log in or create an account to continue.'));
    res.redirect('/login');
  };
  // Admin pages: guests go to the Log in page; signed-in customers are told no.
  const requireAdmin = (req, res, next) => {
    if (!req.user) return res.redirect('/login');
    if (req.user.is_admin) return next();
    res.status(403).send(render(req, 'Not allowed', views.message({
      heading: 'Not allowed', text: 'Only shop admins can open this page.' })));
  };
  // Buying is for customers. Admins run the shop from the dashboard and use a customer account to shop.
  const notAdmin = (req, res, next) => {
    if (!req.user?.is_admin) return next();
    flash(req, 'error', t('Admins manage the shop from the dashboard. Use a customer account to place orders.'));
    res.redirect('/admin');
  };
  const notFound = (req, res) => res.status(404).send(render(req, 'Not found', views.message({
    heading: 'Not found', text: "We couldn't find that." })));

  // The cart lives in the session as { productId: qty }. Prices always come from the database.
  function cartLines(req) {
    const lines = [];
    for (const [id, qty] of Object.entries(req.session.cart || {})) {
      const p = q.product.get(Number(id));
      if (!p || !p.active || p.stock < 1) continue;
      const n = Math.min(Number(qty) || 0, p.stock, MAX_QTY);
      const live = livePrice(p); // a flash sale changes the price until it ends; the order line keeps what was paid
      const product = live === p.price_cents ? p : { ...p, price_cents: live, _was: p.price_cents };
      if (n > 0) lines.push({ product, qty: n, total: live * n });
    }
    return lines;
  }
  const sumLines = (lines) => lines.reduce((s, l) => s + l.total, 0);
  const parseQty = (v, min) => {
    const n = Number(text(v));
    return Number.isInteger(n) && n >= min && n <= MAX_QTY ? n : null;
  };

  // Adds the star rating to product cards (p._rating = { avg, count }).
  const rated = (list) => { const r = extras.summaries([...new Set(list.map((p) => p.id))]); for (const p of list) p._rating = r[p.id] || null; return list; };

  // ---------- Home (the storefront) ----------
  // Admins keep their small account card; everyone else sees the shop window.
  app.get('/', (req, res) => {
    if (req.user?.is_admin) return res.send(render(req, 'Home', views.home({ user: req.user })));
    const fresh = db.prepare('SELECT * FROM products WHERE active = 1 AND stock > 0 ORDER BY id DESC LIMIT 8').all();
    const total = db.prepare('SELECT COUNT(*) AS n FROM products WHERE active = 1 AND stock > 0').get().n;
    // Best sellers over the last 90 days. Only worth a section once there is more than one screen of products.
    const best = total > 4 ? db.prepare(`SELECT p.* FROM products p JOIN order_items oi ON oi.product_id = p.id JOIN orders o ON o.id = oi.order_id
      WHERE p.active = 1 AND p.stock > 0 AND o.status IN ${SALES} AND o.created_at >= ? GROUP BY p.id
      ORDER BY SUM(oi.qty) DESC, p.id DESC LIMIT 4`).all(Date.now() - 90 * 86400000) : [];
    rated([...fresh, ...best]);
    const present = new Set(q.typesPresent.all().map((r) => r.t));
    res.send(render(req, 'Home', sv.home({
      user: req.user, fresh, best, categories: q.categoriesShop.all(), types: PRODUCT_TYPES.filter((k) => present.has(k)),
      bundles: promos.shopBundles().slice(0, 3), rate, csrf: csrfToken(req), accepted: methods().filter((m) => m !== 'cod').concat(methods().includes('cod') ? ['cod'] : []), productCount: total })));
  });

  // ---------- Catalog ----------
  app.get('/shop', (req, res) => {
    const term = text(req.query.q).slice(0, 80);
    const type = PRODUCT_TYPES.includes(req.query.type) ? req.query.type : '';
    const category = toId(req.query.category) && q.categoryOne.get(toId(req.query.category)) ? toId(req.query.category) : 0;
    const like = `%${term.replace(/[\\%_]/g, '\\$&')}%`;
    const sort = Object.hasOwn(SORTS, req.query.sort) ? req.query.sort : 'new';
    const products = rated(q.search[sort].all(like, like, type, type, category, category));
    // Only offer filters for things the shop actually has.
    const present = new Set(q.typesPresent.all().map((r) => r.t));
    const types = PRODUCT_TYPES.filter((k) => present.has(k));
    const categories = q.categoriesShop.all();
    const mixed = q.uncategorisedActive.get().n > 0; // some products have no category
    res.send(render(req, 'Shop', sv.shop({ products, rate, csrf: csrfToken(req), q: term, type, types,
      categories: categories.length > 1 || (categories.length === 1 && mixed) ? categories : [], category, sort })));
  });

  app.get('/shop/:id', (req, res) => {
    const p = toId(req.params.id) && q.product.get(toId(req.params.id));
    if (!p || !p.active) return notFound(req, res);
    const me = req.user && !req.user.is_admin ? req.user.id : null;
    const reviews = { summary: extras.summary(p.id), list: extras.reviewsOf(p.id), mine: me ? extras.myReview(me, p.id) : null, canReview: me ? extras.bought(me, p.id) : false };
    // Link preview: the product's photo, its price now (a flash sale included) and the start of its description.
    const price = livePrice(p);
    const about = localDescription(p).replace(/\s+/g, ' ').trim();
    const share = { type: 'product', image: imageOf(p) || undefined, price: (price / 100).toFixed(2),
      title: `${productNames(p).main} · ${usd(price)}`,
      description: [p.stock < 1 ? t('Out of stock') : '', about.length > 200 ? `${about.slice(0, 197)}…` : about].filter(Boolean).join(' · ') || undefined };
    res.send(render(req, productNames(p).main, sv.product({ p, rate, csrf: csrfToken(req), category: p.category_id ? q.categoryOne.get(p.category_id) : null,
      reviews, watching: me ? extras.watching(me, p.id) : false, signedIn: !!req.user, bundles: promos.bundlesFor(p.id) }), share));
  });

  // ---------- Cart ----------
  // A few products to suggest on empty pages: best sellers of the last 90 days, topped up with the newest.
  function suggest(limit = 4) {
    const seen = new Set(); const out = [];
    const add = (rows) => { for (const p of rows) if (out.length < limit && !seen.has(p.id)) { seen.add(p.id); out.push(p); } };
    add(db.prepare(`SELECT p.* FROM products p JOIN order_items oi ON oi.product_id = p.id JOIN orders o ON o.id = oi.order_id
      WHERE p.active = 1 AND p.stock > 0 AND o.status IN ${SALES} AND o.created_at >= ? GROUP BY p.id ORDER BY SUM(oi.qty) DESC, p.id DESC LIMIT ?`).all(Date.now() - 90 * 86400000, limit));
    add(db.prepare('SELECT * FROM products WHERE active = 1 AND stock > 0 ORDER BY id DESC LIMIT ?').all(limit));
    return out;
  }

  app.get('/cart', (req, res) => {
    const lines = cartLines(req);
    res.send(render(req, 'Cart', sv.cart({ lines, subtotal: sumLines(lines), offers: offersFor(req, lines), member: req.user && !req.user.is_admin ? promos.memberOf(req.user.id) : null,
      rate, csrf: csrfToken(req), suggestions: lines.length ? [] : suggest() })));
  });

  app.post('/cart/add', notAdmin, (req, res) => {
    const p = toId(req.body.product_id) && q.product.get(toId(req.body.product_id));
    const qty = parseQty(req.body.qty ?? 1, 1);
    if (!p || !p.active || p.stock < 1 || !qty) {
      flash(req, 'error', t('That product is not available.'));
      return res.redirect('/shop');
    }
    const cart = (req.session.cart ||= {});
    const have = Number(cart[p.id]) || 0;
    cart[p.id] = Math.min(have + qty, p.stock, MAX_QTY);
    if (req.body.buy === 'now') { // "Buy now" on the product page: straight to checkout
      if (cart[p.id] < have + qty) flash(req, 'success', t('Only {n} available — cart updated.', { n: cart[p.id] }));
      return res.redirect('/checkout');
    }
    flash(req, 'success', cart[p.id] < have + qty
      ? t('Only {n} available — cart updated.', { n: cart[p.id] })
      : t('Added {name} to your cart.', { name: productNames(p).main }));
    res.redirect('/cart');
  });

  app.post('/cart/update', notAdmin, (req, res) => {
    const id = toId(req.body.product_id);
    const qty = parseQty(req.body.qty, 0);
    const cart = (req.session.cart ||= {});
    const p = id && q.product.get(id);
    if (!p || qty === null) {
      flash(req, 'error', t('Please enter a quantity from 0 to 20.'));
    } else if (qty === 0) {
      delete cart[id];
    } else {
      cart[id] = Math.min(qty, p.stock);
    }
    res.redirect('/cart');
  });

  // Explains why there is nothing to check out (empty, or everything sold out meanwhile).
  function emptyCart(req, res) {
    const hadItems = Object.keys(req.session.cart || {}).length > 0;
    if (hadItems) delete req.session.cart;
    flash(req, 'error', hadItems ? t('Sorry, the items in your cart are no longer available.') : t('Your cart is empty.'));
    res.redirect('/cart');
  }

  // ---------- Checkout ----------
  const feesInfo = { phnomPenh: shop.deliveryPhnomPenh, other: shop.deliveryProvince };

  app.get('/checkout', requireUser, notAdmin, (req, res) => {
    const lines = cartLines(req);
    if (!lines.length) return emptyCart(req, res);
    const digital = allDigital(lines);
    const offers = offersFor(req, lines);
    res.send(render(req, 'Checkout', sv.checkout({
      lines, subtotal: sumLines(lines), offers, rate, csrf: csrfToken(req), methods: methodsFor(digital), khqrAuto: khqrPay.auto, fees: feesInfo,
      digital, needsAccountId: needsAccountId(lines), wallet: walletInfo(req, sumLines(lines) - offers.cents, digital), coupon: { code: '', discount: 0 },
      savedIds: extras.savedIds(req.user.id),
      values: { name: req.user.name, phone: req.user.phone || '', contact: req.user.contact || '', province: req.user.province || '', address: req.user.address || '',
        account_id: extras.savedIds(req.user.id, 1)[0] || '' } })));
  });

  app.post('/checkout', limiter(30), requireUser, notAdmin, (req, res) => {
    const lines = cartLines(req);
    if (!lines.length) return emptyCart(req, res);
    sweepExpired(); // never sell a link or code that has just expired
    const digital = allDigital(lines); // only digital items: nothing to ship
    const allowed = [...methodsFor(digital), 'wallet'];
    const v = {
      name: text(req.body.name), phone: text(req.body.phone), province: text(req.body.province),
      address: text(req.body.address), contact: text(req.body.contact), account_id: text(req.body.account_id), note: text(req.body.note),
      payment: text(req.body.payment), coupon: normCode(req.body.coupon).slice(0, 40),
    };
    const subtotal = sumLines(lines);
    const offers = offersFor(req, lines);
    const afterOffers = subtotal - offers.cents; // bundles and the member discount first; the coupon is checked against what is left
    const coupon = couponFor(req, v.coupon, afterOffers);
    const formPage = (errors = [], status = 200) => res.status(status).send(render(req, 'Checkout', sv.checkout({
      lines, subtotal, offers, rate, csrf: csrfToken(req), methods: allowed.filter((m) => m !== 'wallet'), khqrAuto: khqrPay.auto, fees: feesInfo, digital,
      needsAccountId: needsAccountId(lines), savedIds: extras.savedIds(req.user.id), wallet: walletInfo(req, afterOffers - coupon.discount, digital), values: v, coupon, errors })));
    // '' = Place order, 'confirm' = Confirm and pay, 'edit' = back to the form, 'apply' = check the coupon code
    const step = text(req.body.step);
    if (step === 'edit') return formPage(); // from the review page: show the form again with what was typed (nothing is checked or paid)
    if (step === 'apply') { // only the coupon is checked; nothing is ordered
      if (!v.coupon) return formPage(['Please type a coupon code.'], 400);
      if (coupon.error) return formPage([coupon.error], 400);
      flash(req, 'success', t('Coupon {code} applied: {amount} off.', { code: coupon.code, amount: usd(coupon.discount) }));
      return formPage();
    }
    const errors = [];
    if (!v.name || v.name.length > 80) errors.push('Please enter your full name (up to 80 characters).');
    const phone = normalizePhone(v.phone);
    if (!phone) errors.push('Please enter a valid Cambodian phone number, like 012 345 678.');
    if (digital) {
      if (v.contact.length < 3 || v.contact.length > 100) errors.push('Please enter your Telegram username or email so we can send your order (3–100 characters).');
    } else {
      if (!PROVINCES.includes(v.province)) errors.push('Please choose your province or city.');
      if (v.address.length < 5 || v.address.length > 300) errors.push('Please enter your delivery address (5–300 characters).');
    }
    const wantsId = needsAccountId(lines);
    if (wantsId && (v.account_id.length < 3 || v.account_id.length > 100)) errors.push('Please enter your game or player ID (3–100 characters).');
    if (v.note.length > 300) errors.push('Your note is too long (300 characters at most).');
    if (coupon.error) errors.push(coupon.error);
    const delivery = digital ? 0 : deliveryFee(v.province);
    const discount = coupon.discount;
    const orderTotal = afterOffers - discount + delivery;
    if (!allowed.includes(v.payment)) errors.push('Please choose a payment method.');
    else if (v.payment === 'wallet' && wallet.balance(req.user.id) < orderTotal) {
      errors.push('Your account balance is not enough for this order. Please top up first.');
    }
    if (errors.length) return formPage(errors, 400);

    // Paying from the balance takes money at once, so it needs a second, deliberate step: the review page.
    // Placing the order never pays by itself; only "Confirm and pay" does, and only for the total that was on screen.
    if (v.payment === 'wallet' && (step !== 'confirm' || Number(req.body.expect) !== orderTotal)) {
      return res.send(render(req, 'Confirm your order', sv.checkoutConfirm({
        lines, subtotal, offers, discount, coupon: coupon.code, delivery, total: orderTotal, balance: wallet.balance(req.user.id),
        values: v, digital, rate, csrf: csrfToken(req),
        errors: step === 'confirm' ? ['The total changed. Please check it and confirm again.'] : [] })));
    }

    // The payment fee is worked out now and kept with the order, so a later change of the fee never rewrites old profit.
    const feePct = settings.payments()[v.payment]?.fee || 0;
    const fee = Math.round((orderTotal * feePct) / 100);
    let orderId;
    try {
      orderId = tx(() => {
        // The UPDATE only succeeds while enough stock remains, so we can never oversell.
        for (const l of lines) {
          if (q.takeStock.run(l.qty, l.product.id, l.qty).changes !== 1) {
            throw new ShopError(t('Sorry, "{name}" just ran out of stock. Please update your cart.', { name: productNames(l.product).main }));
          }
        }
        if (coupon.code) { // checked again here: the last use of a limited code cannot be taken by two orders at once
          const again = coupons.check(coupon.code, req.user.id, afterOffers);
          if (again.error || again.discount !== discount) throw new ShopError(again.error ? t(again.error, { min: usd(again.min || 0) }) : t('The total changed. Please check it and confirm again.'));
        }
        const { lastInsertRowid } = q.insertOrder.run(req.user.id, v.payment, subtotal, delivery, orderTotal, rate,
          v.name, phone, digital ? '' : v.province, digital ? '' : v.address, v.note, digital ? 1 : 0, digital ? v.contact : '',
          wantsId ? v.account_id : '', fee, coupon.code || null, discount, offers.bundle.cents, offers.member.cents, offers.member.level?.name || null, Date.now());
        for (const l of lines) q.insertItem.run(lastInsertRowid, l.product.id, l.product.name, l.product.name_km, l.product.price_cents, l.qty, l.product.cost_cents);
        // Products delivered from a list: take the next unused links/codes for this order (oldest first).
        for (const l of lines.filter((x) => x.product.delivery_mode === 'items')) {
          q.itemAssign.run(lastInsertRowid, Date.now(), l.product.id, Date.now(), l.qty);
          if (q.itemCountForOrder.get(lastInsertRowid, l.product.id).n !== l.qty) {
            throw new ShopError(t('Sorry, "{name}" just ran out of stock. Please update your cart.', { name: productNames(l.product).main }));
          }
        }
        // Paid from the balance: take the money and mark the order paid in the same step, so it can never be half done.
        if (v.payment === 'wallet') {
          const spent = wallet.move(req.user.id, -orderTotal, 'spend', { ref: `order:${Number(lastInsertRowid)}` });
          if (spent === null) throw new ShopError(t('Your account balance is not enough for this order. Please top up first.'));
          q.setStatus.run('paid', lastInsertRowid);
          q.setPaidAt.run(Date.now(), null, lastInsertRowid);
        }
        return Number(lastInsertRowid);
      });
    } catch (err) {
      if (!(err instanceof ShopError)) throw err;
      flash(req, 'error', err.message);
      return res.redirect('/cart');
    }
    delete req.session.cart;
    notifier.queue('order', orderId); // sent to Telegram as soon as this answer has gone out
    if (v.payment === 'khqr') ensureQr(q.order.get(orderId));
    flash(req, 'success', v.payment === 'wallet' ? t('Thank you! Your order is paid from your balance.') : t('Thank you! Your order has been placed.'));
    res.redirect(`/orders/${orderId}`);
  });

  // ---------- Orders ----------
  function payInfo(o) {
    const total = `<strong>${usd(o.total_cents)}</strong> (≈ ${khr(o.total_cents, o.khr_rate)})`;
    if (o.payment_method === 'wallet') return `<p>${t('This order is paid from your account balance.')}</p>`;
    if (o.payment_method === 'khqr') return ''; // the QR code itself is drawn by the order page
    if (o.payment_method === 'cod') {
      return `<p>${t('Please pay {total} in cash to the courier when your order arrives.', { total })}</p>`;
    }
    if (o.payment_method === 'manual') {
      return `<p>${t('The shop will message you at {contact} with the payment details for {total}.', { contact: `<strong>${esc(o.contact)}</strong>`, total })}</p>
      <p>${t('Your order number is {no}.', { no: `<strong>${orderNo(o.id)}</strong>` })}</p>`;
    }
    const qrUrl = payQr.urls()[o.payment_method];
    return `<p>${t('Please send {total} to:', { total })}</p><p class="acct">${esc(settings.payments()[o.payment_method]?.account || '')}</p>
      ${qrUrl ? `<figure class="bank-qr"><img src="${qrUrl}" alt="${esc(t('QR code of the shop\'s account'))}" loading="lazy">
        <figcaption>${t('Or scan this QR with your bank app and type the amount {total}.', { total })}</figcaption></figure>` : ''}
      <p>${t('Write {no} as the reference. We mark your order as paid once we see the payment.', { no: `<strong>${orderNo(o.id)}</strong>` })}</p>`;
  }

  app.get('/orders', requireUser, notAdmin, (req, res) =>
  {
    const pages = Math.ceil(q.myOrderCount.get(req.user.id).n / MY_ORDERS_PER_PAGE);
    const page = pageOf(req.query.page, pages);
    const orders = q.myOrders.all(req.user.id, MY_ORDERS_PER_PAGE, (page - 1) * MY_ORDERS_PER_PAGE);
    const lines = {}; const ready = {};
    for (const o of orders) {
      lines[o.id] = q.items.all(o.id);
      ready[o.id] = o.delivery_info !== '' || q.itemsOfOrder.all(o.id).length > 0; // a code or link is waiting for them
    }
    res.send(render(req, 'My orders', sv.orders({ fresh: notices.unreadOrders(req.user.id), orders, lines, ready, page, pages, suggestions: orders.length ? [] : suggest(), rate, csrf: csrfToken(req) })));
  });

  app.get('/orders/:id', requireUser, async (req, res) => {
    let o = toId(req.params.id) && q.order.get(toId(req.params.id));
    const owner = o && o.user_id === req.user.id;
    if (!o || (!owner && !req.user.is_admin)) return notFound(req, res);
    if (!owner && !can(req.user, 'orders')) return notPermitted(req, res); // staff without Orders cannot open someone's order
    if (owner) notices.markOrderRead(req.user.id, o.id); // they are looking at it now
    let qr = null;
    if (o.payment_method === 'khqr' && o.status === 'pending') {
      if (owner) o = await checkOne(ensureQr(o));
      if (o.status === 'pending' && o.khqr) qr = { svg: await qrSvg(o.khqr), expires: o.khqr_expires, riel: o.khqr_riel, auto: khqrPay.auto };
    }
    res.send(render(req, t('Order {no}', { no: orderNo(o.id) }), sv.order({
      o, items: q.items.all(o.id), delivered: q.itemsOfOrder.all(o.id), csrf: csrfToken(req), payInfo: payInfo(o),
      isAdmin: !!req.user.is_admin, owner, canCancel: owner && o.status === 'pending', deadline: deadlineOf(o), proof: proofs.ofOrder(o.id), qr })));
  });

  // The order page asks this every few seconds while a KHQR code is on screen.
  app.get('/orders/:id/payment-status', requireUser, notAdmin, async (req, res) => {
    let o = toId(req.params.id) && q.order.get(toId(req.params.id));
    if (!o || o.user_id !== req.user.id) return res.status(404).json({ error: 'not found' });
    o = await checkOne(o);
    res.set('Cache-Control', 'no-store').json({ status: o.status, expired: o.status === 'pending' && !!o.khqr_expires && o.khqr_expires <= Date.now() });
  });

  app.post('/orders/:id/cancel', requireUser, notAdmin, (req, res) => {
    const o = toId(req.params.id) && q.order.get(toId(req.params.id));
    if (!o || o.user_id !== req.user.id) return notFound(req, res);
    if (o.status !== 'pending') {
      flash(req, 'error', t('This order can no longer be cancelled here. Please contact the shop.'));
    } else {
      try { tx(() => { q.setStatus.run('cancelled', o.id); restock(o.id, { paid: false }); refundWallet(o); }); } catch (err) {
        if (!(err instanceof ShopError)) throw err;
        flash(req, 'error', err.message);
        return res.redirect(`/orders/${o.id}`);
      }
      flash(req, 'success', t('Your order was cancelled.'));
    }
    res.redirect(`/orders/${o.id}`);
  });

  // ---------- Admin ----------
  app.get('/admin', requireAdmin, (req, res) => {
    if (!can(req.user, 'dashboard')) return res.redirect(firstAllowedPath(req.user)); // this role has no Dashboard: go to its first page
    const data = buildDashboard(db, { range: text(req.query.range) });
    res.send(render(req, 'Dashboard', sv.adminDashboard({ d: data, rate, chart: req.query.chart === 'profit' ? 'profit' : 'cents' })));
  });

  // The Orders list: search (order number, name, phone, email, contact, coupon), status, dates, 50 a page.
  // Each filter maps to fixed SQL; only the values are bound.
  const ORDERS_PAGE = 50;
  const KH = 7 * 3600 * 1000; // Cambodia time, for the date filters
  const dayStart = (v) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text(v)); const ms = m ? Date.UTC(+m[1], +m[2] - 1, +m[3]) - KH : NaN; return Number.isNaN(ms) ? null : ms; };
  function orderFilters(query) {
    const f = { q: text(query.q).slice(0, 80), status: STATUSES.includes(query.status) ? query.status : '', from: '', to: '' };
    const where = []; const params = [];
    if (f.status) { where.push('o.status = ?'); params.push(f.status); }
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`;
      const digits = f.q.replace(/\D/g, '');
      // "#00012", "12" or "TOPUP-12" find order 12; a phone typed with spaces still matches.
      const id = /^[^\d]{0,10}\d{1,9}$/.test(f.q.replace(/\s/g, '')) ? Number(digits) : -1;
      where.push(`(o.id = ? OR o.ship_name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\' OR o.contact LIKE ? ESCAPE '\\'
        OR o.coupon_code LIKE ? ESCAPE '\\' OR o.account_info LIKE ? ESCAPE '\\'${digits.length >= 6 ? ' OR o.ship_phone LIKE ?' : ''})`);
      params.push(id, like, like, like, like, like, ...(digits.length >= 6 ? [`%${digits.replace(/^855/, '').replace(/^0/, '')}%`] : []));
    }
    const from = dayStart(query.from); const to = dayStart(query.to);
    if (from !== null) { f.from = text(query.from); where.push('o.created_at >= ?'); params.push(from); }
    if (to !== null) { f.to = text(query.to); where.push('o.created_at < ?'); params.push(to + 24 * 3600 * 1000); }
    return { f, sql: `FROM orders o JOIN users u ON u.id = o.user_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''}`, params };
  }
  // The query string for the same filters (for page links and the download).
  const filterQs = (f, extra = {}) => new URLSearchParams(Object.entries({ ...f, ...extra }).filter(([, v]) => v !== '' && v !== 1)).toString();

  app.get('/admin/orders', requireAdmin, (req, res) => {
    const { f, sql, params } = orderFilters(req.query);
    const total = db.prepare(`SELECT COUNT(*) AS n ${sql}`).get(...params).n;
    const pages = Math.max(1, Math.ceil(total / ORDERS_PAGE));
    const page = Math.min(pages, Math.max(1, parseInt(req.query.page, 10) || 1));
    const orders = db.prepare(`SELECT o.*, u.email ${sql} ORDER BY o.id DESC LIMIT ? OFFSET ?`).all(...params, ORDERS_PAGE, (page - 1) * ORDERS_PAGE);
    res.send(render(req, 'Orders', sv.adminOrders({ orders, csrf: csrfToken(req), filter: f.status, filters: f, total, page, pages,
      qs: (extra) => filterQs(f, extra), withProof: new Set(orders.filter((o) => o.status === 'pending' && proofs.ofOrder(o.id)).map((o) => o.id)) })));
  });

  // The same list as a spreadsheet (CSV) for Excel or Google Sheets. Khmer names stay readable (UTF-8 with a BOM).
  app.get('/admin/orders/export.csv', requireAdmin, (req, res) => {
    const { f, sql, params } = orderFilters(req.query);
    const rows = db.prepare(`SELECT o.*, u.email ${sql} ORDER BY o.id DESC LIMIT 20000`).all(...params);
    const items = db.prepare('SELECT name, qty FROM order_items WHERE order_id = ? ORDER BY id');
    // A cell starting with = + - @ could run as a formula in a spreadsheet, so it is made plain text.
    const cell = (v) => { let x = String(v ?? ''); if (/^[=+\-@\t\r]/.test(x)) x = `'${x}`; return /[",\r\n]/.test(x) ? `"${x.replace(/"/g, '""')}"` : x; };
    const money = (c) => (c / 100).toFixed(2);
    const stamp = (ms) => (ms ? new Date(ms + KH).toISOString().slice(0, 16).replace('T', ' ') : '');
    const head = ['Order', 'Date (Cambodia)', 'Status', 'Customer', 'Email', 'Phone', 'Contact', 'Province', 'Items', 'Subtotal USD', 'Coupon', 'Discount USD',
      'Delivery USD', 'Total USD', 'Payment', 'Paid at', 'Note'];
    const lines = rows.map((o) => [orderNo(o.id), stamp(o.created_at), o.status, o.ship_name, o.email, o.ship_phone, o.contact, o.ship_province,
      items.all(o.id).map((i) => `${i.name} x${i.qty}`).join('; '), money(o.subtotal_cents), o.coupon_code || '', money(o.discount_cents || 0),
      money(o.delivery_cents), money(o.total_cents), PAYMENT_LABEL[o.payment_method] || o.payment_method, stamp(o.paid_at), o.note].map(cell).join(','));
    activity.log(req.user.id, 'orders.export', { n: rows.length });
    const day = new Date(Date.now() + KH).toISOString().slice(0, 10);
    res.set({ 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="orders-${day}${f.status ? `-${f.status}` : ''}.csv"`,
      'Cache-Control': 'no-store' });
    res.send(`\uFEFF${[head.join(','), ...lines].join('\r\n')}\r\n`);
  });

  app.post('/admin/orders/:id/status', requireAdmin, (req, res) => {
    const o = toId(req.params.id) && q.order.get(toId(req.params.id));
    if (!o) return notFound(req, res);
    const status = text(req.body.status);
    if (!STATUSES.includes(status)) {
      flash(req, 'error', t('Unknown status.'));
    } else if (o.status === 'cancelled') {
      flash(req, 'error', t('A cancelled order cannot be changed.'));
    } else if (status !== o.status) {
      let refunded = false;
      try {
        tx(() => {
          q.setStatus.run(status, o.id);
          if (wasPaid(status)) q.setPaidAt.run(Date.now(), req.user.id, o.id); // remembered: how long it has waited, and who checked the payment
          if (status === 'cancelled') {
            restock(o.id, { paid: wasPaid(o.status) });
            refunded = refundWallet(o, req.user.id, { paidOther: req.body.refund === '1' && wasPaid(o.status) });
          }
        });
      } catch (err) {
        if (!(err instanceof ShopError)) throw err;
        flash(req, 'error', err.message);
        return res.redirect(`/orders/${o.id}`);
      }
      activity.log(req.user.id, 'order.status', { id: o.id, old: o.status, new: status });
      if (refunded) activity.log(req.user.id, 'order.refund', { id: o.id, amount: usd(o.total_cents) });
      if (status === 'cancelled') notices.add(o.user_id, refunded ? 'order.refunded' : 'order.cancelled', o.id, { cents: o.total_cents });
      else if (status === 'shipped' || status === 'delivered') notices.add(o.user_id, `order.${status}`, o.id);
      else if (status === 'paid' && !o.paid_at) notices.add(o.user_id, o.delivery_info || q.itemsOfOrder.all(o.id).length ? 'order.ready' : 'order.paid', o.id);
      flash(req, 'success', t('Order {no} is now {status}.', { no: orderNo(o.id), status: t(STATUS_LABEL[status]) }));
    }
    res.redirect(`/orders/${o.id}`);
  });

  // The seller types the code / link / account details for a digital order; the customer sees it once paid.
  app.post('/admin/orders/:id/delivery', requireAdmin, (req, res) => {
    const o = toId(req.params.id) && q.order.get(toId(req.params.id));
    if (!o) return notFound(req, res);
    const info = String(req.body.delivery_info ?? '').trim();
    if (info.length > 2000) {
      flash(req, 'error', t('That is too long (2000 characters at most).'));
    } else {
      q.setDelivery.run(info, o.id);
      activity.log(req.user.id, 'order.delivery', { id: o.id });
      if (info && info !== o.delivery_info && wasPaid(o.status)) notices.add(o.user_id, 'order.ready', o.id); // unpaid: they cannot see it yet
      flash(req, 'success', t('Delivery details saved.'));
    }
    res.redirect(`/orders/${o.id}`);
  });

  // The Products list can be narrowed with ?q=, category, type, stock, status and delivery.
  // Each filter maps to a FIXED piece of SQL below; only the values are bound. Anything not on the list is ignored.
  const STOCK_SQL = { out: 'p.stock < 1', low: 'p.stock BETWEEN 1 AND 5', attention: 'p.stock <= 5', ok: 'p.stock > 5' };
  const STATUS_SQL = { visible: 'p.active = 1', hidden: 'p.active = 0' };
  const DELIVERY_SQL = { items: "p.delivery_mode = 'items'", manual: "p.delivery_mode = 'manual'" };

  function productFilters(query) {
    const f = { q: text(query.q).slice(0, 80), category: '', type: '', stock: '', status: '', delivery: '' };
    const where = []; const params = [];
    if (f.q) {
      const like = `%${f.q.replace(/[\\%_]/g, '\\$&')}%`; // % and _ in what was typed are just letters
      where.push("(p.name LIKE ? ESCAPE '\\' OR p.name_km LIKE ? ESCAPE '\\')");
      params.push(like, like);
    }
    const cat = text(query.category);
    if (cat === 'none') { f.category = 'none'; where.push('p.category_id IS NULL'); }
    else if (/^\d{1,9}$/.test(cat) && q.categoryOne.get(Number(cat))) { f.category = cat; where.push('p.category_id = ?'); params.push(Number(cat)); }
    const type = text(query.type);
    if (PRODUCT_TYPES.includes(type)) { f.type = type; where.push(`${TYPE_SQL} = ?`); params.push(type); }
    for (const [key, map] of [['stock', STOCK_SQL], ['status', STATUS_SQL], ['delivery', DELIVERY_SQL]]) {
      const v = text(query[key]);
      if (Object.hasOwn(map, v)) { f[key] = v; where.push(map[v]); }
    }
    return { f, where, params, active: Object.values(f).some(Boolean) };
  }

  app.get('/admin/products', requireAdmin, (req, res) => {
    const { f, where, params, active } = productFilters(req.query);
    const products = db.prepare(`SELECT p.*, c.name AS category_name, c.name_km AS category_name_km FROM products p
      LEFT JOIN categories c ON c.id = p.category_id ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY p.id DESC`).all(...params);
    res.send(render(req, 'Products', sv.adminProducts({
      products, rate, filters: f, filtersActive: active, categories: q.categoriesAll.all(), total: q.countAllProducts.get().n })));
  });

  app.get('/admin/products/new', requireAdmin, (req, res) =>
    res.send(render(req, 'Add product', sv.adminProductForm({ csrf: csrfToken(req), categories: q.categoriesAll.all() }))));

  // Reads and checks the product form. Stock is only asked for when a product is created;
  // after that it is changed in one place only: the dashboard.
  function readProduct(body, { isNew }) {
    const values = {
      name: text(body.name), name_km: text(body.name_km), description: text(body.description), description_km: text(body.description_km),
      price: text(body.price), stock: text(body.stock), image_url: text(body.image_url),
      active: body.active === '1', type: text(body.type), delivery: text(body.delivery), cost: text(body.cost),
    };
    const errors = [];
    if (!values.name || values.name.length > 120) errors.push('Please enter a product name (up to 120 characters).');
    if (values.name_km.length > 120) errors.push('The Khmer name is too long.');
    if (values.description.length > 1000) errors.push('The description is too long (1000 characters at most).');
    if (values.description_km.length > 1000) errors.push('The Khmer description is too long (1000 characters at most).');
    const cents = parseUsd(values.price);
    if (cents === null) errors.push('Price must be a number like 12.50.');
    // What the product costs you (optional). If an edit form does not send it at all, the saved cost is kept.
    const costGiven = body.cost !== undefined;
    const cost = values.cost === '' ? null : parseUsd(values.cost);
    if (values.cost !== '' && cost === null) errors.push('Your cost must be a number like 8.00, or empty.');
    const listBased = (values.type || 'physical') !== 'physical' && values.delivery === 'items'; // stock = the items you add later
    if (isNew && !listBased && !/^\d{1,6}$/.test(values.stock)) errors.push('Stock must be a whole number, 0 or more.');
    if (values.image_url && !/^https:\/\/[^\s"'<>]{1,480}$/.test(values.image_url)) {
      errors.push('The image link must start with https:// and contain no spaces.');
    }
    // A missing type means "leave it as it is" (or physical for a new product); a wrong one is an error.
    if (values.type && !PRODUCT_TYPES.includes(values.type)) errors.push('Please choose a product type.');
    if (values.delivery && !DELIVERY_MODES.includes(values.delivery)) errors.push('Please choose how the product is delivered.');
    // Category is optional. If the form does not send the field at all, an edit leaves the category as it is.
    const catRaw = body.category_id === undefined ? undefined : text(body.category_id);
    let category = null;
    if (catRaw) {
      const c = /^\d{1,9}$/.test(catRaw) && q.categoryOne.get(Number(catRaw));
      if (c) category = c.id; else errors.push('Please choose a valid category.');
    }
    values.category_id = catRaw ?? '';
    return { errors, values, cents, category, categoryGiven: catRaw !== undefined, cost, costGiven };
  }

  // [is_digital, product_type] to store for a chosen type. Physical products have no digital type.
  const typeColumns = (type) => (type === 'physical' ? [0, null] : [1, type]);

  app.post('/admin/products', requireAdmin, (req, res) => {
    const { errors, values, cents, category, cost } = readProduct(req.body, { isNew: true });
    const badPhoto = photos.check(req.file);
    if (badPhoto) errors.push(badPhoto);
    if (errors.length) {
      return res.status(400).send(render(req, 'Add product', sv.adminProductForm({ csrf: csrfToken(req), values, errors, categories: q.categoriesAll.all() })));
    }
    const type = values.type || 'physical';
    const mode = type === 'physical' ? 'manual' : (values.delivery || 'manual'); // only digital products can use a list
    // Items pasted into the form: check them first so a bad list never leaves a half-made product behind.
    const pasted = mode === 'items' && text(req.body.items) ? parseItems(req.body.items) : null;
    if (pasted?.error) {
      return res.status(400).send(render(req, 'Add product', sv.adminProductForm({
        csrf: csrfToken(req), values: { ...values, items: String(req.body.items ?? '') }, errors: [pasted.error], categories: q.categoriesAll.all() })));
    }
    const { lastInsertRowid } = q.insertProduct.run(values.name, values.name_km || null, values.description, cents,
      mode === 'items' ? 0 : Number(values.stock), values.image_url || null, values.active ? 1 : 0, ...typeColumns(type), mode, category, cost, Date.now());
    q.setDescriptionKm.run(values.description_km || null, Number(lastInsertRowid));
    if (req.file?.size) photos.save(Number(lastInsertRowid), req.file);
    activity.log(req.user.id, 'product.created', { name: values.name });
    if (mode === 'items') {
      // Stay in Products. If no list was pasted, point to Add stock (next to the product).
      if (pasted) {
        const r = insertItems({ id: Number(lastInsertRowid), stock: 0 }, pasted.lines, req.user.id, values.name);
        flash(req, 'success', `${t('Product added.')} ${addedMessage(r)}`);
      } else {
        flash(req, 'success', t('Product added. Add its links or codes with Add stock.'));
      }
      return res.redirect('/admin/products');
    }
    flash(req, 'success', t('Product added.'));
    res.redirect('/admin/products');
  });

  // ---------- Quick edit: every product on one page (photo, price, your cost, stock) ----------
  // One "Save all". Every row is checked first; if anything is wrong, nothing is saved.
  // (Registered before /admin/products/:id so "quick-edit" is never read as a product number.)
  const quickList = () => db.prepare('SELECT * FROM products ORDER BY active DESC, id DESC').all();
  const quickValues = (p) => ({ price: (p.price_cents / 100).toFixed(2), cost: p.cost_cents === null ? '' : (p.cost_cents / 100).toFixed(2), stock: String(p.stock) });
  const setPriceCost = db.prepare('UPDATE products SET price_cents = ?, cost_cents = ? WHERE id = ?');
  const quickPage = (req, products, values, errors = {}) => sv.adminQuickEdit({ products, values, errors, rate, csrf: csrfToken(req) });

  app.get('/admin/products/quick-edit', requireAdmin, (req, res) => {
    const products = quickList();
    res.send(render(req, 'Quick edit', quickPage(req, products, Object.fromEntries(products.map((p) => [p.id, quickValues(p)])))));
  });

  app.post('/admin/products/quick-edit', requireAdmin, (req, res) => {
    const products = quickList();
    const files = new Map((req.files || []).filter((f) => f.size > 0).map((f) => [f.fieldname, f]));
    const values = {}; const errors = {}; const plan = [];
    for (const p of products) {
      const field = (k) => req.body?.[`${k}_${p.id}`];
      if (field('price') === undefined) { values[p.id] = quickValues(p); continue; } // added after the page was opened
      const v = { price: text(field('price')), cost: text(field('cost')), stock: field('stock') === undefined ? String(p.stock) : text(field('stock')) };
      values[p.id] = v;
      const errs = [];
      const cents = parseUsd(v.price);
      if (cents === null) errs.push(t('Price must be a number like 12.50.'));
      const cost = v.cost === '' ? null : parseUsd(v.cost);
      if (v.cost !== '' && cost === null) errs.push(t('Your cost must be a number like 8.00, or empty.'));
      let stock = p.stock;
      const was = text(field('was'));
      // Stock is only changed when the admin changed the number; a sale since the page opened is never overwritten.
      if (p.delivery_mode !== 'items' && field('stock') !== undefined && v.stock !== was) {
        if (!/^\d{1,6}$/.test(v.stock)) errs.push(t('Stock must be a whole number from 0 to 999999.'));
        else if (was !== String(p.stock)) { errs.push(t('Stock changed since you opened this page (it is now {n}). Please check and try again.', { n: p.stock })); v.stock = String(p.stock); }
        else stock = Number(v.stock);
      }
      const file = files.get(`photo_${p.id}`);
      const badPhoto = photos.check(file);
      if (badPhoto) errs.push(t(badPhoto));
      if (errs.length) errors[p.id] = errs;
      plan.push({ p, cents, cost, stock, file });
    }
    if (Object.keys(errors).length) {
      return res.status(400).send(render(req, 'Quick edit', quickPage(req, products, values, errors)));
    }
    let changed = 0;
    tx(() => {
      for (const { p, cents, cost, stock, file } of plan) {
        let touched = false;
        if (cents !== p.price_cents || cost !== p.cost_cents) {
          setPriceCost.run(cents, cost, p.id); touched = true;
          if (cents !== p.price_cents) {
            activity.log(req.user.id, 'product.price', { name: p.name, old: usd(p.price_cents), new: usd(cents) });
            notifier.queue('price', p.id, { old: p.price_cents, new: cents });
          }
          if (cost !== p.cost_cents) activity.log(req.user.id, 'product.edited', { name: p.name });
        }
        if (stock !== p.stock) {
          q.setStock.run(stock, p.id); q.insertStockLog.run(p.id, req.user.id, p.stock, stock, Date.now()); touched = true;
          activity.log(req.user.id, 'stock.set', { name: p.name, old: p.stock, new: stock });
          if (stock > p.stock) notifier.queue('restock', p.id, { n: stock - p.stock, old: p.stock, new: stock });
        }
        if (file) { photos.save(p.id, file); activity.log(req.user.id, 'product.edited', { name: p.name }); touched = true; }
        if (touched) changed++;
      }
    });
    flash(req, 'success', changed ? t('Saved changes to {n} products.', { n: changed }) : t('Nothing changed.'));
    res.redirect('/admin/products/quick-edit');
  });

  app.get('/admin/products/:id/edit', requireAdmin, (req, res) => {
    const p = toId(req.params.id) && q.product.get(toId(req.params.id));
    if (!p) return notFound(req, res);
    res.send(render(req, 'Edit product', sv.adminProductForm({ csrf: csrfToken(req), id: p.id, photo: p.photo_at ? imageOf(p) : '', values: {
      name: p.name, name_km: p.name_km || '', description: p.description, description_km: p.description_km || '', price: (p.price_cents / 100).toFixed(2),
      stock: p.stock, image_url: p.image_url || '', active: !!p.active, type: productTypeKey(p), delivery: p.delivery_mode,
      category_id: p.category_id ?? '', cost: p.cost_cents === null ? '' : (p.cost_cents / 100).toFixed(2) }, categories: q.categoriesAll.all() })));
  });

  app.post('/admin/products/:id', requireAdmin, (req, res) => {
    const p = toId(req.params.id) && q.product.get(toId(req.params.id));
    if (!p) return notFound(req, res);
    const { errors, values, cents, category, categoryGiven, cost, costGiven } = readProduct(req.body, { isNew: false });
    const badPhoto = photos.check(req.file);
    if (badPhoto) errors.push(badPhoto);
    if (errors.length) {
      return res.status(400).send(render(req, 'Edit product',
        sv.adminProductForm({ csrf: csrfToken(req), id: p.id, photo: p.photo_at ? imageOf(p) : '', values: { ...values, stock: p.stock, type: values.type || productTypeKey(p), delivery: values.delivery || p.delivery_mode }, errors, categories: q.categoriesAll.all() })));
    }
    // A "stock" value sent with this form is ignored on purpose.
    const type = values.type || productTypeKey(p);
    const mode = type === 'physical' ? 'manual' : (values.delivery || p.delivery_mode);
    tx(() => {
      q.updateProduct.run(values.name, values.name_km || null, values.description, cents,
        values.image_url || null, values.active ? 1 : 0, ...typeColumns(type), mode, categoryGiven ? category : p.category_id,
        costGiven ? cost : p.cost_cents, p.id);
      if (req.body.description_km !== undefined) q.setDescriptionKm.run(values.description_km || null, p.id); // an older form without the box keeps it
      if (mode === 'items' && p.delivery_mode !== 'items') { // switching to a list: the stock becomes the number of items in it
        q.syncStock.run(p.id);
        const now = q.product.get(p.id).stock;
        if (now !== p.stock) q.insertStockLog.run(p.id, req.user.id, p.stock, now, Date.now());
      }
    });
    if (req.file?.size) photos.save(p.id, req.file);
    else if (req.body.remove_photo === '1') photos.remove(p.id);
    activity.log(req.user.id, 'product.edited', { name: values.name });
    if (cents !== p.price_cents) { activity.log(req.user.id, 'product.price', { name: values.name, old: usd(p.price_cents), new: usd(cents) }); notifier.queue('price', p.id, { old: p.price_cents, new: cents }); }
    flash(req, 'success', t('Product saved.'));
    res.redirect('/admin/products');
  });

  // ---------- Categories (for browsing the shop; managed in Products) ----------
  // Returns { errors, values } for a category form. `selfId` lets a category keep its own name when renaming.
  function readCategory(body, selfId = 0) {
    const values = { name: text(body.name), name_km: text(body.name_km) };
    const errors = [];
    if (!values.name || values.name.length > 60) errors.push('Please enter a category name (up to 60 characters).');
    if (values.name_km.length > 60) errors.push('The Khmer name is too long (60 characters at most).');
    const clash = values.name && q.categoryByName.get(values.name);
    if (clash && clash.id !== selfId) errors.push('A category with that name already exists.');
    return { errors, values };
  }
  const findCategory = (req, res) => {
    const c = toId(req.params.id) && q.categoryOne.get(toId(req.params.id));
    if (!c) notFound(req, res);
    return c || null;
  };

  app.get('/admin/categories', requireAdmin, (req, res) =>
    res.send(render(req, 'Categories', sv.adminCategories({ categories: q.categoriesAll.all(), csrf: csrfToken(req) }))));

  app.post('/admin/categories', requireAdmin, (req, res) => {
    const { errors, values } = readCategory(req.body);
    if (errors.length) {
      return res.status(400).send(render(req, 'Categories', sv.adminCategories({
        categories: q.categoriesAll.all(), csrf: csrfToken(req), values, errors })));
    }
    q.categoryInsert.run(values.name, values.name_km || null, Date.now());
    activity.log(req.user.id, 'category.added', { name: values.name });
    flash(req, 'success', t('Category added.'));
    res.redirect('/admin/categories');
  });

  app.get('/admin/categories/:id/edit', requireAdmin, (req, res) => {
    const c = findCategory(req, res);
    if (!c) return;
    res.send(render(req, 'Edit category', sv.adminCategoryForm({
      c, csrf: csrfToken(req), values: { name: c.name, name_km: c.name_km || '' }, count: q.categoryCount.get(c.id).n })));
  });

  app.post('/admin/categories/:id', requireAdmin, (req, res) => {
    const c = findCategory(req, res);
    if (!c) return;
    const { errors, values } = readCategory(req.body, c.id);
    if (errors.length) {
      return res.status(400).send(render(req, 'Edit category', sv.adminCategoryForm({
        c, csrf: csrfToken(req), values, errors, count: q.categoryCount.get(c.id).n })));
    }
    q.categoryUpdate.run(values.name, values.name_km || null, c.id);
    activity.log(req.user.id, 'category.edited', { name: values.name });
    flash(req, 'success', t('Category saved.'));
    res.redirect('/admin/categories');
  });

  // Deleting a category never deletes products: they simply have no category afterwards.
  app.post('/admin/categories/:id/delete', requireAdmin, (req, res) => {
    const c = findCategory(req, res);
    if (!c) return;
    let n = 0;
    tx(() => { n = q.categoryCount.get(c.id).n; q.categoryClear.run(c.id); q.categoryDelete.run(c.id); });
    activity.log(req.user.id, 'category.deleted', { name: c.name });
    flash(req, 'success', t('Category deleted. {n} products no longer have a category.', { n }));
    res.redirect('/admin/categories');
  });

  // ---------- Adding stock ----------
  // Every product has one clear "Add stock" page. A product kept as a plain number asks "how many?".
  // A product delivered from a list asks for the links / codes themselves, one per line.
  const stockPageOf = (p) => (p.delivery_mode === 'items' ? `/admin/products/${p.id}/items` : `/admin/products/${p.id}/add-stock`);

  // Pasted text (or a CSV file's text) -> a clean list of { value, expires }, or an error message (an English key).
  // Each line is one item. A line may end with a comma and an expiry date, like "www.link.com/1, 2026-12-31";
  // the item can be sold until the end of that day (Cambodian time). A first line that is only a column title is skipped.
  const DATE_END = /^(.*\S)\s*,\s*(\d{4})-(\d{2})-(\d{2})$/;
  const HEADER = /^(value|item|code|link|key|login)(\s*,\s*(expiry|expires|expiry_date|expires_at|expire))?$/i;
  function parseItems(raw, now = Date.now()) {
    const rows = String(raw ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rows.length && HEADER.test(rows[0])) rows.shift();
    const found = new Map();
    for (const row of rows) {
      let value = row; let expires = null;
      const m = DATE_END.exec(row);
      if (m) {
        const [, v, y, mo, d] = m;
        const day = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
        if (day.getUTCFullYear() !== Number(y) || day.getUTCMonth() !== Number(mo) - 1 || day.getUTCDate() !== Number(d)) return { error: 'An expiry date is not a real date. Use YYYY-MM-DD, like 2026-12-31.' };
        value = v.trim();
        expires = Date.UTC(Number(y), Number(mo) - 1, Number(d), 23, 59, 59, 999) - 7 * 3600 * 1000;
        if (expires <= now) return { error: 'An expiry date has already passed.' };
      }
      if (!found.has(value)) found.set(value, expires);
    }
    const lines = [...found].map(([value, expires]) => ({ value, expires }));
    if (!lines.length) return { error: 'Please paste at least one item.' };
    if (lines.length > 1000) return { error: 'Too many items at once (1000 at most).' };
    if (lines.some((l) => l.value.length > 500)) return { error: 'Each item must be 500 characters or fewer.' };
    return { lines };
  }
  // Keep the stock number equal to the items left, and record the change in the stock log.
  const resync = (p, adminId) => {
    const before = q.product.get(p.id).stock;
    q.syncStock.run(p.id);
    const now = q.product.get(p.id).stock;
    if (now !== before) q.insertStockLog.run(p.id, adminId, before, now, Date.now());
    return now;
  };
  // Adds the lines to the product's list (duplicates are ignored). Returns how many were new and the new stock.
  function insertItems(p, lines, adminId, name = p.name) {
    let added = 0; let stock = p.stock;
    tx(() => {
      for (const l of lines) added += q.itemAdd.run(p.id, l.value, Date.now(), l.expires).changes;
      stock = resync(p, adminId);
    });
    if (added) { activity.log(adminId, 'items.added', { n: added, name }); notifier.queue('restock', p.id, { n: added, old: stock - added, new: stock }); }
    return { added, skipped: lines.length - added, stock };
  }
  const addedMessage = (r) => t('Added {n} items. Stock is now {stock}.', { n: r.added, stock: r.stock }) +
    (r.skipped ? ` ${t('Skipped {n} that were already in the list.', { n: r.skipped })}` : '');

  const findProduct = (req, res) => {
    const p = toId(req.params.id) && q.product.get(toId(req.params.id));
    if (!p) notFound(req, res);
    return p || null;
  };
  // For the list page: a product that is just a number is sent to its own "Add stock" page.
  const itemsProduct = (req, res) => {
    const p = findProduct(req, res);
    if (!p) return null;
    if (p.delivery_mode !== 'items') {
      res.redirect(`/admin/products/${p.id}/add-stock`);
      return null;
    }
    return p;
  };

  // ---------- Bulk upload: "product, code[, YYYY-MM-DD]" lines for many products at once ----------
  // Tab-separated lines (pasted from Excel) work too. The product is its number or its name (English or Khmer, any case).
  const listProducts = () => db.prepare("SELECT id, name, name_km, stock FROM products WHERE delivery_mode = 'items' ORDER BY name").all();
  function parseBulk(raw) {
    const products = listProducts();
    const byName = new Map();
    for (const p of products) { byName.set(p.name.trim().toLowerCase(), p); if (p.name_km) byName.set(p.name_km.trim().toLowerCase(), p); }
    const rows = String(raw ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    if (rows.length && /^(product|item|name)\s*[,\t]/i.test(rows[0])) rows.shift();
    if (!rows.length) return { error: 'Please paste at least one item.' };
    if (rows.length > 5000) return { error: 'Too many lines at once (5000 at most).' };
    const groups = new Map(); const bad = [];
    rows.forEach((row, i) => {
      const parts = (row.includes('\t') ? row.split('\t') : row.split(',')).map((x) => x.trim());
      const key = parts.shift();
      if (parts.length > 1 && /^\d{4}-\d{2}-\d{2}$/.test(parts[parts.length - 1])) parts.splice(-2, 2, `${parts[parts.length - 2]}, ${parts[parts.length - 1]}`);
      const value = parts.join(row.includes('\t') ? ' ' : ',').trim();
      const p = /^\d{1,9}$/.test(key) ? products.find((x) => x.id === Number(key)) : byName.get(String(key).toLowerCase());
      if (!p || !value) { bad.push(i + 1); return; }
      if (!groups.has(p.id)) groups.set(p.id, { p, lines: [] });
      groups.get(p.id).lines.push(value);
    });
    if (bad.length) return { error: 'Line {lines}: the product was not found or the code is missing.', lines: bad.slice(0, 8).join(', ') + (bad.length > 8 ? ' …' : '') };
    const out = [];
    for (const { p, lines } of groups.values()) {
      const parsed = parseItems(lines.join('\n'));
      if (parsed.error) return { error: parsed.error, product: p.name };
      out.push({ p, lines: parsed.lines });
    }
    return { groups: out };
  }
  app.get('/admin/inventory/upload', requireAdmin, (req, res) =>
    res.send(render(req, t('Bulk upload codes'), av.bulkUpload({ products: listProducts(), csrf: csrfToken(req) }))));
  app.post('/admin/inventory/upload', requireAdmin, (req, res) => {
    const raw = String(req.body.items ?? '').slice(0, 2000000);
    const r = parseBulk(raw);
    if (r.error) {
      const msg = t(r.error, { lines: r.lines || '' }) + (r.product ? ` (${r.product})` : '');
      return res.status(400).send(render(req, t('Bulk upload codes'), av.bulkUpload({ products: listProducts(), csrf: csrfToken(req), raw, errors: [msg] })));
    }
    const results = r.groups.map(({ p, lines }) => ({ id: p.id, name: p.name, ...insertItems(q.product.get(p.id), lines, req.user.id) }));
    res.send(render(req, t('Bulk upload codes'), av.bulkUpload({ products: listProducts(), csrf: csrfToken(req), results })));
  });

  app.get('/admin/products/:id/items', requireAdmin, (req, res) => {
    const p = itemsProduct(req, res);
    if (!p) return;
    res.send(render(req, t('Stock for {name}', { name: productNames(p).main }), av.items({
      p, free: q.itemsFree.all(p.id), expired: q.itemsExpired.all(p.id), given: q.itemsGiven.all(p.id),
      counts: q.itemCounts.get(p.id), csrf: csrfToken(req) })));
  });

  app.post('/admin/products/:id/items', requireAdmin, (req, res) => {
    const p = itemsProduct(req, res);
    if (!p) return;
    const back = `/admin/products/${p.id}/items`;
    const parsed = parseItems(req.body.items);
    if (parsed.error) { flash(req, 'error', t(parsed.error)); return res.redirect(back); }
    const r = insertItems(p, parsed.lines, req.user.id);
    if (!r.added) { flash(req, 'error', t('Nothing new to add: those items are already in the list.')); return res.redirect(back); }
    flash(req, 'success', addedMessage(r));
    res.redirect(back);
  });

  app.post('/admin/products/:id/items/:itemId/delete', requireAdmin, (req, res) => {
    const p = itemsProduct(req, res);
    if (!p) return;
    const item = toId(req.params.itemId) && q.itemOne.get(toId(req.params.itemId), p.id);
    if (!item) return notFound(req, res);
    if (item.order_id) {
      flash(req, 'error', t('That item has already been given to an order, so it cannot be removed.'));
    } else {
      let stock = p.stock;
      tx(() => { q.itemDelete.run(item.id); stock = resync(p, req.user.id); });
      activity.log(req.user.id, 'items.removed', { name: p.name });
      flash(req, 'success', t('Item removed. Stock is now {stock}.', { stock }));
    }
    res.redirect(`/admin/products/${p.id}/items`);
  });

  // Mark an item that is for sale as expired (it can no longer be bought), or put an expired one back.
  const itemChange = (change) => (req, res) => {
    const p = itemsProduct(req, res);
    if (!p) return;
    const item = toId(req.params.itemId) && q.itemOne.get(toId(req.params.itemId), p.id);
    if (!item) return notFound(req, res);
    let stock = p.stock; let done = false;
    tx(() => {
      done = change.run(item) === 1;
      if (done) stock = resync(p, req.user.id);
    });
    if (done) {
      activity.log(req.user.id, change.action, { name: p.name });
      flash(req, 'success', t(change.message, { stock }));
    } else {
      flash(req, 'error', t('That item can no longer be changed.'));
    }
    res.redirect(`/admin/products/${p.id}/items`);
  };
  app.post('/admin/products/:id/items/:itemId/expire', requireAdmin, itemChange({
    action: 'items.expired', message: 'Item marked as expired. Stock is now {stock}.', run: (item) => q.itemExpire.run(Date.now(), item.id).changes }));
  app.post('/admin/products/:id/items/:itemId/restore', requireAdmin, itemChange({
    action: 'items.restored', message: 'Item is available again. Stock is now {stock}.', run: (item) => q.itemRestore.run(item.id).changes }));

  // A product kept as a plain number: say how many to add.
  app.get('/admin/products/:id/add-stock', requireAdmin, (req, res) => {
    const p = findProduct(req, res);
    if (!p) return;
    if (p.delivery_mode === 'items') return res.redirect(stockPageOf(p));
    res.send(render(req, t('Stock for {name}', { name: productNames(p).main }), sv.adminAddStock({ p, csrf: csrfToken(req) })));
  });

  app.post('/admin/products/:id/add-stock', requireAdmin, (req, res) => {
    const p = findProduct(req, res);
    if (!p) return;
    if (p.delivery_mode === 'items') return res.redirect(stockPageOf(p));
    const back = `/admin/products/${p.id}/add-stock`;
    const raw = text(req.body.quantity);
    if (!/^\d{1,6}$/.test(raw) || Number(raw) < 1) { flash(req, 'error', t('Please enter how many to add (1 to 999999).')); return res.redirect(back); }
    const add = Number(raw);
    let result;
    tx(() => { // added to whatever is there now, so a sale that happened a moment ago is never overwritten
      const before = q.product.get(p.id).stock;
      if (before + add > 999999) { result = { tooMany: true }; return; }
      q.addStock.run(add, p.id);
      q.insertStockLog.run(p.id, req.user.id, before, before + add, Date.now());
      activity.log(req.user.id, 'stock.added', { name: p.name, old: before, new: before + add });
      result = { stock: before + add };
      notifier.queue('restock', p.id, { n: add, old: before, new: before + add });
    });
    if (result.tooMany) { flash(req, 'error', t('That would make the stock more than 999999.')); return res.redirect(back); }
    flash(req, 'success', t('Added {n} to the stock of {name}. Stock is now {stock}.', { n: add, name: productNames(p).main, stock: result.stock }));
    res.redirect('/admin/products');
  });

  // Each customer needs their own link / code / login: switch the product to a list.
  app.post('/admin/products/:id/use-list', requireAdmin, (req, res) => {
    const p = findProduct(req, res);
    if (!p) return;
    if (p.delivery_mode === 'items') return res.redirect(stockPageOf(p));
    if (!p.is_digital) {
      flash(req, 'error', t('Only digital products can use a list of links or codes.'));
      return res.redirect(`/admin/products/${p.id}/add-stock`);
    }
    tx(() => { q.setMode.run('items', p.id); resync(p, req.user.id); }); // the stock number becomes the number of items (0 for now)
    flash(req, 'success', t('Now add the links or codes. Stock is the number of items in the list.'));
    res.redirect(`/admin/products/${p.id}/items`);
  });

  // The one place stock is changed by hand. Every change is logged with who made it.
  app.post('/admin/products/:id/stock', requireAdmin, (req, res) => {
    const p = toId(req.params.id) && q.product.get(toId(req.params.id));
    if (!p) return notFound(req, res);
    const back = stockPageOf(p); // stay on the product's stock page
    if (p.delivery_mode === 'items') { // its stock IS the list of items
      flash(req, 'error', t('Stock for {name} is its list of items. Add or remove items instead.', { name: productNames(p).main }));
      return res.redirect(back);
    }
    const raw = text(req.body.stock);
    if (!/^\d{1,6}$/.test(raw)) {
      flash(req, 'error', t('Stock must be a whole number from 0 to 999999.'));
      return res.redirect(back);
    }
    // Orders may have come in since the page was loaded; don't overwrite a number the admin never saw.
    if (req.body.was !== undefined && text(req.body.was) !== String(p.stock)) {
      flash(req, 'error', t('Stock for {name} changed since you opened this page (it is now {n}). Please check and try again.',
        { name: productNames(p).main, n: p.stock }));
      return res.redirect(back);
    }
    const next = Number(raw);
    if (next !== p.stock) {
      tx(() => { q.setStock.run(next, p.id); q.insertStockLog.run(p.id, req.user.id, p.stock, next, Date.now()); });
      activity.log(req.user.id, 'stock.set', { name: p.name, old: p.stock, new: next });
      if (next > p.stock) notifier.queue('restock', p.id, { n: next - p.stock, old: p.stock, new: next });
    }
    flash(req, 'success', t('Stock updated: {name}, {old} → {new}.', { name: productNames(p).main, old: p.stock, new: next }));
    res.redirect(back);
  });

  // The rest of the admin menu: Inventory, Customers, Payments, Transactions, Delivery, Activity and More.
  registerStaff(app, { db, render, csrfToken, flash, requireAdmin, tx, toId, text, notFound, activity, limiter });
  registerExtras(app, { db, extras, render, csrfToken, flash, limiter, requireUser, requireAdmin, notAdmin, notFound, toId, text, notifier, activity });
  registerAccount(app, { db, render, csrfToken, flash, limiter, requireUser, notAdmin, tx, settings, wallet, rate, notifier, notices, proofs, khqrPay, payQr });
  registerProofs(app, { db, proofs, notifier, flash, limiter, requireUser, notAdmin, notFound, toId });
  registerPromos(app, { db, promos, render, csrfToken, flash, requireAdmin, notAdmin, notFound, toId, text, activity, MAX_QTY });
  registerBackoffice(app, { db, render, csrfToken, flash, requireAdmin, text, activity, chat: createChat(db) });
  registerAdminExtra(app, { promos, db, render, csrfToken, flash, requireAdmin, tx, notFound, toId, text, rate, settings, activity, wallet, notifier, notices, proofs, coupons, backups, khqrStatus: () => ({ ...khqrPay.status(), rate }), khqrTest: khqrPay, payQr });
}

module.exports = { registerShop, normalizePhone };
