// HTML for the shop. Every value is escaped with esc() before it goes in the page.
// Fixed text goes through t() so it can appear in English or Khmer.
const { esc, field, errorList, ICONS, backButton, proofForm, proofShot, qrBox, pager } = require('./views');
const { t, getLang, productNames, localName, localDescription } = require('./i18n');
const { usd, khr } = require('./money');
const { PROVINCES, STATUSES, STATUS_LABEL, PAYMENT_LABEL, PRODUCT_TYPES, TYPE_LABEL, TYPE_FORM_LABEL, productTypeKey,
  STOCK_FILTER_LABEL, STATUS_FILTER_LABEL, DELIVERY_FILTER_LABEL, RANGE_LABEL } = require('./shopData');

const MAX_QTY = 20;
const { imageOf, QUICK_MAX_FILES } = require('./photos');
const price = (cents, rate) =>
  `<span class="price">${usd(cents)}</span> <span class="khr">≈ ${khr(cents, rate)}</span>`;
const { liveSale } = require('./promos');
const { bundleSection } = require('./promosViews');
// The price of a product right now: a flash sale shows the old price struck out and a countdown.
const livePriceLine = (p, rate, cls = 'price-line') => {
  const sale = liveSale(p);
  if (!sale) return `<p class="${cls}">${price(p.price_cents, rate)}</p>`;
  return `<p class="${cls} on-sale">${price(sale.price, rate)} <s class="was">${usd(sale.was)}</s></p>
    <p class="flash-line"><span class="flash-tag">⚡ ${t('Flash sale')} −${sale.pct}%</span> <span class="countdown" data-ends="${sale.ends}" data-label="${esc(t('Ends in'))}">${t('Ends {when}', { when: esc(when(sale.ends)) })}</span></p>`;
};
const { orderNo } = require('./numbering'); // how order numbers look is a setting
const when = (ms) => new Date(ms).toLocaleString(getLang() === 'km' ? 'km-KH-u-nu-latn' : 'en-GB',
  { timeZone: 'Asia/Phnom_Penh', dateStyle: 'medium', timeStyle: 'short' });
const csrfInput = (csrf) => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
const statusText = (s) => t(STATUS_LABEL[s] || s);
const badge = (s) => `<span class="badge ${esc(s)}">${esc(statusText(s))}</span>`;
const payText = (m) => t(PAYMENT_LABEL[m] || m);
const firstChar = (s) => [...String(s || '?').trim()][0] || '?';

// Shows the name in the current language, with the other language underneath.
const nameBlock = (p, tag = 'h2') => {
  const n = productNames(p);
  return { main: `<${tag}><a href="/shop/${p.id}">${esc(n.main)}</a></${tag}>`, other: n.other };
};

const thumb = (p) => (imageOf(p)
  ? `<img src="${esc(imageOf(p))}" alt="" loading="lazy" referrerpolicy="no-referrer">`
  : `<span class="ph" aria-hidden="true">${esc(firstChar(productNames(p).main).toUpperCase())}</span>`);

// A small label naming the kind of digital product (physical products have none).
const digitalTag = (p) => (p.is_digital ? `<span class="tag">${esc(t(TYPE_LABEL[productTypeKey(p)]))}</span>` : '');

const stockNote = (p) => (p.stock < 1 ? `<p class="stock out">${t('Out of stock')}</p>`
  : p.stock <= 5 ? `<p class="stock low">${t('Only {n} left', { n: p.stock })}</p>` : '');

const textarea = (name, label, value, extra = '') => `
  <div class="field">
    <label for="${name}">${esc(t(label))}</label>
    <textarea id="${name}" name="${name}" rows="3" ${extra}>${esc(value)}</textarea>
  </div>`;

const provinceSelect = (selected) => `
  <div class="field">
    <label for="province">${t('Province / city')}</label>
    <select id="province" name="province" required>
      <option value="">${t('Choose…')}</option>
      ${PROVINCES.map((p) => `<option value="${esc(p)}"${p === selected ? ' selected' : ''}>${esc(t(p))}</option>`).join('')}
    </select>
  </div>`;

// Rows are [label (HTML), value (HTML), optional class].
const summaryRows = (rows) => `<dl class="sum">${rows.map(([k, v, cls]) =>
  `<div${cls ? ` class="${cls}"` : ''}><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl>`;

// Every product has one "Add stock" page: a list of items for list products, a quantity for number products.
const stockPage = (p) => (p.delivery_mode === 'items' ? `/admin/products/${p.id}/items` : `/admin/products/${p.id}/add-stock`);

// The filter bar above the Products list. A plain GET form, so a filtered list has its own address you can bookmark.
function productFilterBar({ filters, categories, shown, total, active }) {
  const select = (name, label, options) => `<label class="sr" for="f-${name}">${esc(t(label))}</label>
    <select id="f-${name}" name="${name}"${filters[name] ? ' class="on"' : ''}>${options.map(([value, text]) =>
      `<option value="${esc(value)}"${value === (filters[name] || '') ? ' selected' : ''}>${esc(text)}</option>`).join('')}</select>`;
  return `<form class="filter-bar" method="get" action="/admin/products" role="search" data-autosubmit>
    <label class="sr" for="f-q">${t('Search products')}</label>
    <input id="f-q" type="search" name="q" value="${esc(filters.q || '')}" placeholder="${esc(t('Search products'))}" maxlength="80">
    ${select('category', 'Category', [['', t('All categories')], ['none', t('No category')], ...categories.map((c) => [String(c.id), localName(c)])])}
    ${select('type', 'Product type', [['', t('All types')], ...PRODUCT_TYPES.map((k) => [k, t(TYPE_LABEL[k])])])}
    ${select('stock', 'Stock', [['', t('All stock levels')], ...Object.entries(STOCK_FILTER_LABEL).map(([k, label]) => [k, t(label)])])}
    ${select('status', 'Status', [['', t('All statuses')], ...Object.entries(STATUS_FILTER_LABEL).map(([k, label]) => [k, t(label)])])}
    ${select('delivery', 'Delivery', [['', t('Any delivery')], ...Object.entries(DELIVERY_FILTER_LABEL).map(([k, label]) => [k, t(label)])])}
    <div class="filter-actions">
      <button class="btn small">${t('Filter')}</button>
      ${active ? `<a class="btn ghost small" href="/admin/products">${t('Clear filters')}</a>` : ''}
    </div>
  </form>
  ${active ? `<p class="muted-sm filter-count">${t('Showing {n} of {total} products', { n: shown, total })}</p>` : ''}`;
}

function statusForm(o, csrf) {
  if (o.status === 'cancelled') return `<p class="muted-sm">${t('This order is cancelled and cannot be changed.')}</p>`;
  return `<form method="post" action="/admin/orders/${o.id}/status" class="status-form">${csrfInput(csrf)}
    <label for="status">${t('Order status')}</label>
    <select id="status" name="status">${STATUSES.map((s) => `<option value="${s}"${s === o.status ? ' selected' : ''}>${esc(statusText(s))}</option>`).join('')}</select>
    <button class="btn small">${t('Update status')}</button>
    <p class="muted-sm">${t('Choosing Cancelled returns the items to stock.')}</p>
    ${['paid', 'shipped', 'delivered'].includes(o.status) && o.payment_method !== 'wallet' ? `<label class="check refund-opt"><input type="checkbox" name="refund" value="1">
      ${esc(t('If cancelled: give {amount} back to the customer\'s balance', { amount: usd(o.total_cents) }))}</label>
      <p class="muted-sm refund-opt">${t('Leave it unticked if you return the money another way (bank transfer, cash).')}</p>` : ''}
  </form>`;
}

// ---------- Dashboard helpers ----------
// How long ago, in plain words ("12 min", "5 h", "3 days").
function ageText(ms) {
  const min = Math.max(1, Math.round(ms / 60000));
  if (min < 60) return t('{n} min', { n: min });
  const h = Math.round(min / 60);
  if (h < 48) return t('{n} h', { n: h });
  const days = Math.round(h / 24);
  return days === 1 ? t('1 day') : t('{n} days', { n: days });
}
// Colour a waiting time: calm, then orange, then red.
const waitClass = (ms, warnH, badH) => (ms > badH * 3600000 ? 'bad' : ms > warnH * 3600000 ? 'warn' : '');

// "up 18%" / "down 5%" next to a number
function changeHtml(c) {
  if (c.dir === 'new') return `<span class="stat-d up">▲ ${t('new')}</span>`;
  if (c.dir === 'flat') return `<span class="stat-d flat">— ${t('no change')}</span>`;
  if (c.pct === null) return `<span class="stat-d ${c.dir}">${c.dir === 'up' ? '▲' : '▼'}</span>`; // no sensible percentage
  return `<span class="stat-d ${c.dir}">${c.dir === 'up' ? '▲' : '▼'} ${Math.abs(c.pct)}%</span>`;
}

// Horizontal bars: rows are [label (HTML), cents, detail text]; the widest is the biggest amount.
function meters(rows) {
  const top = Math.max(...rows.map((r) => r[1]), 1);
  const sum = rows.reduce((n, r) => n + r[1], 0) || 1;
  return `<ul class="meters">${rows.map(([label, cents, detail]) => `<li>
      <div class="meter-top"><span>${label}</span><span><strong>${usd(cents)}</strong> <span class="muted-sm">${Math.round((cents / sum) * 100)}%${detail ? ` · ${detail}` : ''}</span></span></div>
      <div class="track"><div class="fill" style="width:${Math.max(3, Math.round((cents / top) * 100))}%"></div></div></li>`).join('')}</ul>`;
}

// A delivered item is shown as text; it becomes a clickable link only if it is a real http(s) address.
const itemHtml = (v) => (/^https?:\/\/\S+$/i.test(v)
  ? `<a href="${esc(v)}" target="_blank" rel="noopener noreferrer">${esc(v)}</a>` : esc(v));

// Copy button for a code or link, plus an Open button when it is a real web address. The script in app.js does the copying.
const copyButtons = (v) => `<span class="item-btns"><button type="button" class="btn small" data-copy="${esc(v)}" data-done="${esc(t('Copied'))}">${t('Copy')}</button>${
  /^https?:\/\/\S+$/i.test(v) ? `<a class="btn ghost small" href="${esc(v)}" target="_blank" rel="noopener noreferrer">${t('Open')}</a>` : ''}</span>`;

// The links / codes of an order, grouped under the product they belong to.
function itemGroups(delivered) {
  const groups = [];
  for (const it of delivered) {
    let g = groups.find((x) => x.id === it.product_id);
    if (!g) { g = { id: it.product_id, p: it, list: [] }; groups.push(g); }
    g.list.push(it.value);
  }
  return groups.map((g) => `<h3 class="item-h">${esc(productNames(g.p).main)}</h3>
    <ul class="items">${g.list.map((v) => `<li class="item-line"><span class="acct">${itemHtml(v)}</span>${copyButtons(v)}</li>`).join('')}</ul>`).join('');
}

// What the customer (and the admin) sees about the digital part of an order.
// Items taken from a list are shown only once the order is paid, so an unpaid order never reveals them.
function deliveryBox({ o, delivered, isAdmin }) {
  const paid = ['paid', 'shipped', 'delivered'].includes(o.status);
  if (o.status === 'cancelled') {
    // Items the customer may have seen stay with the order; tell the admin why they are not back on sale.
    return isAdmin && delivered.length
      ? `<div class="deliver-box burned"><h2>${t('Delivered items')}</h2>
          <p class="muted-sm">${t('These items were already delivered, so they were not returned to stock.')}</p>${itemGroups(delivered)}</div>` : '';
  }
  if (!o.is_digital && !delivered.length) return '';
  return `<div class="deliver-box"><h2>${t('Your digital delivery')}</h2>
    ${delivered.length && (paid || isAdmin) ? itemGroups(delivered) : ''}
    ${paid && o.delivery_info ? `<div class="item-line"><span class="acct">${esc(o.delivery_info)}</span>${copyButtons(o.delivery_info)}</div>` : ''}
    ${paid && (delivered.length || o.delivery_info) ? `<p class="muted-sm">${t('How to use it: copy the code, or open the link, and follow the product page. Need help? Contact the shop.')}</p>` : ''}
    ${!paid ? `<p class="muted-sm">${isAdmin && delivered.length ? t('The customer sees these items once the order is Paid.') : t('Your code or link will appear here once your order is paid.')}</p>` : ''}
    ${paid && !delivered.length && !o.delivery_info ? `<p class="muted-sm">⏳ ${t('It will appear right here. We let you know as soon as it is added.')}</p>` : ''}
  </div>`;
}

function deliveryForm(o, csrf) {
  return `<form method="post" action="/admin/orders/${o.id}/delivery" class="status-form">${csrfInput(csrf)}
    <label for="delivery_info">${t('Digital delivery (code, link or account details)')}</label>
    <textarea id="delivery_info" name="delivery_info" rows="4" maxlength="2000">${esc(o.delivery_info)}</textarea>
    <button class="btn small mt-sm">${t('Save delivery')}</button>
    <p class="muted-sm">${t('The customer sees this once the order is Paid.')}</p>
  </form>`;
}

// A friendly empty page: an icon, what is going on, what to do next, and a few products to start with.
const emptyState = ({ icon, title, text, actions, suggestions = '' }) => `
  <section class="card empty-state">
    <span class="empty-icon" aria-hidden="true">${icon}</span>
    <h1>${esc(title)}</h1>
    <p>${esc(text)}</p>
    <p class="row center">${actions}</p>
  </section>${suggestions}`;

// Where an order is, in plain words. Physical orders go through Shipped; digital ones skip it.
function orderSteps(o, ready = false) {
  const steps = o.is_digital ? ['pending', 'paid', 'delivered'] : ['pending', 'paid', 'shipped', 'delivered'];
  const label = { pending: 'Order placed', paid: 'Paid', shipped: 'On its way', delivered: o.is_digital ? 'Received' : 'Delivered' };
  const at = steps.indexOf(o.status === 'paid' && o.is_digital && ready ? 'delivered' : o.status); // code already in hand: nothing left to wait for
  return `<ol class="tracker" aria-label="${esc(t('Order progress'))}">${steps.map((s, i) =>
    `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><span class="dot-n">${i < at || (i === at && s === 'delivered') ? '✓' : i + 1}</span><span>${t(label[s])}</span></li>`).join('')}</ol>`;
}
// One sentence about what happens next.
function orderNext(o, hasItems) {
  if (o.status === 'cancelled') return o.auto_cancelled_at
    ? t('This order was cancelled because it was not paid in time. If you did pay, please contact the shop.')
    : t('This order was cancelled.');
  if (o.status === 'pending') return t('Waiting for your payment. Once we see it, your order is marked as paid.');
  if (o.status === 'paid') return o.is_digital ? (hasItems ? t('Paid. Your code or link is ready below.') : t('Paid. The shop is preparing your code or link.')) : t('Paid. We are preparing your order.');
  if (o.status === 'shipped') return t('Your order is on its way.');
  return t('Delivered. Thank you for shopping with us!');
}

// The KHQR code on a waiting order.
// The customer's own waiting KHQR order: the QR on one side, what to do on the other (same look as a top-up).
const orderPayNow = (o, qr, deadline) => {
  const amount = qr.riel ? `${qr.riel.toLocaleString('en-US')}៛` : usd(o.total_cents);
  return `<div class="pay-now in-card"${qr.auto ? ` data-pay-poll="/orders/${o.id}/payment-status"` : ''}>
    <div class="pay-now-qr">${qrBox({ cents: o.total_cents, riel: qr.riel, svg: qr.svg, bare: true })}</div>
    <div class="pay-now-info">
      <span class="pay-now-tag">${t('Order {no}', { no: orderNo(o.id) })} · Bakong KHQR</span>
      <h2 class="pay-now-amount">${t('Pay {amount}', { amount })}</h2>
      ${qr.riel ? `<p class="muted-sm pay-now-usd">= ${usd(o.total_cents)}</p>` : ''}
      <ol class="pay-steps">
        <li>${t('Open your bank app (ABA, ACLEDA, Wing ...) and choose Scan.')}</li>
        <li>${t('Scan this QR. The amount is filled in: just confirm.')}</li>
        <li>${qr.auto ? (o.is_digital ? t('Your order is marked paid by itself, and your code or link appears on this page.') : t('Your order is marked paid by itself within seconds.'))
          : t('The shop marks your order paid once they see the payment.')}</li>
      </ol>
      ${qr.auto ? `<p class="khqr-wait" data-pay-wait><span class="spin" aria-hidden="true"></span>${t('Waiting for your payment. This page updates by itself.')}</p>` : ''}
      <p class="muted-sm">${t('This code works until {when}. After that, open this page again for a new one.', { when: esc(when(qr.expires)) })}</p>
      ${deadline ? `<p class="muted-sm">${t('Please pay before {when}. After that the order is cancelled automatically.', { when: esc(when(deadline)) })}</p>` : ''}
    </div>
  </div>`;
};
const khqrBox = (o, qr, owner) => qrBox({ cents: o.total_cents, riel: qr.riel, svg: qr.svg, expires: qr.expires, auto: qr.auto, poll: owner ? `/orders/${o.id}/payment-status` : '',
  scanText: t('Open your bank app (ABA, ACLEDA, Wing ...), choose Scan, and scan this code. The amount and order number are filled in for you.') });
// A KHQR payment that did not add up: the shop checks it by hand.
const khqrProblem = (o, isAdmin) => (o.khqr_problem ? `<p class="callout warn">${isAdmin
  ? `⚠️ ${esc(t('This KHQR payment needs checking: {why} It was not marked paid.', { why: o.khqr_problem }))}`
  : esc(t('We received a payment for this order that needs a quick check by the shop. We will update you soon.'))}</p>` : '');

// Stars: "★★★★☆ 4.2 (12)". Only drawn when there is at least one review.
const starRow = (avg) => { const full = Math.round(avg); return `<span class="stars" aria-hidden="true">${'★'.repeat(full)}<span class="stars-off">${'★'.repeat(5 - full)}</span></span>`; };
const ratingLine = (r, cls = 'rating-line') => (r && r.count ? `<p class="${cls}" aria-label="${esc(t('Rated {avg} out of 5 by {n} customers', { avg: r.avg.toFixed(1), n: r.count }))}">${starRow(r.avg)} <strong>${r.avg.toFixed(1)}</strong> <span class="muted-sm">(${r.count})</span></p>` : '');

// The reviews under a product: the summary, the customer's own form (only after buying it) and the latest reviews.
const reviewsSection = (p, { summary, list, mine, canReview }, csrf) => {
  if (!summary.count && !canReview) return '';
  const picked = mine ? mine.rating : 0;
  const form = canReview ? `
    <form method="post" action="/shop/${p.id}/review" class="review-form">
      ${csrfInput(csrf)}
      <fieldset class="star-pick"><legend>${mine ? t('Your review') : t('You bought this. How was it?')}</legend>
        <div class="star-input">${[5, 4, 3, 2, 1].map((n) => `<input type="radio" id="star${n}" name="rating" value="${n}"${picked === n ? ' checked' : ''} required><label for="star${n}" title="${n}">★</label>`).join('')}</div>
      </fieldset>
      <div class="field"><label for="review-body">${t('Comment (optional)')}</label>
        <textarea id="review-body" name="body" rows="3" maxlength="500" placeholder="${esc(t('Fast delivery, code worked straight away…'))}">${esc(mine?.body || '')}</textarea></div>
      <div class="review-actions"><button class="btn small">${mine ? t('Update review') : t('Post review')}</button>
        ${mine ? `<button class="btn ghost small" name="delete" value="1" formnovalidate>${t('Remove')}</button>` : ''}</div>
      ${mine?.hidden_at ? `<p class="muted-sm">${t('The shop has hidden this review.')}</p>` : ''}
    </form>` : '';
  return `
    <section class="card reviews" id="reviews">
      <div class="reviews-head"><h2>${t('Reviews')}</h2>${summary.count ? ratingLine(summary, 'rating-line big') : ''}</div>
      ${form}
      ${list.length ? `<ul class="review-list">${list.map((r) => `<li>
        <div class="review-top">${starRow(r.rating)}<strong>${esc(firstName(r.name))}</strong><span class="muted-sm">${esc(when(r.updated_at))}</span></div>
        ${r.body ? `<p>${esc(r.body).replace(/\n/g, '<br>')}</p>` : ''}</li>`).join('')}</ul>`
        : `<p class="muted-sm">${t('No reviews yet. Be the first!')}</p>`}
    </section>`;
};
// Bundle deals and the member discount, as summary rows (cart, checkout, confirm and the order page).
const NO_OFFERS = { bundle: { cents: 0, deals: [] }, member: { cents: 0, level: null }, cents: 0 };
const offerRows = (offers = NO_OFFERS) => [
  ...offers.bundle.deals.map((d) => [`🎁 ${esc(productNames(d).main)}${d.sets > 1 ? ` × ${d.sets}` : ''}`, `<span class="ok-text">−${usd(d.cents)}</span>`]),
  ...(offers.member.cents ? [[`⭐ ${t('{level} member discount', { level: esc(t(offers.member.level.name)) })}`, `<span class="ok-text">−${usd(offers.member.cents)}</span>`]] : []),
];
// A line under the cart total: the member level, or how far the next one is.
const memberNote = (m) => {
  if (!m || !m.enabled) return '';
  if (m.level && !m.next) return `<p class="member-note">⭐ ${t('You are a {level} member: {pct}% off everything.', { level: esc(t(m.level.name)), pct: m.level.pct })}</p>`;
  if (!m.next) return '';
  return `<p class="member-note">⭐ ${m.level ? `${t('You are a {level} member: {pct}% off everything.', { level: esc(t(m.level.name)), pct: m.level.pct })} ` : ''}${t('Spend {amount} more to become {level} and get {pct}% off.', { amount: usd(m.next.need), level: esc(t(m.next.name)), pct: m.next.pct })}</p>`;
};

// "Buy again": the items of a past order go back in the cart.
const buyAgain = (id, csrf, size = '') => `<form method="post" action="/orders/${id}/reorder" class="buy-again">${csrfInput(csrf)}
  <button class="btn ghost ${size}">↻ ${t('Buy again')}</button></form>`;
// Only the first name and an initial are shown in public ("Sok D.").
const firstName = (name) => { const parts = String(name || '').trim().split(/\s+/).filter(Boolean); return parts.length > 1 ? `${parts[0]} ${parts[parts.length - 1][0]}.` : (parts[0] || t('Customer')); };

// The product cards, used by the Shop and the Home page.
const productGrid = (products, rate, csrf) => `<div class="grid">${products.map((p) => {
  const n = nameBlock(p);
  return `
  <article class="product">
    <a class="product-img" href="/shop/${p.id}" tabindex="-1" aria-hidden="true">${thumb(p)}</a>
    <div class="product-body">
      ${n.main}
      ${n.other ? `<p class="km" lang="${n.otherLang}">${esc(n.other)}</p>` : ''}
      ${digitalTag(p)}
      ${ratingLine(p._rating)}
      <div class="product-foot">
        ${livePriceLine(p, rate)}
        ${stockNote(p)}
        ${p.stock > 0 ? `<form method="post" action="/cart/add">${csrfInput(csrf)}
          <input type="hidden" name="product_id" value="${p.id}"><input type="hidden" name="qty" value="1">
          <button class="btn small full-w">${t('Add to cart')}</button></form>` : `<a class="btn ghost small full-w" href="/shop/${p.id}#notify">🔔 ${t('Notify me')}</a>`}
      </div>
    </div>
  </article>`;
}).join('')}</div>`;

const shopViews = {
  shop: ({ products, rate, csrf, q = '', type = '', types = [], categories = [], category = 0, sort = 'new' }) => `
    <section class="shop-head">
      <h1>${t('Shop')}</h1>
      <form class="search" method="get" action="/shop" role="search">
        <input type="search" name="q" value="${esc(q)}" placeholder="${esc(t('Search products'))}" aria-label="${esc(t('Search products'))}" maxlength="80">
        <button class="btn small">${t('Search')}</button>
      </form>
    </section>
    <form class="sort-bar" method="get" action="/shop">
      ${q ? `<input type="hidden" name="q" value="${esc(q)}">` : ''}${category ? `<input type="hidden" name="category" value="${category}">` : ''}${type ? `<input type="hidden" name="type" value="${esc(type)}">` : ''}
      <span class="muted-sm">${products.length === 1 ? t('1 product') : t('{n} products', { n: products.length })}</span>
      <label class="sort-pick"><span>${t('Sort by')}</span>
        <select name="sort" data-autosubmit>${[['new', 'Newest'], ['popular', 'Most popular'], ['price_asc', 'Price: low to high'], ['price_desc', 'Price: high to low']]
          .map(([k, label]) => `<option value="${k}"${sort === k ? ' selected' : ''}>${t(label)}</option>`).join('')}</select></label>
      <noscript><button class="btn small ghost">${t('Sort')}</button></noscript>
    </form>
    ${categories.length ? `<p class="filters" role="group" aria-label="${esc(t('Filter by category'))}">${[{ id: 0 }, ...categories].map((c) => {
      const qs = new URLSearchParams({ ...(c.id ? { category: String(c.id) } : {}), ...(q ? { q } : {}), ...(sort !== 'new' ? { sort } : {}) }).toString();
      return `<a class="chip${category === c.id ? ' on' : ''}" href="/shop${qs ? `?${qs}` : ''}"${category === c.id ? ' aria-current="true"' : ''}>${c.id ? esc(localName(c)) : t('All')}</a>`;
    }).join('')}</p>` : types.length > 1 ? `<p class="filters" role="group" aria-label="${esc(t('Filter by type'))}">${['', ...types].map((k) => {
      const qs = new URLSearchParams({ ...(k ? { type: k } : {}), ...(q ? { q } : {}), ...(sort !== 'new' ? { sort } : {}) }).toString();
      return `<a class="chip${type === k ? ' on' : ''}" href="/shop${qs ? `?${qs}` : ''}"${type === k ? ' aria-current="true"' : ''}>${k ? esc(t(TYPE_LABEL[k])) : t('All')}</a>`;
    }).join('')}</p>` : ''}
    ${products.length ? productGrid(products, rate, csrf)
      : `<section class="card solo"><p>${q ? t('No products match your search.') : t('No products yet. Please check back soon.')}</p></section>`}`,

  // The storefront: what a shopper sees first. `user` is a customer or null (admins have their own Home card).
  home: ({ user, fresh, best, categories, types, rate, csrf, accepted, productCount, bundles = [] }) => `
    ${user ? `<section class="card welcome-bar">
        <span class="avatar" aria-hidden="true">${esc(firstChar(user.name || user.email).toUpperCase())}</span>
        <div><h1>${t('Welcome, {name}', { name: esc(user.name) })}</h1>
          <p class="status"><span class="dot" aria-hidden="true"></span>${t('You are logged in')}</p></div>
        <a class="balance-chip" href="/wallet">${t('Balance')}: <strong>${usd(user.balance_cents || 0)}</strong></a>
        <a class="btn ghost small" href="/orders">${t('My orders')}</a>
      </section>`
      : ''}
    <section class="home-hero">
      <div class="home-hero-text">
        <h2 class="home-title">${t('Digital products, delivered fast.')}</h2>
        <p>${t('Game top-ups, gift cards, subscriptions and software. Scan KHQR with any bank app or pay from your balance, and get your code or link right after payment.')}</p>
        <form class="search hero-search" method="get" action="/shop" role="search">
          <input type="search" name="q" placeholder="${esc(t('Search products'))}" aria-label="${esc(t('Search products'))}" maxlength="80">
          <button class="btn">${t('Search')}</button>
        </form>
        <p class="row hero-actions"><a class="btn" href="/shop">${t('Browse the shop')}</a>
          ${user ? '' : `<a class="btn ghost-light" href="/register">${t('Create account')}</a>`}</p>
      </div>
    </section>
    ${categories.length ? `<p class="filters home-cats" role="group" aria-label="${esc(t('Filter by category'))}">${categories.map((c) =>
      `<a class="chip" href="/shop?category=${c.id}">${esc(localName(c))}</a>`).join('')}</p>`
      : types.length > 1 ? `<p class="filters home-cats" role="group" aria-label="${esc(t('Filter by type'))}">${types.map((k) =>
        `<a class="chip" href="/shop?type=${esc(k)}">${esc(t(TYPE_LABEL[k]))}</a>`).join('')}</p>` : ''}
    ${fresh.length ? `<div class="section-head home-head"><h2>${t('New arrivals')}</h2><a href="/shop">${t('View all products')}</a></div>
      ${productGrid(fresh, rate, csrf)}`
      : `<section class="card solo"><p>${t('No products yet. Please check back soon.')}</p></section>`}
    ${best.length ? `<div class="section-head home-head"><h2>${t('Best sellers')}</h2></div>${productGrid(best, rate, csrf)}` : ''}
    ${bundleSection(bundles, csrf, rate)}
    <div class="section-head home-head"><h2>${t('How it works')}</h2></div>
    <ol class="steps">
      <li><span class="step-n">1</span><div><h3>${t('Choose a product')}</h3><p>${t('Pick a game top-up, gift card, subscription or software.')}</p></div></li>
      <li><span class="step-n">2</span><div><h3>${t('Pay in a minute')}</h3><p>${t('Pay with the method you like. We check your payment and mark your order as paid.')}</p></div></li>
      <li><span class="step-n">3</span><div><h3>${t('Get your code or link')}</h3><p>${t('Your code or link appears in your order as soon as it is paid.')}</p></div></li>
    </ol>
    ${accepted.length ? `<p class="accepted"><strong>${t('We accept')}</strong> ${accepted.map((m) => `<span class="tag">${esc(payText(m))}</span>`).join(' ')}</p>` : ''}`,

  product: ({ p, rate, csrf, category = null, reviews = { summary: { count: 0, avg: 0 }, list: [], mine: null, canReview: false }, watching = false, signedIn = false, bundles = [] }) => {
    const n = productNames(p);
    return `
    ${backButton('/shop', t('← All products'), category ? [{ href: `/shop?category=${category.id}`, label: localName(category) }] : [])}
    <section class="pdp">
      <div class="pdp-img${imageOf(p) ? ' has-photo' : ''}">${thumb(p)}</div>
      <div class="card">
        <h1>${esc(n.main)}</h1>
        ${n.other ? `<p class="km" lang="${n.otherLang}">${esc(n.other)}</p>` : ''}
        ${reviews.summary.count ? `<a class="rating-link" href="#reviews">${ratingLine(reviews.summary)}</a>` : ''}
        ${digitalTag(p)}${p.is_digital ? `<p class="muted-sm">${t('Digital product: nothing is shipped. Your code or link is sent to you after payment.')}</p>` : ''}
        ${livePriceLine(p, rate, 'price-line big')}
        ${localDescription(p) ? `<p>${esc(localDescription(p)).replace(/\n/g, '<br>')}</p>` : ''}
        ${stockNote(p)}
        ${p.stock > 0 ? `
        <form method="post" action="/cart/add">
          ${csrfInput(csrf)}<input type="hidden" name="product_id" value="${p.id}">
          <div class="field qty-field"><label for="qty">${t('Quantity')}</label>
            <div class="qty-step" data-qty-step>
              <button type="button" data-step="-1" aria-label="${esc(t('One less'))}">−</button>
              <input id="qty" name="qty" type="number" min="1" max="${Math.min(p.stock, MAX_QTY)}" value="1" inputmode="numeric">
              <button type="button" data-step="1" aria-label="${esc(t('One more'))}">+</button>
            </div></div>
          <div class="buy-row">
            <button class="btn" name="buy" value="now">${t('Buy now')}</button>
            <button class="btn ghost">${t('Add to cart')}</button>
          </div>
        </form>` : `
        <div class="notify-box" id="notify">
          ${watching ? `<p>🔔 ${t('We will tell you as soon as it is back in stock.')}</p>
          <form method="post" action="/shop/${p.id}/watch">${csrfInput(csrf)}<input type="hidden" name="off" value="1"><button class="btn ghost small">${t('Stop telling me')}</button></form>`
          : `<p class="muted-sm">${t('Sold out for now. We can tell you when it is back (in your account, by email and on Telegram if linked).')}</p>
          ${signedIn ? `<form method="post" action="/shop/${p.id}/watch">${csrfInput(csrf)}<button class="btn full">🔔 ${t('Tell me when it is back')}</button></form>`
            : `<a class="btn full" href="/login">🔔 ${t('Log in to get told when it is back')}</a>`}`}
        </div>`}
      </div>
    </section>
    ${bundleSection(bundles, csrf, rate, 'Buy together and save')}
    ${reviewsSection(p, reviews, csrf)}`;
  },

  cart: ({ lines, subtotal, offers = NO_OFFERS, member = null, rate, csrf, suggestions = [] }) => (!lines.length
    ? emptyState({ icon: ICONS.cart, title: t('Your cart is empty.'), text: t('Add a game top-up, gift card, subscription or software and it will wait for you here.'),
      actions: `<a class="btn" href="/shop">${t('Browse products')}</a>`,
      suggestions: suggestions.length ? `<div class="section-head home-head"><h2>${t('You might like')}</h2></div>${productGrid(suggestions, rate, csrf)}` : '' })
    : `<div class="cart-head"><h1>${t('Your cart')}</h1><span class="cart-count">${(() => { const n = lines.reduce((a, l) => a + l.qty, 0); return n === 1 ? t('1 item') : t('{n} items', { n }); })()}</span></div>
    <div class="split">
      <section class="card cart-card">
        <ul class="lines">${lines.map((l) => {
          const max = Math.min(l.product.stock, MAX_QTY);
          const hidden = `${csrfInput(csrf)}<input type="hidden" name="product_id" value="${l.product.id}">`;
          return `
          <li>
            <a class="line-img" href="/shop/${l.product.id}" tabindex="-1" aria-hidden="true">${thumb(l.product)}</a>
            <div class="line-main">
              <a href="/shop/${l.product.id}">${esc(productNames(l.product).main)}</a>
              <div class="muted-sm">${l.product._was ? `<s>${usd(l.product._was)}</s> ` : ''}${price(l.product.price_cents, rate)} ${t('each')}${l.product._was ? ` <span class="sale-tag">${t('Sale')}</span>` : ''}</div>
              <div class="line-actions">
                <form method="post" action="/cart/update" class="qty-step" aria-label="${esc(t('Quantity'))}">
                  ${hidden}
                  <button name="qty" value="${l.qty - 1}" aria-label="${esc(t('One less'))}"${l.qty <= 1 ? ' disabled' : ''}>−</button>
                  <span class="qty-n" aria-live="polite">${l.qty}</span>
                  <button name="qty" value="${l.qty + 1}" aria-label="${esc(t('One more'))}"${l.qty >= max ? ' disabled' : ''}>+</button>
                </form>
                <form method="post" action="/cart/update" class="inline">
                  ${hidden}<input type="hidden" name="qty" value="0">
                  <button class="link line-remove">${t('Remove')}</button>
                </form>
              </div>
              ${l.qty >= max ? `<div class="muted-sm">${t('That is all we have in stock.')}</div>` : ''}
            </div>
            <div class="line-total">${usd(l.total)}<span>≈ ${khr(l.total, rate)}</span></div>
          </li>`;
        }).join('')}</ul>
      </section>
      <aside class="card summary">
        <h2>${t('Summary')}</h2>
        ${summaryRows([[t('Subtotal'), usd(subtotal)], ...offerRows(offers), [t('Delivery'), t('Calculated at checkout')],
          [t('Total'), `<strong>${usd(subtotal - offers.cents)}</strong><span class="sum-khr">≈ ${khr(subtotal - offers.cents, rate)}</span>`, 'total']])}
        ${offers.cents ? `<p class="save-note">🎉 ${t('You save {amount}', { amount: usd(offers.cents) })}</p>` : ''}
        ${memberNote(member)}
        <a class="btn full" href="/checkout">${t('Checkout')}</a>
        ${lines.every((l) => l.product.is_digital) ? `<p class="cart-note">⚡ ${t('Digital items are delivered right after payment.')}</p>` : ''}
        <p class="center-link"><a href="/shop">${t('Continue shopping')}</a></p>
      </aside>
    </div>`),

  checkout: ({ lines, subtotal, rate, csrf, values = {}, errors = [], methods, khqrAuto = false, fees, digital = false, needsAccountId = false, savedIds = [], wallet = null, coupon = { code: '', discount: 0 }, offers = NO_OFFERS }) => { const due = subtotal - offers.cents - coupon.discount; return `
    ${backButton('/cart', t('← Cart'))}
    <h1>${t('Checkout')}</h1>
    <div class="split">
      <section class="card">
        ${errorList(errors)}
        <form method="post" action="/checkout" novalidate>
          ${csrfInput(csrf)}
          <h2>${digital ? t('Your details') : t('Delivery details')}</h2>
          ${field('name', 'Full name', 'text', values.name, 'autocomplete="name" required maxlength="80"')}
          ${field('phone', 'Phone number', 'tel', values.phone, 'autocomplete="tel" required placeholder="012 345 678" inputmode="tel" maxlength="20"')}
          ${digital
            ? field('contact', 'Telegram username or email (we send your order here)', 'text', values.contact, 'required maxlength="100" placeholder="@username or you@gmail.com" autocomplete="off"')
            : `${provinceSelect(values.province)}
          ${textarea('address', 'Address (house, street, commune, district)', values.address, 'required maxlength="300" autocomplete="street-address"')}`}
          ${needsAccountId ? `${field('account_id', 'Game / player ID (and server, if the game has one)', 'text', values.account_id, `required maxlength="100" autocomplete="off"${savedIds.length ? ' list="saved-ids"' : ''}`)}
          ${savedIds.length ? `<datalist id="saved-ids">${savedIds.map((id) => `<option value="${esc(id)}">`).join('')}</datalist>
          <p class="muted-sm saved-ids">${t('Your saved IDs:')} ${savedIds.map((id) => `<button type="button" class="chip-btn small" data-fill="account_id" data-value="${esc(id)}">${esc(id)}</button>`).join(' ')}</p>` : ''}` : ''}
          ${textarea('note', 'Note for the seller (optional)', values.note, 'maxlength="300"')}
          <h2 class="mt">${t('Payment')}</h2>
          <div class="choices" role="radiogroup" aria-label="${esc(t('Payment method'))}">
            ${wallet ? `<label class="choice${wallet.enough ? '' : ' disabled'}"><input type="radio" name="payment" value="wallet"${wallet.enough ? '' : ' disabled'}${values.payment === 'wallet' || (!values.payment && wallet.enough) ? ' checked' : ''}>
              <span class="choice-main"><span class="choice-name">${esc(payText('wallet'))}</span>
                <span class="choice-sub">${t('You have {amount}', { amount: usd(wallet.balance) })} · ${wallet.enough ? `<em class="ok-text">${t('Paid straight away')}</em>` : `<em>${t('Not enough')}</em>`}</span></span>
              ${wallet.enough ? '' : `<a class="btn small choice-btn" href="/wallet${wallet.need > 0 && wallet.need <= 100000 ? `?amount=${(Math.max(1, Math.ceil(wallet.need / 100))).toFixed(2)}&for=cart` : ''}">${t('Top up')}</a>`}</label>` : ''}
            ${methods.map((m, i) => `
            <label class="choice"><input type="radio" name="payment" value="${m}"${(values.payment ? values.payment === m : i === 0 && !(wallet && wallet.enough)) ? ' checked' : ''}>
              <span class="choice-main"><span class="choice-name">${esc(payText(m))}</span>
                <span class="choice-sub">${m === 'khqr' ? (khqrAuto ? `<em class="ok-text">⚡ ${t('Instant: paid and delivered by itself')}</em>` : t('Scan a QR with the exact amount'))
                  : m === 'cod' ? t('Pay when it arrives') : t('Bank transfer, then the shop confirms it')}</span></span></label>`).join('')}
          </div>
          <div class="field coupon-field">
            <label for="coupon">${t('Coupon code (optional)')}</label>
            <div class="add-row">
              <input id="coupon" name="coupon" type="text" value="${esc(values.coupon ?? '')}" maxlength="20" autocomplete="off" autocapitalize="characters" spellcheck="false">
              <button class="btn ghost" name="step" value="apply" formnovalidate>${t('Apply')}</button>
            </div>
            ${coupon.discount ? `<p class="ok-text">${t('Coupon {code} applied: {amount} off.', { code: esc(coupon.code), amount: usd(coupon.discount) })}</p>` : ''}
          </div>
          <div class="pay-total">
            <span>${digital ? t('Total') : t('Subtotal')}<small>${digital ? `≈ ${khr(due, rate)}` : t('Delivery fee added next')}</small></span>
            <strong>${usd(due)}</strong>
          </div>
          <button class="btn full">${digital ? t('Place order · {amount}', { amount: usd(due) }) : t('Place order')}</button>
        </form>
      </section>
      <aside class="card summary">
        <h2>${t('Order summary')}</h2>
        <ul class="mini">${lines.map((l) => `<li><span>${esc(productNames(l.product).main)} × ${l.qty}</span><span>${usd(l.total)}</span></li>`).join('')}</ul>
        ${summaryRows([
          [t('Subtotal'), usd(subtotal)],
          ...offerRows(offers),
          ...(coupon.discount ? [[t('Coupon {code}', { code: esc(coupon.code) }), `<span class="ok-text">−${usd(coupon.discount)}</span>`]] : []),
          [t('Delivery'), digital ? t('Digital: no delivery fee') : `${usd(fees.phnomPenh)} ${esc(t('Phnom Penh'))}<br>${usd(fees.other)} ${t('other provinces')}`],
          ...(digital ? [[t('Total'), `<strong>${usd(due)}</strong>`, 'total']] : []),
        ])}
        <p class="khr-line">${digital ? t('Total') : t('Subtotal')} ≈ ${khr(due, rate)}</p>
        ${digital ? '' : `<p class="muted-sm">${t('The delivery fee is added when you place the order.')}</p>`}
      </aside>
    </div>`; },

  // The review step before money leaves the balance. Nothing has been paid or reserved when this page is shown.
  checkoutConfirm: ({ lines, subtotal, offers = NO_OFFERS, discount = 0, coupon = '', delivery, total, balance, values, digital, rate, csrf, errors = [] }) => {
    const hidden = ['name', 'phone', 'province', 'address', 'contact', 'account_id', 'note', 'payment', 'coupon']
      .map((k) => `<input type="hidden" name="${k}" value="${esc(values[k] ?? '')}">`).join('');
    return `
    ${backButton('/checkout', t('← Back to checkout'))}
    <h1>${t('Confirm your order')}</h1>
    <p class="page-sub">${t('Please check everything. Nothing is paid until you press Confirm and pay.')}</p>
    ${errorList(errors)}
    <div class="split">
      <section class="card">
        <h2>${t('Order summary')}</h2>
        <ul class="mini">${lines.map((l) => `<li><span>${esc(productNames(l.product).main)} × ${l.qty}</span><span>${usd(l.total)}</span></li>`).join('')}</ul>
        ${summaryRows([
          [t('Subtotal'), usd(subtotal)],
          ...offerRows(offers),
          ...(discount ? [[t('Coupon {code}', { code: esc(coupon) }), `<span class="ok-text">−${usd(discount)}</span>`]] : []),
          [t('Delivery'), usd(delivery)],
          [t('Total'), `<strong>${usd(total)}</strong>`, 'total'],
        ])}
        <p class="khr-line">≈ ${khr(total, rate)}</p>
        <h2 class="mt">${digital ? t('Send to') : t('Deliver to')}</h2>
        <p><strong>${esc(values.name)}</strong><br>${esc(values.phone)}${digital ? `<br>${esc(values.contact)}`
          : `<br>${esc(values.address).replace(/\n/g, '<br>')}<br>${esc(t(values.province))}`}</p>
        ${values.account_id ? `<p>${t('Game / player ID: {id}', { id: `<strong>${esc(values.account_id)}</strong>` })}</p>` : ''}
        ${values.note ? `<p class="muted-sm">${t('Note: {note}', { note: esc(values.note) })}</p>` : ''}
      </section>
      <aside class="card summary">
        <h2>${t('Pay from your balance')}</h2>
        ${summaryRows([
          [t('Balance now'), usd(balance)],
          [t('Will be taken'), `<strong>−${usd(total)}</strong>`],
          [t('Balance after'), usd(balance - total), 'total'],
        ])}
        <p class="muted-sm">${t('Your order is paid straight away and your product is delivered.')}</p>
        <form method="post" action="/checkout" class="confirm-form" data-once>
          ${csrfInput(csrf)}${hidden}<input type="hidden" name="expect" value="${total}">
          <button class="btn full" name="step" value="confirm">${t('Confirm and pay {amount}', { amount: usd(total) })}</button>
          <button class="btn ghost full mt-sm" name="step" value="edit" formnovalidate>${t('← Edit order')}</button>
        </form>
      </aside>
    </div>`;
  },

  orders: ({ orders, lines = {}, ready = {}, fresh = new Set(), suggestions = [], rate = 4100, csrf = '', page = 1, pages = 1 }) => (!orders.length
    ? emptyState({ icon: ICONS.orders, title: t('You have no orders yet.'), text: t('When you place an order you can follow it here, and your codes and links will appear here once it is paid.'),
      actions: `<a class="btn" href="/shop">${t('Start shopping')}</a>`,
      suggestions: suggestions.length ? `<div class="section-head home-head"><h2>${t('Popular right now')}</h2></div>${productGrid(suggestions, rate, csrf)}` : '' })
    : `<h1>${t('My orders')}</h1>
    <ul class="order-list">${orders.map((o) => `
      <li${o.status === 'pending' ? '' : ' class="has-again"'}><a class="order-card" href="/orders/${o.id}">
        <div class="order-card-top"><strong>${orderNo(o.id)}</strong>${fresh.has(o.id) ? `<span class="tag auto">${t('New')}</span>` : ''}${badge(o.status)}</div>
        <p class="order-items">${(lines[o.id] || []).map((l) => `${esc(productNames(l).main)} × ${l.qty}`).join(', ')}</p>
        <p class="muted-sm">${esc(when(o.created_at))} · <strong>${usd(o.total_cents)}</strong></p>
        <p class="order-next ${o.status}">${orderNext(o, !!ready[o.id])}</p>
      </a>${o.status === 'pending' ? '' : buyAgain(o.id, csrf, 'small')}</li>`).join('')}</ul>
    ${pager({ page, pages, href: (n) => `/orders?page=${n}` })}`),

  order: ({ o, items, delivered = [], csrf, payInfo, isAdmin, owner, canCancel, deadline = null, proof = null, qr = null }) => `
    ${backButton(isAdmin && !owner ? '/admin/orders' : '/orders', isAdmin && !owner ? t('← All orders') : t('← My orders'))}
    <div class="split">
      <section class="card">
        <div class="order-head"><h1>${t('Order {no}', { no: orderNo(o.id) })}</h1>${badge(o.status)}</div>
        <p class="muted-sm">${t('Placed {when}', { when: esc(when(o.created_at)) })}</p>
        ${o.status === 'cancelled' ? '' : orderSteps(o, delivered.length > 0 || !!o.delivery_info)}
        <p class="order-next ${o.status}">${orderNext(o, delivered.length > 0 || !!o.delivery_info)}</p>
        ${(() => {
          // Waiting to be paid: the payment comes first. A customer's own KHQR order gets the big QR card and no screenshot form
          // (Bakong confirms it); everything else keeps the payment box with the details and the screenshot upload.
          const payNow = o.status === 'pending' && owner && qr && !o.khqr_problem && o.payment_method === 'khqr';
          const payBox = o.status === 'cancelled' ? '' : o.status === 'pending' ? (payNow ? orderPayNow(o, qr, deadline) : `
        <div class="pay-box">
          <h2>${t('Payment: {method}', { method: esc(payText(o.payment_method)) })}</h2>
          ${payInfo}
          ${khqrProblem(o, isAdmin)}
          ${qr && !o.khqr_problem ? khqrBox(o, qr, owner) : ''}
          ${deadline ? `<p class="muted-sm">${isAdmin && !owner
            ? t('Cancels automatically after {when} unless you mark it paid.', { when: esc(when(deadline)) })
            : t('Please pay before {when}. After that the order is cancelled automatically.', { when: esc(when(deadline)) })}</p>` : ''}
          ${['cod', 'wallet'].includes(o.payment_method) || (o.payment_method === 'khqr' && qr && qr.auto && !o.khqr_problem) ? '' : `${proofShot(proof, owner)}${owner ? `
          ${proof ? '' : `<p>${t('Sent the money? Upload a screenshot of your payment so the shop can check it quickly.')}</p>`}
          ${proofForm(`/orders/${o.id}/proof`, csrf, 'proof', !!proof)}` : ''}`}
        </div>`) : `<p class="paid-note">${t('Payment received: {method}.', { method: esc(payText(o.payment_method)) })}</p>${proofShot(proof, owner)}`;
          return `${o.status === 'pending' ? payBox : ''}
        ${deliveryBox({ o, delivered, isAdmin })}
        <ul class="mini big">${items.map((i) => `<li><span>${esc(productNames(i).main)} × ${i.qty}</span><span>${usd(i.unit_price_cents * i.qty)}</span></li>`).join('')}</ul>
        ${summaryRows([
          [t('Subtotal'), usd(o.subtotal_cents)],
          ...(o.bundle_cents ? [[`🎁 ${t('Bundle deal')}`, `−${usd(o.bundle_cents)}`]] : []),
          ...(o.loyalty_cents ? [[`⭐ ${t('{level} member discount', { level: esc(t(o.loyalty_level || 'Member')) })}`, `−${usd(o.loyalty_cents)}`]] : []),
          ...(o.discount_cents ? [[t('Coupon {code}', { code: esc(o.coupon_code || '') }), `−${usd(o.discount_cents)}`]] : []),
          [t('Delivery'), usd(o.delivery_cents)],
          [t('Total'), `<strong>${usd(o.total_cents)}</strong>`, 'total'],
        ])}
        <p class="khr-line">≈ ${khr(o.total_cents, o.khr_rate)}</p>
        ${o.refund_cents ? `<p class="callout ok-text">↩️ ${esc(t('{amount} was given back to the balance.', { amount: usd(o.refund_cents) }))}</p>` : ''}
        ${o.status === 'pending' ? '' : payBox}`;
        })()}
        ${owner && o.status !== 'pending' ? buyAgain(o.id, csrf) : ''}
        ${canCancel ? `<form method="post" action="/orders/${o.id}/cancel" class="mt">${csrfInput(csrf)}
          <button class="btn ghost small">${t('Cancel order')}</button></form>` : ''}
      </section>
      <aside class="card summary">
        <h2>${o.is_digital ? t('Send to') : t('Deliver to')}</h2>
        ${o.is_digital
          ? `<p><strong>${esc(o.ship_name)}</strong><br>${esc(o.ship_phone)}<br>${esc(o.contact)}</p>`
          : `<p><strong>${esc(o.ship_name)}</strong><br>${esc(o.ship_phone)}<br>${esc(o.ship_address).replace(/\n/g, '<br>')}<br>${esc(t(o.ship_province))}</p>`}
        ${o.account_info ? `<p>${t('Game / player ID: {id}', { id: `<strong>${esc(o.account_info)}</strong>` })}</p>` : ''}
        ${o.note ? `<p class="muted-sm">${t('Note: {note}', { note: esc(o.note) })}</p>` : ''}
        ${isAdmin ? `
        <h2 class="mt">${t('Customer')}</h2>
        <p>${esc(o.user_name)}<br>${esc(o.email)}</p>
        ${statusForm(o, csrf)}
        ${o.is_digital ? deliveryForm(o, csrf) : ''}` : ''}
      </aside>
    </div>`,

  adminDashboard: ({ d, rate, chart: chartKey = 'cents' }) => {
    const { period, stats } = d;
    const lang = getLang() === 'km' ? 'km-KH' : 'en-GB';
    const tz = 'Asia/Phnom_Penh';
    const dayLabel = (b, opts) => new Date(b.start + 12 * 3600 * 1000).toLocaleDateString(lang, { timeZone: tz, ...opts });
    const hourOf = (b) => new Date(b.start + 7 * 3600 * 1000).getUTCHours();
    const dateOf = (b) => new Date(b.start + 7 * 3600 * 1000).getUTCDate();
    const bars = period.buckets;
    const total = bars.reduce((n, x) => n + x.cents, 0);
    const top = Math.max(...bars.map((x) => x.cents), 0);
    const barTitle = (b, i) => (period.unit === 'hour' ? `${String(hourOf(b)).padStart(2, '0')}:00` : dayLabel(b, { weekday: 'short', day: 'numeric', month: 'short' }));
    const barName = (b, i) => (period.unit === 'hour' ? (i % 3 === 0 ? String(hourOf(b)).padStart(2, '0') : '')
      : bars.length <= 7 ? dayLabel(b, { weekday: 'short' }) : (i % 5 === 0 || i === bars.length - 1 ? String(dateOf(b)) : ''));
    const lineOf = (o) => o.lines.map((l) => `${esc(productNames(l).main)} ×${l.qty}`).join(', ');
    const more = (shown, count) => (count > shown ? `<p class="muted-sm">${t('and {n} more', { n: count - shown })}</p>` : '');

    return `
    <h1>${t('Dashboard')}</h1>
    <p class="page-sub">${t('A summary of your shop. To make changes, use Orders or Products.')}</p>

    <p class="filters" role="group" aria-label="${esc(t('Period'))}">${Object.keys(RANGE_LABEL).map((k) =>
      `<a class="chip${k === period.key ? ' on' : ''}" href="${k === '7d' ? '/admin' : `/admin?range=${k}`}"${k === period.key ? ' aria-current="true"' : ''}>${t(RANGE_LABEL[k])}</a>`).join('')}</p>

    <div class="stats six">
      <div class="stat"><span class="stat-n">${usd(stats.sales.cents)}</span><span class="stat-l">${t('Sales')}</span>
        <span class="stat-s">≈ ${khr(stats.sales.cents, rate)}</span>${changeHtml(stats.sales.change)}</div>
      <div class="stat"><span class="stat-n">${stats.orders.n}</span><span class="stat-l">${t('Orders')}</span>
        <span class="stat-s">${stats.orders.cancelled ? t('{n} cancelled', { n: stats.orders.cancelled }) : '&nbsp;'}</span>${changeHtml(stats.orders.change)}</div>
      <div class="stat"><span class="stat-n">${usd(stats.average.cents)}</span><span class="stat-l">${t('Average order')}</span>
        <span class="stat-s">&nbsp;</span>${changeHtml(stats.average.change)}</div>
      <div class="stat"><span class="stat-n">${stats.buyers.n}</span><span class="stat-l">${t('Buyers')}</span>
        <span class="stat-s">${t('{new} new · {returning} returning', { new: stats.buyers.fresh, returning: stats.buyers.returning })}</span>
        <span class="stat-s">${stats.buyers.signups === 1 ? t('1 sign-up') : t('{n} sign-ups', { n: stats.buyers.signups })}</span></div>
      <div class="stat"><span class="stat-n">${usd(stats.profit.cents)}</span><span class="stat-l">${t('Net profit')}</span>
        <span class="stat-s">${stats.profit.missing ? (stats.profit.missing === 1 ? t('1 sold product has no cost set') : t('{n} sold products have no cost set', { n: stats.profit.missing })) : '&nbsp;'}</span>${changeHtml(stats.profit.change)}</div>
      <div class="stat"><span class="stat-n">${stats.customers.total}</span><span class="stat-l">${t('Total customers')}</span>
        <span class="stat-s">${stats.customers.suspended ? t('{n} suspended', { n: stats.customers.suspended }) : '&nbsp;'}</span>
        <a class="stat-d flat" href="/admin/customers">${t('View customers')}</a></div>
    </div>
    <p class="muted-sm compare"><span>${t('Arrows compare with the stretch of time just before this one.')}</span>
      <span>${t('All time: {sales} from {n} orders', { sales: usd(stats.allTime.cents), n: stats.allTime.orders })}</span>
      <span>${t('Net profit is what products sold for, minus what they cost you, payment fees and discounts.')}</span></p>

    <div class="section-head"><h2>${t('Needs attention')}</h2></div>
    <div class="cards">
      <section class="card">
        <div class="shop-head"><h2>${t('To send or ship')}</h2><span class="count-pill${d.toSend.count ? ' hot' : ''}">${d.toSend.count}</span></div>
        ${d.toSend.rows.length ? `<ul class="mini">${d.toSend.rows.map((o) => `<li>
          <span><a href="/orders/${o.id}">${orderNo(o.id)}</a> · ${esc(o.ship_name)}
            <div class="muted-sm">${o.action === 'send' ? t('Send the code or link') : t('Ship to {province}', { province: esc(t(o.ship_province)) })} · ${lineOf(o)}${o.account_info ? ` · ${t('Game / player ID: {id}', { id: esc(o.account_info) })}` : ''}</div></span>
          <span class="age ${waitClass(o.waited, 6, 24)}">${ageText(o.waited)}</span></li>`).join('')}</ul>${more(d.toSend.rows.length, d.toSend.count)}
          <p class="muted-sm">${t('Paid, but waiting for you. Time shown is how long since payment.')}</p>
          <p class="attn-actions"><a class="btn ghost small" href="/admin/delivery">${t('View')}</a></p>`
          : `<p class="muted-sm">${t('Nothing is waiting to be sent.')}</p>`}
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Waiting for payment')}</h2><span class="count-pill${d.unpaid.count ? ' hot' : ''}">${d.unpaid.count}</span></div>
        ${d.unpaid.rows.length ? `<ul class="mini">${d.unpaid.rows.map((o) => `<li>
          <span><a href="/orders/${o.id}">${orderNo(o.id)}</a> · ${esc(o.ship_name)}
            <div class="muted-sm">${usd(o.total_cents)} · ${esc(payText(o.payment_method))}${o.held ? ` · ${o.held === 1 ? t('holds 1 item') : t('holds {n} items', { n: o.held })}` : ''}</div></span>
          <span class="age ${waitClass(o.waited, 24, 72)}">${ageText(o.waited)}</span></li>`).join('')}</ul>${more(d.unpaid.rows.length, d.unpaid.count)}
          <p class="attn-actions"><a class="btn ghost small" href="/admin/orders?status=pending">${t('View')}</a></p>
          ${d.unpaid.held ? `<p class="muted-sm">${d.unpaid.held === 1 ? t('1 link or code is held by an unpaid order. Cancel the order if nobody will pay for it, to free it.') : t('{n} links or codes are held by unpaid orders. Cancel orders nobody will pay for to free them.', { n: d.unpaid.held })}</p>` : ''}`
          : `<p class="muted-sm">${t('No unpaid orders.')}</p>`}
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Top-ups to approve')}</h2><span class="count-pill${d.topups.count ? ' hot' : ''}">${d.topups.count}</span></div>
        ${d.topups.rows.length ? `<ul class="mini">${d.topups.rows.map((r) => `<li>
          <span>${esc(r.name)}<div class="muted-sm">${usd(r.amount_cents)} · ${esc(payText(r.method))}</div></span>
          <span class="age ${waitClass(r.waited, 6, 24)}">${ageText(r.waited)}</span></li>`).join('')}</ul>${more(d.topups.rows.length, d.topups.count)}
          <p class="attn-actions"><a class="btn ghost small" href="/admin/payments#topups">${t('View')}</a></p>`
          : `<p class="muted-sm">${t('No top-ups are waiting.')}</p>`}
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Running low')}</h2><span class="count-pill${d.low.count ? ' hot' : ''}">${d.low.count}</span></div>
        ${d.low.rows.length ? `<ul class="mini">${d.low.rows.map((p) => `<li><span>${esc(productNames(p).main)}${p.daysLeft !== null
            ? `<div class="muted-sm">${Math.ceil(p.daysLeft) <= 1 ? t('about 1 day left') : t('about {n} days left', { n: Math.ceil(p.daysLeft) })}</div>` : ''}</span>
          <span><strong class="${p.stock < 1 ? 'zero-txt' : 'low-txt'}">${p.stock < 1 ? t('Out of stock') : p.stock}</strong></span></li>`).join('')}</ul>${more(d.low.rows.length, d.low.count)}
          <p class="muted-sm">${t('Add stock to these in the Products menu.')}</p>`
          : `<p class="muted-sm">${t('Nothing is running low.')}</p>`}
      </section>
    </div>

    <div class="split even">
      <section class="card">
        ${(() => {
          // Two views of the same bars: Sales and Net profit. A plain radio switch (works without JavaScript).
          const chart = (key, label) => {
            const val = (b) => Math.max(0, b[key] || 0);
            const sum = bars.reduce((n, b) => n + (b[key] || 0), 0);
            const hi = Math.max(...bars.map(val), 0);
            return `<div class="chart-view chart-${key}">
              <div class="shop-head"><h2>${label}</h2><strong>${usd(sum)}</strong></div>
              <div class="chart${bars.length > 8 ? ' dense' : ''}" role="img" aria-label="${esc(label)}: ${usd(sum)}">
              ${bars.map((b, i) => `<div class="bar-col" title="${esc(barTitle(b, i))}: ${usd(b[key] || 0)}">
                <span class="bar-val">${bars.length <= 8 && b[key] ? usd(b[key]).replace(/\.00$/, '') : ''}</span>
                <div class="bar${val(b) ? '' : ' empty'}" style="height:${val(b) ? Math.max(6, Math.round((val(b) / hi) * 100)) : 2}%"></div>
                <span class="bar-day">${esc(barName(b, i))}</span></div>`).join('')}
              </div></div>`;
          };
          // Sales or Net profit: two links, so the Dashboard stays a page with no forms.
          const href = (c) => `/admin?${period.key === '7d' ? '' : `range=${period.key}&`}chart=${c}`.replace(/[?&]chart=cents$/, '').replace(/\?$/, '');
          return `<p class="chart-tabs" role="group" aria-label="${esc(t('Chart'))}">
            <a class="chart-tab${chartKey === 'cents' ? ' on' : ''}" href="${href('cents') || '/admin'}"${chartKey === 'cents' ? ' aria-current="true"' : ''}>${t('Sales')}</a>
            <a class="chart-tab${chartKey === 'profit' ? ' on' : ''}" href="${href('profit')}"${chartKey === 'profit' ? ' aria-current="true"' : ''}>${t('Net profit')}</a></p>
            ${chartKey === 'profit' ? chart('profit', t('Net profit over time')) : chart('cents', t('Sales over time'))}`;
        })()}
        <p class="muted-sm">${t('By the day the order was placed. Counts orders that are paid, shipped or delivered.')}</p>
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Sales by payment method')}</h2></div>
        ${d.byMethod.length ? meters(d.byMethod.map((m) => [esc(payText(m.method)), m.cents, m.orders === 1 ? t('1 order') : t('{n} orders', { n: m.orders })]))
          : `<p class="muted-sm">${t('No sales in this period.')}</p>`}
        <p class="muted-sm">${t('Handy for checking your ABA, Wing and ACLEDA accounts.')}</p>
      </section>
    </div>

    <div class="split even">
      <section class="card">
        <div class="shop-head"><h2>${t('Best sellers')}</h2></div>
        ${d.bestSellers.length ? `<ol class="rank">${d.bestSellers.map((r) => `<li><span>${esc(productNames(r).main)}</span>
          <span><strong>${t('{n} sold', { n: r.units })}</strong> <span class="muted-sm">${usd(r.cents)}</span></span></li>`).join('')}</ol>`
          : `<p class="muted-sm">${t('No sales in this period.')}</p>`}
        <h3>${t('Not selling (no sale in 30 days)')}</h3>
        ${d.slow.rows.length ? `<ul class="mini">${d.slow.rows.map((p) => `<li><span>${esc(productNames(p).main)}</span><span class="muted-sm">${p.stock} ${t('in stock')}</span></li>`).join('')}</ul>${more(d.slow.rows.length, d.slow.count)}
          <p class="muted-sm">${t('On sale for over 30 days without a sale: maybe lower the price, or hide it.')}</p>`
          : `<p class="muted-sm">${t('Everything on sale has sold in the last 30 days.')}</p>`}
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Sales by category')}</h2></div>
        ${d.byCategorySales.length ? meters(d.byCategorySales.map((c) => [c.id ? esc(localName(c)) : `<span class="muted-sm">${t('No category')}</span>`, c.cents, t('{n} sold', { n: c.units })]))
          : `<p class="muted-sm">${t('No sales in this period.')}</p>`}
      </section>
    </div>

    <div class="split even">
      <section class="card">
        <div class="shop-head"><h2>${t('Recent orders')}</h2><a href="/admin/orders">${t('View all orders')}</a></div>
        ${d.recent.length ? `<div class="table-wrap"><table>
          <thead><tr><th>${t('Order')}</th><th>${t('Customer')}</th><th>${t('Total')}</th><th>${t('Status')}</th></tr></thead>
          <tbody>${d.recent.map((o) => `<tr><td><a href="/orders/${o.id}">${orderNo(o.id)}</a></td>
            <td>${esc(o.ship_name)}</td><td>${usd(o.total_cents)}</td><td>${badge(o.status)}</td></tr>`).join('')}</tbody>
        </table></div>` : `<p class="muted-sm">${t('No orders yet.')}</p>`}
      </section>

      <section class="card">
        <div class="shop-head"><h2>${t('Recent stock changes')}</h2></div>
        ${d.changes.length ? `<ul class="mini">${d.changes.map((c) => `<li>
          <span>${esc(productNames(c).main)}: <strong>${c.old_stock} → ${c.new_stock}</strong>
            <span class="muted-sm">· ${esc(c.email)}</span></span><span class="muted-sm">${esc(when(c.created_at))}</span></li>`).join('')}</ul>`
          : `<p class="muted-sm">${t('No stock changes yet.')}</p>`}
      </section>
    </div>

    <section class="card" id="stock-overview">
      <div class="shop-head"><h2>${t('Stock overview')}</h2></div>
      <div class="overview">
        <div><strong>${d.overview.total}</strong><span>${t('Products on sale')}</span></div>
        <div><strong>${d.overview.ok}</strong><span>${t('Well stocked')}</span></div>
        <div><strong class="low-txt">${d.overview.low}</strong><span>${t('Running low')}</span></div>
        <div><strong class="zero-txt">${d.overview.out}</strong><span>${t('Out of stock')}</span></div>
      </div>
      ${d.byCategoryStock.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Category')}</th><th>${t('Products')}</th><th>${t('Items in stock')}</th><th>${t('Low or out')}</th></tr></thead>
        <tbody>${d.byCategoryStock.map((c) => `<tr><td>${c.id ? esc(localName(c)) : `<span class="muted-sm">${t('No category')}</span>`}</td>
          <td>${c.products}</td><td>${c.units}</td><td>${c.attention ? `<strong class="low-txt">${c.attention}</strong>` : '0'}</td></tr>`).join('')}</tbody>
      </table></div>` : `<p class="muted-sm">${t('No products yet.')}</p>`}
    </section>`;
  },

  adminOrders: ({ orders, filter, withProof = new Set(), filters = {}, total = orders.length, page = 1, pages = 1, qs = () => '' }) => {
    const searching = !!(filters.q || filters.from || filters.to);
    const link = (extra) => { const x = qs(extra); return `/admin/orders${x ? `?${x}` : ''}`; };
    return `
    <div class="shop-head"><h1>${t('Orders')}</h1>
      <div class="head-actions">${total ? `<a class="btn ghost small" href="/admin/orders/export.csv${qs({ page: 1 }) ? `?${qs({ page: 1 })}` : ''}" download>${t('Download CSV')}</a>` : ''}</div></div>
    <p class="page-sub">${t('Look after customer orders: payment, delivery and status.')}</p>
    <form method="get" action="/admin/orders" class="order-search" role="search">
      ${filter ? `<input type="hidden" name="status" value="${esc(filter)}">` : ''}
      <div class="field grow"><label for="oq">${t('Search')}</label>
        <input id="oq" name="q" type="search" value="${esc(filters.q || '')}" maxlength="80" placeholder="${esc(t('Order number, name, phone, email or coupon'))}" autocomplete="off"></div>
      <div class="field"><label for="ofrom">${t('From')}</label><input id="ofrom" name="from" type="date" value="${esc(filters.from || '')}"></div>
      <div class="field"><label for="oto">${t('To')}</label><input id="oto" name="to" type="date" value="${esc(filters.to || '')}"></div>
      <button class="btn">${t('Search')}</button>
      ${searching ? `<a class="btn ghost" href="/admin/orders${filter ? `?status=${esc(filter)}` : ''}">${t('Clear')}</a>` : ''}
    </form>
    <p class="filters">${['', ...STATUSES].map((s) =>
      `<a class="chip${filter === s ? ' on' : ''}" href="${esc(link({ status: s, page: 1 }))}">${s ? esc(statusText(s)) : t('All')}</a>`).join('')}</p>
    ${orders.length ? `<p class="muted-sm">${t('Showing {from}–{to} of {n} orders', { from: (page - 1) * 50 + 1, to: (page - 1) * 50 + orders.length, n: total })}</p>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Order')}</th><th>${t('Date')}</th><th>${t('Customer')}</th><th>${t('Province')}</th><th>${t('Total')}</th><th>${t('Payment')}</th><th>${t('Status')}</th></tr></thead>
      <tbody>${orders.map((o) => `<tr>
        <td><a href="/orders/${o.id}">${orderNo(o.id)}</a>${o.coupon_code ? `<div class="muted-sm">🏷 ${esc(o.coupon_code)}</div>` : ''}</td><td>${esc(when(o.created_at))}</td>
        <td>${esc(o.ship_name)}<div class="muted-sm">${esc(o.ship_phone)}</div></td><td>${o.is_digital ? esc(t('Digital')) : esc(t(o.ship_province))}</td>
        <td>${usd(o.total_cents)}</td><td>${esc(payText(o.payment_method))}</td>
        <td>${badge(o.status)}${withProof.has(o.id) ? ` <span class="tag auto">📎 ${t('Screenshot')}</span>` : ''}</td></tr>`).join('')}</tbody>
    </table></div></div>
    ${pages > 1 ? `<nav class="pager" aria-label="${esc(t('Pages'))}">
      ${page > 1 ? `<a class="btn ghost small" href="${esc(link({ page: page - 1 }))}">${t('← Newer')}</a>` : '<span></span>'}
      <span class="muted-sm">${t('Page {n} of {total}', { n: page, total: pages })}</span>
      ${page < pages ? `<a class="btn ghost small" href="${esc(link({ page: page + 1 }))}">${t('Older →')}</a>` : '<span></span>'}
    </nav>` : ''}` : `<section class="card solo"><p>${searching ? t('No orders match your search.') : t('No orders.')}</p></section>`}`;
  },

  adminProducts: ({ products, rate, filters = {}, filtersActive = false, categories = [], total = products.length }) => `
    <div class="shop-head"><h1>${t('Products')}</h1>
      <div class="head-actions"><a class="btn ghost small" href="/admin/categories">${t('Categories')}</a>
        ${total ? `<a class="btn ghost small" href="/admin/products/quick-edit">✎ ${t('Quick edit')}</a>` : ''}
        <a class="btn small" href="/admin/products/new">${t('Add product')}</a></div></div>
    <p class="page-sub">${t('Add and edit products, add stock, and manage categories.')}</p>
    ${total ? productFilterBar({ filters, categories, shown: products.length, total, active: filtersActive }) : ''}
    ${products.length ? `<div class="card"><div class="table-wrap"><table class="prod-table">
      <thead><tr><th>${t('Product')}</th><th>${t('Category')}</th><th>${t('Price')}</th><th>${t('Stock')}</th><th>${t('Status')}</th><th></th></tr></thead>
      <tbody>${products.map((p) => `<tr>
        <td><div class="prod-cell"><span class="prod-thumb">${thumb(p)}</span><div>${esc(p.name)} ${digitalTag(p)}${p.delivery_mode === 'items' ? ` <span class="tag auto">${t('Auto delivery')}</span>` : ''}${p.name_km && p.name_km.trim().toLowerCase() !== p.name.trim().toLowerCase() ? `<div class="muted-sm" lang="km">${esc(p.name_km)}</div>` : ''}</div></div></td>
        <td>${p.category_name ? esc(localName({ name: p.category_name, name_km: p.category_name_km })) : '<span class="muted-sm">—</span>'}</td>
        <td>${usd(p.price_cents)}<div class="muted-sm">${khr(p.price_cents, rate)}</div></td>
        <td data-label="${esc(t('Stock'))}"><span class="${p.stock < 1 ? 'zero-txt' : p.stock <= 5 ? 'low-txt' : ''}"><strong>${p.stock}</strong></span></td>
        <td>${p.active ? `<span class="badge paid">${t('Visible')}</span>` : `<span class="badge cancelled">${t('Hidden')}</span>`}</td>
        <td class="nowrap row-actions"><a class="btn ghost small" href="/admin/products/${p.id}/edit">${t('Edit')}</a> <a class="btn ghost small add-stock-link" href="${stockPage(p)}">${t('Add stock')}</a></td></tr>`).join('')}</tbody>
    </table></div></div>` : total ? `<section class="card solo"><p>${t('No products match your filters.')}</p>
      <p><a class="btn ghost" href="/admin/products">${t('Clear filters')}</a></p></section>`
      : `<section class="card solo"><p>${t('No products yet.')}</p></section>`}`,

  // Every product on one page: photo, price, your cost, profit and stock, saved together.
  adminQuickEdit: ({ products, values, errors = {}, rate, csrf }) => {
    const live = products.filter((p) => p.active);
    const count = (fn) => live.filter(fn).length;
    const missing = [
      [count((p) => !imageOf(p)), t('without a photo')],
      [count((p) => p.cost_cents === null), t('without your cost')],
      [count((p) => p.stock < 1), t('out of stock')],
    ].filter(([n]) => n);
    const profitCell = (v) => {
      const price = Number(v.price); const cost = v.cost === '' ? NaN : Number(v.cost);
      if (!Number.isFinite(price) || !Number.isFinite(cost)) return '—';
      const cents = Math.round(price * 100) - Math.round(cost * 100);
      return `<span class="${cents < 0 ? 'zero-txt' : ''}">${usd(cents)}</span>${price > 0 ? `<div class="muted-sm">${Math.round((cents / Math.round(price * 100)) * 100)}%</div>` : ''}`;
    };
    const failed = Object.keys(errors).length;
    return `
    ${backButton('/admin/products', t('← Products'))}
    <div class="shop-head"><h1>${t('Quick edit')}</h1></div>
    <p class="page-sub">${t('Change photos, prices, your costs and stock for every product here, then press Save all once.')}</p>
    <p class="photo-size">📐 ${t('Best size: 1200 × 900 pixels (landscape, 4:3). Keep the logo or text in the middle: the edges can be cut on phones and in the cart.')}</p>
    ${failed ? `<div class="flash error" role="alert"><p>${t('Nothing was saved. Please fix the rows marked in red. If you chose photos, choose them again.')}</p></div>` : ''}
    ${missing.length ? `<p class="qe-todo">${t('To do:')} ${missing.map(([n, label]) => `<span class="chip">${n} ${esc(label)}</span>`).join(' ')}</p>`
      : live.length ? `<p class="qe-todo">✓ ${t('Every product on sale has a photo, a cost and stock.')}</p>` : ''}
    <form method="post" action="/admin/products/quick-edit" enctype="multipart/form-data" class="qe-form">
      ${csrfInput(csrf)}
      <div class="card"><div class="table-wrap"><table class="qe-table">
        <thead><tr><th>${t('Photo')}</th><th>${t('Product')}</th><th>${t('Price')} ($)</th><th>${t('Your cost')} ($)</th><th>${t('Profit')}</th><th>${t('Stock')}</th></tr></thead>
        <tbody>${products.map((p) => {
          const v = values[p.id] || {}; const errs = errors[p.id] || [];
          const id = p.id;
          return `<tr class="${errs.length ? 'qe-bad' : ''}${p.active ? '' : ' qe-hidden'}" data-qe>
          <td class="qe-photo"><span class="qe-thumb">${thumb(p)}</span>
            <label class="btn ghost small"><span data-qe-pick data-done="${esc(t('✓ New photo'))}">${imageOf(p) ? t('Change') : t('Add photo')}</span>
              <input type="file" name="photo_${id}" accept="image/jpeg,image/png,image/webp" class="sr-only" data-shrink data-shrink-name="photo.jpg"></label></td>
          <td class="qe-name"><a href="/admin/products/${id}/edit">${esc(p.name)}</a>${p.active ? '' : ` <span class="badge cancelled">${t('Hidden')}</span>`}
            ${errs.length ? `<ul class="qe-errs">${errs.map((e) => `<li>${esc(e)}</li>`).join('')}</ul>` : ''}</td>
          <td data-label="${esc(t('Price'))} ($)"><input name="price_${id}" value="${esc(v.price)}" inputmode="decimal" maxlength="12" required aria-label="${esc(t('Price'))}" data-qe-price>
            <div class="muted-sm">${Number.isFinite(Number(v.price)) ? khr(Math.round(Number(v.price) * 100), rate) : ''}</div></td>
          <td data-label="${esc(t('Your cost'))} ($)"><input name="cost_${id}" value="${esc(v.cost)}" inputmode="decimal" maxlength="12" placeholder="—" aria-label="${esc(t('Your cost'))}" data-qe-cost></td>
          <td data-label="${esc(t('Profit'))}"><span data-qe-profit>${profitCell(v)}</span></td>
          <td data-label="${esc(t('Stock'))}">${p.delivery_mode === 'items'
            ? `<strong class="${p.stock < 1 ? 'zero-txt' : p.stock <= 5 ? 'low-txt' : ''}">${p.stock}</strong><div><a class="muted-sm" href="/admin/products/${id}/items">${t('Add codes')}</a></div>`
            : `<input type="hidden" name="was_${id}" value="${p.stock}"><input name="stock_${id}" value="${esc(v.stock)}" inputmode="numeric" maxlength="6" class="qe-stock${p.stock < 1 ? ' zero' : ''}" aria-label="${esc(t('Stock'))}">`}</td>
        </tr>`;
        }).join('')}</tbody>
      </table></div></div>
      <div class="qe-save"><span class="muted-sm">${t('Profit is price minus your cost, before payment fees. Up to {n} photos per save.', { n: QUICK_MAX_FILES })}</span>
        <button class="btn">${t('Save all')}</button></div>
    </form>`;
  },

  adminAddStock: ({ p, csrf }) => {
    const n = productNames(p);
    return `
    ${backButton('/admin/products', t('← Products'))}
    <h1>${t('Stock for {name}', { name: esc(n.main) })}</h1>
    <div class="stats">
      <div class="stat"><span class="stat-n">${p.stock}</span><span class="stat-l">${t('In stock now')}</span></div>
    </div>
    <section class="card inv-card">
      <h2>${t('Add stock')}</h2>
      <form method="post" action="/admin/products/${p.id}/add-stock" class="add-stock-form">
        ${csrfInput(csrf)}
        <label for="quantity">${t('How many do you want to add?')}</label>
        <div class="add-row">
          <input id="quantity" name="quantity" type="number" min="1" max="999999" value="1" required inputmode="numeric">
          <button class="btn">${t('Add to stock')}</button>
        </div>
      </form>
      <p class="muted-sm">${t('This is added to the stock you have now.')}</p>
    </section>
    <section class="card inv-card">
      <h2>${t('Correct the stock')}</h2>
      <p class="muted-sm">${t('If the number is wrong (a miscount, a damaged item), set the exact stock here.')}</p>
      <form method="post" action="/admin/products/${p.id}/stock" class="add-stock-form">
        ${csrfInput(csrf)}<input type="hidden" name="was" value="${p.stock}">
        <label for="exact">${t('Exact stock')}</label>
        <div class="add-row">
          <input id="exact" name="stock" type="number" min="0" max="999999" value="${p.stock}" required inputmode="numeric">
          <button class="btn ghost">${t('Save')}</button>
        </div>
      </form>
    </section>
    ${p.is_digital ? `<section class="card inv-card">
      <h2>${t('Does each customer need their own link, code or login?')}</h2>
      <p class="muted-sm">${t('Switch this product to a list. You paste the links or codes (one per line), and each paying customer then gets their own automatically.')}</p>
      <form method="post" action="/admin/products/${p.id}/use-list">${csrfInput(csrf)}
        <button class="btn ghost">${t('Use a list of links or codes')}</button></form>
    </section>` : ''}`;
  },

  adminCategories: ({ categories, csrf, values = {}, errors = [] }) => `
    ${backButton('/admin/products', t('← Products'))}
    <h1>${t('Categories')}</h1>
    <section class="card inv-card">
      <h2>${t('Add category')}</h2>
      ${errorList(errors)}
      <form method="post" action="/admin/categories" novalidate>
        ${csrfInput(csrf)}
        ${field('name', 'Category name', 'text', values.name, 'required maxlength="60"')}
        ${field('name_km', 'Khmer name (optional)', 'text', values.name_km, 'maxlength="60" lang="km"')}
        <button class="btn mt-sm">${t('Add category')}</button>
      </form>
    </section>
    <section class="card inv-card">
      ${categories.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Category')}</th><th>${t('Products')}</th><th></th></tr></thead>
        <tbody>${categories.map((c) => `<tr>
          <td>${esc(c.name)}${c.name_km ? `<div class="muted-sm" lang="km">${esc(c.name_km)}</div>` : ''}</td>
          <td>${c.n}</td><td class="nowrap"><a href="/admin/categories/${c.id}/edit">${t('Edit')}</a></td></tr>`).join('')}</tbody>
      </table></div>` : `<p class="muted-sm">${t('No categories yet.')}</p>`}
    </section>`,

  adminCategoryForm: ({ c, csrf, values = {}, errors = [], count = 0 }) => `
    ${backButton('/admin/categories', t('← Categories'))}
    <section class="card solo wide">
      <h1>${t('Edit category')}</h1>
      ${errorList(errors)}
      <form method="post" action="/admin/categories/${c.id}" novalidate>
        ${csrfInput(csrf)}
        ${field('name', 'Category name', 'text', values.name, 'required maxlength="60"')}
        ${field('name_km', 'Khmer name (optional)', 'text', values.name_km, 'maxlength="60" lang="km"')}
        <button class="btn full">${t('Save changes')}</button>
      </form>
    </section>
    <section class="card solo wide inv-card">
      <h2>${t('Delete category')}</h2>
      <p class="muted-sm">${t('{n} products are in this category. They are kept; they just will not have a category.', { n: count })}</p>
      <form method="post" action="/admin/categories/${c.id}/delete">${csrfInput(csrf)}
        <button class="btn ghost">${t('Delete this category')}</button></form>
    </section>`,

  adminProductForm: ({ csrf, values = {}, errors = [], id, categories = [], photo = '' }) => `
    ${backButton('/admin/products', t('← Products'))}
    <section class="card solo wide">
      <h1>${id ? t('Edit product') : t('Add product')}</h1>
      ${errorList(errors)}
      <form method="post" action="${id ? `/admin/products/${id}` : '/admin/products'}" enctype="multipart/form-data" novalidate>
        ${csrfInput(csrf)}
        ${field('name', 'Name', 'text', values.name, 'required maxlength="120"')}
        ${field('name_km', 'Khmer name (optional)', 'text', values.name_km, 'maxlength="120" lang="km"')}
        <div class="field">
          <label for="category_id">${t('Category')}</label>
          <select id="category_id" name="category_id">
            <option value="">${t('No category')}</option>
            ${categories.map((c) => `<option value="${c.id}"${String(c.id) === String(values.category_id ?? '') ? ' selected' : ''}>${esc(localName(c))}</option>`).join('')}
          </select>
          <p class="muted-sm">${t('Shoppers use categories to browse.')}${categories.length ? '' : ` <a href="/admin/categories">${t('Create your first category')}</a>`}</p>
        </div>
        <div class="field">
          <label for="type">${t('Product type')}</label>
          <select id="type" name="type">${PRODUCT_TYPES.map((k) => `<option value="${k}"${k === (values.type || 'physical') ? ' selected' : ''}>${esc(t(TYPE_FORM_LABEL[k]))}</option>`).join('')}</select>
          <p class="muted-sm">${t("Digital types are not shipped: customers give no address and pay no delivery fee. Game top-ups also ask for the player's ID.")}</p>
        </div>
        <div class="field" id="delivery-field">
          <label for="delivery">${t('How do you deliver it?')}</label>
          <select id="delivery" name="delivery">
            <option value="manual"${values.delivery === 'items' ? '' : ' selected'}>${t('I send it myself after payment (stock is a number)')}</option>
            <option value="items"${values.delivery === 'items' ? ' selected' : ''}>${t('Automatically from my list of links or codes (stock = items in the list)')}</option>
          </select>
          <p class="muted-sm">${t('For digital types only. After saving, you add the links or codes (one per line). Each customer who pays gets their own, and you never type it again.')}</p>
        </div>
        ${textarea('description', 'Description', values.description, 'maxlength="1000"')}
        ${textarea('description_km', 'Description in Khmer (optional)', values.description_km, 'maxlength="1000" lang="km"')}
        <p class="muted-sm">${t('Shown to customers who use the shop in Khmer. Leave it empty to show the English one.')}</p>
        ${field('price', 'Price in US dollars', 'text', values.price, 'required inputmode="decimal" placeholder="12.50"')}
        ${field('cost', 'Your cost per item in US dollars (optional)', 'text', values.cost, 'inputmode="decimal" placeholder="8.00" maxlength="9"')}
        <p class="muted-sm">${t('Used to work out your net profit. Only you see it.')}</p>
        ${id
          ? `<div class="field"><span class="lbl">${t('Stock')}</span>
              <p class="readonly"><strong>${esc(values.stock ?? 0)}</strong>${values.delivery === 'items' ? ` ${t('items')}` : ''} · <a href="${stockPage({ id, delivery_mode: values.delivery })}">${t('Add stock')}</a></p></div>`
          : `<div id="stock-number">${field('stock', 'Stock (how many you have)', 'number', values.stock ?? 0, 'required min="0" max="999999" inputmode="numeric"')}
             <p class="muted-sm">${t('Ignored when delivery is automatic: stock is then the number of items you add to the list.')}</p></div>
             <div class="field" id="stock-list">
               <label for="items">${t('Add stock now: one link or code per line (automatic delivery only)')}</label>
               <textarea id="items" name="items" rows="4" spellcheck="false" autocomplete="off" placeholder="www.example.com/link-1&#10;www.example.com/link-2">${esc(values.items ?? '')}</textarea>
               <p class="muted-sm">${t('Optional. You can add more any time with Add stock.')}</p>
             </div>`}
        <div class="field">
          <label for="photo">${photo ? t('Change the photo') : t('Product photo (optional)')}</label>
          ${photo ? `<div class="photo-now"><img src="${esc(photo)}" alt="">
            <label class="check"><input type="checkbox" name="remove_photo" value="1"> ${t('Remove this photo')}</label></div>` : ''}
          <input id="photo" name="photo" type="file" accept="image/jpeg,image/png,image/webp" data-shrink data-shrink-name="photo.jpg">
          <p class="photo-size">📐 ${t('Best size: 1200 × 900 pixels (landscape, 4:3). Keep the logo or text in the middle: the edges can be cut on phones and in the cart.')}</p>
          <p class="muted-sm">${t('JPG, PNG or WebP, up to 5 MB. Big phone photos are made smaller for you.')}</p>
        </div>
        ${field('image_url', 'Or an image link (optional, must start with https://)', 'url', values.image_url, 'maxlength="500"')}
        <label class="check"><input type="checkbox" name="active" value="1"${values.active === false ? '' : ' checked'}> ${t('Show in the shop')}</label>
        <button class="btn full">${id ? t('Save changes') : t('Add product')}</button>
      </form>
    </section>`,
};

// Small pieces the other admin pages (adminViews.js) reuse.
const dateOnly = (ms) => new Date(ms).toLocaleDateString(getLang() === 'km' ? 'km-KH-u-nu-latn' : 'en-GB',
  { timeZone: 'Asia/Phnom_Penh', dateStyle: 'medium' });
const helpers = { when, dateOnly, badge, csrfInput, payText, statusText, ageText, waitClass, orderNo, changeHtml, textarea, provinceSelect, firstChar, emptyState, meters };

module.exports = { shopViews, orderNo, MAX_QTY, helpers };
