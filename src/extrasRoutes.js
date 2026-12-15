// Pages for the customer extras (see extras.js).
const { t, productNames } = require('./i18n');
const { MAX_QTY } = require('./shopViews');
const { adminViews: av } = require('./adminViews');
const { pageOf } = require('./views');

const REVIEWS_PER_PAGE = 50;

function registerExtras(app, { db, extras, render, csrfToken, flash, limiter, requireUser, requireAdmin, notAdmin, notFound, toId, text, notifier, activity }) {
  const product = (id) => (id ? db.prepare('SELECT * FROM products WHERE id = ?').get(id) : null);

  // ---------- Buy again: the items of a past order go back in the cart (what is still on sale, up to the stock) ----------
  app.post('/orders/:id/reorder', requireUser, notAdmin, (req, res) => {
    const id = toId(req.params.id);
    const o = id && db.prepare('SELECT id, user_id FROM orders WHERE id = ?').get(id);
    if (!o || o.user_id !== req.user.id) return notFound(req, res);
    const cart = (req.session.cart ||= {});
    let added = 0; const missing = [];
    for (const i of db.prepare('SELECT product_id, qty, name, name_km FROM order_items WHERE order_id = ?').all(o.id)) {
      const p = product(i.product_id);
      if (!p || !p.active || p.stock < 1) { missing.push(productNames(p || i).main); continue; }
      const want = Math.min((Number(cart[p.id]) || 0) + i.qty, p.stock, MAX_QTY);
      if (want > (Number(cart[p.id]) || 0)) { cart[p.id] = want; added += 1; }
    }
    if (!added) {
      flash(req, 'error', t('Sorry, the items of this order are not available right now.'));
      return res.redirect(`/orders/${o.id}`);
    }
    flash(req, 'success', missing.length
      ? t('Added to your cart. Not available right now: {names}.', { names: missing.join(', ') })
      : t('Added to your cart. Check it and go to checkout.'));
    res.redirect('/cart');
  });

  // ---------- reviews ----------
  app.post('/shop/:id/review', limiter(20), requireUser, notAdmin, (req, res) => {
    const p = product(toId(req.params.id));
    if (!p || !p.active) return notFound(req, res);
    if (req.body.delete === '1') {
      if (extras.deleteReview(req.user.id, p.id)) flash(req, 'success', t('Your review was removed.'));
      return res.redirect(`/shop/${p.id}#reviews`);
    }
    const err = extras.saveReview(req.user.id, p.id, Number(req.body.rating), text(req.body.body).replace(/\r\n/g, '\n'));
    flash(req, err ? 'error' : 'success', err ? t(err) : t('Thank you! Your review is saved.'));
    res.redirect(`/shop/${p.id}#reviews`);
  });

  app.get('/admin/products/reviews', requireAdmin, (req, res) => {
    const pages = Math.ceil(extras.reviewCount() / REVIEWS_PER_PAGE);
    const page = pageOf(req.query.page, pages);
    res.send(render(req, t('Reviews'), av.reviews({ reviews: extras.adminReviews(REVIEWS_PER_PAGE, (page - 1) * REVIEWS_PER_PAGE), page, pages, csrf: csrfToken(req) })));
  });
  const hideShow = (hide) => (req, res) => {
    const r = extras.reviewOne(toId(req.params.id));
    if (!r) return notFound(req, res);
    extras.setHidden(r.id, hide);
    activity.log(req.user.id, hide ? 'review.hidden' : 'review.shown', { email: r.email, name: r.product_name });
    flash(req, 'success', hide ? t('The review is hidden from the shop.') : t('The review is shown again.'));
    res.redirect(`/admin/products/reviews${req.query.page ? `?page=${Number(req.query.page) || 1}` : ''}`);
  };
  app.post('/admin/products/reviews/:id/hide', requireAdmin, hideShow(true));
  app.post('/admin/products/reviews/:id/show', requireAdmin, hideShow(false));

  // ---------- "Tell me when it's back" ----------
  app.post('/shop/:id/watch', requireUser, notAdmin, (req, res) => {
    const p = product(toId(req.params.id));
    if (!p || !p.active) return notFound(req, res);
    if (req.body.off === '1') {
      extras.unwatch(req.user.id, p.id);
      flash(req, 'success', t('OK, we will not tell you about this product.'));
    } else if (p.stock > 0) {
      flash(req, 'success', t('Good news: it is in stock now.'));
    } else {
      extras.watch(req.user.id, p.id);
      flash(req, 'success', t('We will tell you as soon as it is back in stock.'));
    }
    res.redirect(`/shop/${p.id}`);
  });

  // ---------- the customer's own Telegram ----------
  app.post('/account/telegram/link', limiter(20), requireUser, notAdmin, async (req, res) => {
    const name = notifier.configured ? await extras.bot() : null;
    if (!name) {
      flash(req, 'error', t('Telegram updates are not available right now. Please try again later.'));
      return res.redirect('/account');
    }
    res.redirect(`https://t.me/${encodeURIComponent(name)}?start=${extras.linkToken(req.user.id)}`);
  });
  app.post('/account/telegram/unlink', requireUser, notAdmin, (req, res) => {
    extras.unlinkUser(req.user.id);
    flash(req, 'success', t('Telegram updates are turned off.'));
    res.redirect('/account');
  });
}

module.exports = { registerExtras };
