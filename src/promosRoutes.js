// Routes for flash sales, bundles, invite links and member levels (see promos.js).
const { t, productNames } = require('./i18n');
const { usd, parseUsd } = require('./money');

const CAMBODIA_MS = 7 * 3600000;
// "2026-12-24T18:00" typed in Cambodia time -> ms since 1970, or null.
const fromLocalInput = (v) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(String(v || '').trim());
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5])) - CAMBODIA_MS;
  return Number.isFinite(ms) ? ms : null;
};

function registerPromos(app, { db, promos, render, csrfToken, flash, requireAdmin, notAdmin, notFound, toId, text, activity, MAX_QTY }) {
  const page = (req, res, promo, status = 400) => app.locals.promoPage(req, res, { promo }, status);

  // ---------- customers ----------
  // An invite link: remember who sent it, then off to sign up.
  app.get('/r/:code', (req, res) => {
    const who = promos.referral().enabled && promos.byCode(req.params.code);
    if (who && !req.user) {
      req.session.ref = who.id;
      flash(req, 'success', t('A friend invited you. Create your account, and you both get {amount} after your first paid order.', { amount: usd(promos.referral().cents) }));
      return res.redirect('/register');
    }
    res.redirect('/');
  });

  // "Add bundle to cart": every product of the deal, in its quantity (the saving is worked out by the cart).
  app.post('/bundles/:id/add', notAdmin, (req, res) => {
    const b = toId(req.params.id) && promos.bundle(toId(req.params.id));
    if (!b || !b.active || !b.ready) {
      flash(req, 'error', t('This bundle is not available right now.'));
      return res.redirect('/shop');
    }
    const cart = (req.session.cart ||= {});
    for (const p of b.items) cart[p.id] = Math.min((Number(cart[p.id]) || 0) + p.qty, p.stock, MAX_QTY);
    flash(req, 'success', t('Added {name} to your cart.', { name: productNames(b).main }));
    res.redirect('/cart');
  });

  // ---------- admin: flash sales ----------
  app.post('/admin/promotions/sales', requireAdmin, (req, res) => {
    const v = { product_id: text(req.body.product_id), sale_price: text(req.body.sale_price), ends: text(req.body.ends) };
    const p = toId(v.product_id) && db.prepare('SELECT * FROM products WHERE id = ?').get(toId(v.product_id));
    const cents = parseUsd(v.sale_price);
    const ends = fromLocalInput(v.ends);
    const errors = [];
    if (!p) errors.push('Please choose a product.');
    if (cents === null || cents < 1) errors.push('The sale price must be a number like 3.99.');
    else if (p && cents >= p.price_cents) errors.push('The sale price must be lower than the normal price ({price}).');
    if (ends === null) errors.push('Please choose when the sale ends.');
    else if (ends <= Date.now() + 60000) errors.push('The end must be in the future.');
    else if (ends > Date.now() + 31 * 86400000) errors.push('A flash sale can last 31 days at most.');
    if (errors.length) return page(req, res, { saleErrors: errors.map((e) => t(e, { price: p ? usd(p.price_cents) : '' })), saleValues: v });
    promos.setSale(p.id, cents, ends);
    activity.log(req.user.id, 'promo.sale_started', { name: p.name, price: usd(cents) });
    flash(req, 'success', t('Flash sale started: {name} for {price}.', { name: p.name, price: usd(cents) }));
    res.redirect('/admin/promotions#flash');
  });
  app.post('/admin/promotions/sales/:id/end', requireAdmin, (req, res) => {
    const p = toId(req.params.id) && db.prepare('SELECT * FROM products WHERE id = ?').get(toId(req.params.id));
    if (!p) return notFound(req, res);
    promos.endSale(p.id);
    activity.log(req.user.id, 'promo.sale_ended', { name: p.name });
    flash(req, 'success', t('The flash sale on {name} has ended.', { name: p.name }));
    res.redirect('/admin/promotions#flash');
  });

  // ---------- admin: bundles ----------
  app.post('/admin/promotions/bundles', requireAdmin, (req, res) => {
    const v = { name: text(req.body.name), name_km: text(req.body.name_km), price: text(req.body.price) };
    const items = [];
    for (let i = 0; i < 4; i += 1) {
      v[`item_${i}`] = text(req.body[`item_${i}`]); v[`qty_${i}`] = text(req.body[`qty_${i}`]) || '1';
      const id = toId(v[`item_${i}`]);
      if (!id) continue;
      const qty = Number(v[`qty_${i}`]);
      items.push({ product_id: id, qty: Number.isInteger(qty) && qty >= 1 && qty <= 20 ? qty : 0 });
    }
    const errors = [];
    if (!v.name || v.name.length > 80) errors.push('Please enter a bundle name (up to 80 characters).');
    if (v.name_km.length > 80) errors.push('The Khmer name is too long.');
    const cents = parseUsd(v.price);
    if (cents === null || cents < 1) errors.push('The bundle price must be a number like 6.50.');
    if (items.length < 2) errors.push('Choose at least 2 products.');
    if (new Set(items.map((i) => i.product_id)).size !== items.length) errors.push('Each product can be chosen once (use the quantity instead).');
    if (items.some((i) => !i.qty)) errors.push('Each quantity must be from 1 to 20.');
    const rows = items.map((i) => db.prepare('SELECT * FROM products WHERE id = ?').get(i.product_id));
    if (rows.some((r) => !r)) errors.push('Please choose products from the list.');
    const full = rows.reduce((s, r, i) => s + (r ? r.price_cents * items[i].qty : 0), 0);
    if (!errors.length && cents >= full) errors.push('The bundle price must be lower than buying them one by one ({price}).');
    if (errors.length) return page(req, res, { bundleErrors: errors.map((e) => t(e, { price: usd(full) })), bundleValues: v });
    promos.createBundle({ name: v.name, name_km: v.name_km, price: cents, items });
    activity.log(req.user.id, 'promo.bundle_created', { name: v.name, price: usd(cents) });
    flash(req, 'success', t('Bundle {name} created. It shows on the products and the home page.', { name: v.name }));
    res.redirect('/admin/promotions#bundles');
  });
  const bundleAction = (action) => (req, res) => {
    const b = toId(req.params.id) && promos.bundle(toId(req.params.id));
    if (!b) return notFound(req, res);
    if (action === 'delete') promos.removeBundle(b.id); else promos.setBundleActive(b.id, action === 'on');
    activity.log(req.user.id, `promo.bundle_${action}`, { name: b.name });
    flash(req, 'success', action === 'delete' ? t('Bundle {name} deleted.', { name: b.name })
      : action === 'on' ? t('Bundle {name} is on.', { name: b.name }) : t('Bundle {name} is off.', { name: b.name }));
    res.redirect('/admin/promotions#bundles');
  };
  for (const a of ['on', 'off', 'delete']) app.post(`/admin/promotions/bundles/:id/${a}`, requireAdmin, bundleAction(a));

  // ---------- admin: member levels and invite rewards ----------
  app.post('/admin/promotions/members', requireAdmin, (req, res) => {
    const r = promos.saveLoyalty(req.body);
    if (r.errors) return page(req, res, { levelErrors: r.errors.map((e) => t(e)) });
    activity.log(req.user.id, 'promo.members', { state: r.cfg.enabled ? r.cfg.levels.map((l) => `${l.name} ${usd(l.min)} ${l.pct}%`).join(', ') : 'off' });
    flash(req, 'success', r.cfg.enabled ? t('Member levels saved.') : t('Member discounts are turned off.'));
    res.redirect('/admin/promotions#members');
  });
  app.post('/admin/promotions/invite', requireAdmin, (req, res) => {
    const r = promos.saveReferral(req.body);
    if (r.errors) return page(req, res, { refErrors: r.errors.map((e) => t(e)) });
    activity.log(req.user.id, 'promo.invite', { state: r.cfg.enabled ? usd(r.cfg.cents) : 'off' });
    flash(req, 'success', r.cfg.enabled ? t('Invite rewards saved: {amount} for each side.', { amount: usd(r.cfg.cents) }) : t('Invite rewards are turned off.'));
    res.redirect('/admin/promotions#invite');
  });
}

module.exports = { registerPromos, fromLocalInput };
