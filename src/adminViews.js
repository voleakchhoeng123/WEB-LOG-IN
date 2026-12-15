// HTML for the admin pages reached from the bottom menu: More, Customers, Inventory, Payments,
// Transactions, Delivery, Activity, and a product's list of links / codes. Every value goes through esc().
const { esc, errorList, field, backButton, qrBox, pager } = require('./views');
const { t, productNames, localName } = require('./i18n');
const { usd } = require('./money');
const { PAYMENT_ORDER, PAYMENT_LABEL, RANGE_LABEL, STATUS_LABEL } = require('./shopData');
const { ACTION_LABEL, GROUPS } = require('./activity');
const { helpers: h } = require('./shopViews');
const { ledgerTable, badgeFor, bonusOf } = require('./accountViews');
const { roleLabel: roleLabelOf } = require('./staff');

const { when, dateOnly, badge, csrfInput, payText, ageText, waitClass, orderNo } = h;
const LOW = 5;

// ---------- small pieces ----------
// A secret (link, code, login) is shown as dots with its first and last letters; "Show" reveals it. Plain visual
// masking for shoulder-surfing: only signed-in admins ever receive these pages.
function mask(v) {
  const s = String(v);
  const host = /^(https?:\/\/[^/\s]+)/i.exec(s);
  if (host) return `${host[1]}/••••`;
  return s.length <= 6 ? `${s.slice(0, 1)}••••` : `${s.slice(0, 3)}••••${s.slice(-2)}`;
}
const secret = (v) => `<span class="secret"><span class="acct masked">${esc(mask(v))}</span><span class="acct clear" hidden>${esc(v)}</span>
  <button type="button" class="link" data-reveal data-show="${esc(t('Show'))}" data-hide="${esc(t('Hide'))}">${t('Show')}</button></span>`;

const crumb = (href, label, more = []) => backButton(href, label, more); // every sub-page opens with a back button
const statCard = (n, label, note = '') => `<div class="stat"><span class="stat-n">${n}</span><span class="stat-l">${label}</span>${note ? `<span class="stat-s">${note}</span>` : ''}</div>`;
const emptyCard = (text) => `<section class="card solo"><p>${esc(text)}</p></section>`; // text arrives already translated
const chips = (items, current, hrefOf) => `<p class="filters">${items.map(([key, label]) =>
  `<a class="chip${key === current ? ' on' : ''}" href="${hrefOf(key)}"${key === current ? ' aria-current="true"' : ''}>${esc(label)}</a>`).join('')}</p>`;

// Short labels for how many are in stock of a product, used by the Inventory table.
function stockBadge(available) {
  if (available < 1) return `<span class="badge cancelled">${t('Out of stock')}</span>`;
  if (available <= LOW) return `<span class="badge pending">${t('Low')}</span>`;
  return `<span class="badge paid">${t('In stock')}</span>`;
}

// A QR for $0.01 (or 100៛) the owner pays to their own account, to see that Bakong confirms payments.
function khqrTestBox(khqr, csrf) {
  const test = khqr.test;
  const amount = khqr.currency === 'KHR' ? '100៛' : '$0.01';
  return `<div class="khqr-test" id="khqr-test">
    <h3>${t('Test payment')}</h3>
    <p class="muted-sm">${esc(t('Make a QR for {amount}, pay it with your own bank app, then press Check payment. It shows whether Bakong sees the payment, so you know orders will be confirmed by themselves. The money goes to your own account.', { amount }))}</p>
    ${test?.paidAt ? `<p class="callout ok-text">✅ ${esc(t('Bakong confirmed the test payment on {when}.', { when: when(test.paidAt) }))}</p>`
      : test ? `${qrBox({ cents: 1, riel: test.riel, svg: test.svg, expires: test.expires, auto: false, poll: '', showUsd: false,
        scanText: t('Pay it with your bank app, then press Check payment.') })}
      <form method="post" action="/admin/payments/khqr/test/check">${csrfInput(csrf)}<button class="btn">${t('Check payment')}</button></form>` : ''}
    <form method="post" action="/admin/payments/khqr/test">${csrfInput(csrf)}<button class="btn ghost">${test ? t('Make a new test QR') : t('Make a test QR')}</button></form>
    ${khqr.auto ? '' : `<p class="muted-sm">${t('Without a Bakong token the shop cannot check it yet, but you can already scan it to see that your bank app reads the QR.')}</p>`}
  </div>`;
}

const adminViews = {
  // ---------- Reviews: what customers wrote, and Hide / Show ----------
  reviews: ({ reviews, page = 1, pages = 1, csrf }) => `
    ${crumb('/admin/products', t('← Products'))}
    <h1>${t('Reviews')}</h1>
    <p class="page-sub">${t('Stars and comments from customers who bought the product. Hide a review to take it off the shop.')}</p>
    <section class="card inv-card">
      ${reviews.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Date')}</th><th>${t('Product')}</th><th>${t('Customer')}</th><th>${t('Stars')}</th><th>${t('Comment')}</th><th></th></tr></thead>
        <tbody>${reviews.map((r) => `<tr${r.hidden_at ? ' class="row-off"' : ''}>
          <td class="nowrap">${esc(when(r.updated_at))}</td>
          <td><a href="/shop/${r.product_id}#reviews">${esc(productNames({ name: r.product_name, name_km: r.product_name_km }).main)}</a></td>
          <td>${esc(r.name)}<div class="muted-sm">${esc(r.email)}</div></td>
          <td class="nowrap"><span class="stars">${'★'.repeat(r.rating)}<span class="stars-off">${'★'.repeat(5 - r.rating)}</span></span></td>
          <td>${r.body ? esc(r.body) : '<span class="muted-sm">—</span>'}${r.hidden_at ? ` <span class="tag">${t('Hidden')}</span>` : ''}</td>
          <td><form method="post" action="/admin/products/reviews/${r.id}/${r.hidden_at ? 'show' : 'hide'}${page > 1 ? `?page=${page}` : ''}" class="inline">${csrfInput(csrf)}
            <button class="btn ghost small">${r.hidden_at ? t('Show') : t('Hide')}</button></form></td></tr>`).join('')}</tbody>
      </table></div>
      ${pager({ page, pages, href: (n) => `/admin/products/reviews?page=${n}` })}`
      : `<p class="muted-sm">${t('No reviews yet. Customers can review a product after they bought it.')}</p>`}
    </section>`,

  // ---------- More: every admin tool, grouped ----------
  more: ({ user, csrf, perms = [] }) => {
    const owner = perms.includes('staff'); // Owners also see what is not built yet
    const L = (label, href, perm) => ({ label: t(label), href, perm });
    const groups = [
      [t('Main'), [L('Dashboard', '/admin', 'dashboard'), L('Orders', '/admin/orders', 'orders'), L('Products', '/admin/products', 'products'), L('Categories', '/admin/categories', 'products'),
        L('Digital Inventory', '/admin/inventory', 'products'), L('Reviews', '/admin/products/reviews', 'products'), L('Customers', '/admin/customers', 'customers')]],
      [t('Sales & Finance'), [L('Payments', '/admin/payments', 'payments'), L('Transactions', '/admin/transactions', 'payments'),
        L('Promotions & Coupons', '/admin/promotions', 'promotions'), L('Refunds', '/admin/refunds', 'payments')]],
      [t('Operations'), [L('Delivery', '/admin/delivery', 'orders'), L('Customer chat', '/admin/support', 'notifications'), L('Reports & Analytics', '/admin/reports', 'dashboard'), L('Notifications', '/admin/notifications', 'notifications')]],
      [t('System'), [L('Staff & Permissions', '/admin/staff', 'staff'), L('Backups', '/admin/backups', 'staff'), L('Activity Logs', '/admin/activity', 'activity'), L('Sequence', '/admin/sequence', 'sequence')]],
    ].map(([name, links]) => [name, links.filter((l) => (l.href ? perms.includes(l.perm) : owner))]).filter(([, links]) => links.length);
    return `
    <h1>${t('More')}</h1>
    <p class="page-sub">${t('Every tool for running the shop.')}</p>
    <section class="card profile-head">
      <span class="avatar big" aria-hidden="true">${esc(h.firstChar(user.name || user.email).toUpperCase())}</span>
      <div class="profile-id"><h2>${esc(user.name)}</h2><p class="muted-sm">${t('Signed in as {email}', { email: esc(user.email) })} · ${esc(t(roleLabelOf(user)))}</p></div>
      <div class="profile-actions"><a class="btn ghost small" href="/admin/my-account">${t('My account')}</a>
      <form method="post" action="/logout" class="logout-form">${csrfInput(csrf)}<button class="btn ghost small">${t('Log out')}</button></form></div>
    </section>
    <div class="more-grid">${groups.map(([name, links]) => `<section class="card more-group"><h2>${esc(name)}</h2>
      <ul class="more-list">${links.map((l) => (l.href
        ? `<li><a href="${l.href}"><span>${esc(l.label)}</span><span class="chev" aria-hidden="true">›</span></a></li>`
        : `<li class="soon"><span>${esc(l.label)}</span><span class="tag">${t('Coming soon')}</span></li>`)).join('')}</ul></section>`).join('')}</div>`;
  },

  // ---------- Customers ----------
  customers: ({ customers, filters, total, matching = customers.length, page = 1, pages = 1 }) => `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Customers')}</h1>
    <p class="page-sub">${t('The people who shop with you. Open a customer to see their orders or suspend their account.')}</p>
    <form class="filter-bar" method="get" action="/admin/customers" role="search" data-autosubmit>
      <label class="sr" for="c-q">${t('Search customers')}</label>
      <input id="c-q" type="search" name="q" value="${esc(filters.q)}" placeholder="${esc(t('Search by name or email'))}" maxlength="80">
      <label class="sr" for="c-status">${t('Status')}</label>
      <select id="c-status" name="status"${filters.status ? ' class="on"' : ''}>${[['', t('All customers')], ['active', t('Active')], ['suspended', t('Suspended')], ['buyers', t('Have ordered')], ['new', t('No orders yet')]]
        .map(([k, label]) => `<option value="${k}"${k === filters.status ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
      <div class="filter-actions"><button class="btn small">${t('Filter')}</button>
        ${filters.q || filters.status ? `<a class="btn ghost small" href="/admin/customers">${t('Clear filters')}</a>` : ''}</div>
    </form>
    ${filters.q || filters.status ? `<p class="muted-sm filter-count">${t('Showing {n} of {total} customers', { n: matching, total })}</p>` : ''}
    ${customers.length ? `<div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Customer')}</th><th>${t('Orders')}</th><th>${t('Total spent')}</th><th>${t('Balance')}</th><th>${t('Last order')}</th></tr></thead>
      <tbody>${customers.map((c) => `<tr>
        <td><a href="/admin/customers/${c.id}">${esc(c.name)}</a>${c.suspended_at ? ` <span class="badge cancelled">${t('Suspended')}</span>` : ''}${c.email_verified_at ? '' : ` <span class="badge pending">${t('Email not confirmed')}</span>`}<div class="muted-sm">${esc(c.email)}</div></td>
        <td>${c.orders}</td><td>${usd(c.spent)}</td><td>${usd(c.balance_cents)}</td><td>${c.last_order ? esc(dateOnly(c.last_order)) : '<span class="muted-sm">—</span>'}</td>
        </tr>`).join('')}</tbody>
    </table></div></div>
    ${pager({ page, pages, href: (n) => `/admin/customers?${new URLSearchParams({ ...(filters.q ? { q: filters.q } : {}), ...(filters.status ? { status: filters.status } : {}), page: String(n) })}` })}` : emptyCard(total ? t('No customers match your filters.') : t('No customers yet.'))}`,

  customer: ({ u, orders, stats, requests = [], ledger = [], csrf, canBalance = true }) => {
    const info = (label, value) => `<div><dt>${label}</dt><dd>${value ? esc(value) : '<span class="muted-sm">—</span>'}</dd></div>`;
    return `
    ${crumb('/admin/customers', t('← Customers'))}
    <div class="shop-head"><h1>${esc(u.name)}</h1>${u.suspended_at ? `<span class="badge cancelled">${t('Suspended')}</span>` : `<span class="badge paid">${t('Active')}</span>`}</div>
    <p class="page-sub">${esc(u.email)}</p>
    <div class="stats">
      ${statCard(usd(u.balance_cents), t('Account balance'))}
      ${statCard(stats.orders, t('Orders'))}
      ${statCard(usd(stats.spent), t('Total spent'))}
      ${statCard(stats.last ? esc(dateOnly(stats.last)) : '—', t('Last order'))}
    </div>
    <section class="card inv-card">
      <h2>${t('Details')}</h2>
      <dl class="info-grid">
        ${info(t('Name'), u.name)}${info(t('Email'), u.email)}${info(t('Phone number'), u.phone)}
        ${info(t('Telegram username or other contact'), u.contact)}${info(t('Province / city'), u.province ? t(u.province) : '')}
        ${info(t('Address'), u.address)}${info(t('Joined'), dateOnly(u.created_at))}
        ${info(t('Sign-in'), u.google_id ? t('Signs in with Google') : t('Signs in with a password'))}
      </dl>
    </section>
${canBalance ? `    <section class="card inv-card">
      <h2>${t('Change the balance')}</h2>
      <p class="muted-sm">${t('For a refund, a gift or a correction. The customer sees it in their balance history, and it is recorded in the Activity Logs.')}</p>
      <form method="post" action="/admin/customers/${u.id}/balance" class="adjust-form" novalidate>
        ${csrfInput(csrf)}
        <div class="field"><label for="adj-type">${t('Action')}</label>
          <select id="adj-type" name="type"><option value="credit">${t('Add to the balance')}</option><option value="debit">${t('Take from the balance')}</option></select></div>
        ${field('amount', 'Amount in US dollars', 'text', '', 'required inputmode="decimal" placeholder="5.00" maxlength="9"')}
        ${field('note', 'Reason (the customer can see it)', 'text', '', 'required minlength="3" maxlength="120"')}
        <button class="btn">${t('Save')}</button>
      </form>
    </section>` : ''}
    ${requests.length ? `<section class="card inv-card"><h2>${t('Top-up requests')}</h2><div class="table-wrap"><table>
      <thead><tr><th>${t('Date')}</th><th>${t('Amount')}</th><th>${t('Method')}</th><th>${t('Reference')}</th><th>${t('Status')}</th></tr></thead>
      <tbody>${requests.map((r) => `<tr><td class="nowrap">${esc(when(r.created_at))}</td><td><strong>${usd(r.amount_cents)}</strong>${bonusOf(r) > 0 ? `<div class="muted-sm">${t('+{amount} bonus', { amount: usd(bonusOf(r)) })}</div>` : ''}</td><td>${esc(payText(r.method))}</td>
        <td>${esc(r.reference)}</td><td>${badgeFor(r.status, r.method)}</td></tr>`).join('')}</tbody></table></div></section>` : ''}
    <section class="card inv-card"><h2>${t('Balance history')}</h2>${ledgerTable(ledger)}</section>
    <section class="card inv-card">
      <h2>${t('Orders')}</h2>
      ${orders.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Order')}</th><th>${t('Date')}</th><th>${t('Total')}</th><th>${t('Payment')}</th><th>${t('Status')}</th></tr></thead>
        <tbody>${orders.map((o) => `<tr><td><a href="/orders/${o.id}">${orderNo(o.id)}</a></td><td>${esc(when(o.created_at))}</td>
          <td>${usd(o.total_cents)}</td><td>${esc(payText(o.payment_method))}</td><td>${badge(o.status)}</td></tr>`).join('')}</tbody>
      </table></div>` : `<p class="muted-sm">${t('No orders yet.')}</p>`}
    </section>
    <section class="card inv-card">
      <h2>${u.suspended_at ? t('Reactivate this customer') : t('Suspend this customer')}</h2>
      ${u.suspended_at
        ? `<p class="muted-sm">${t('Suspended on {date}. They cannot sign in. Reactivate to let them back in.', { date: esc(when(u.suspended_at)) })}</p>
           <form method="post" action="/admin/customers/${u.id}/reactivate">${csrfInput(csrf)}<button class="btn">${t('Reactivate')}</button></form>`
        : `<p class="muted-sm">${t('A suspended customer cannot sign in or place orders. Their existing orders are not changed.')}</p>
           <form method="post" action="/admin/customers/${u.id}/suspend">${csrfInput(csrf)}<button class="btn danger">${t('Suspend customer')}</button></form>`}
    </section>`;
  },

  // ---------- Digital inventory ----------
  // ---------- Bulk upload: codes for many products at once ----------
  bulkUpload: ({ products, csrf, raw = '', errors = [], results = [] }) => `
    ${crumb('/admin/inventory', t('← Digital Inventory'))}
    <h1>${t('Bulk upload codes')}</h1>
    <p class="page-sub">${t('Add links, codes or logins to many products in one go.')}</p>
    ${results.length ? `<section class="card inv-card"><h2>✅ ${t('Added')}</h2><ul class="mini big">${results.map((r) => `<li><span><a href="/admin/products/${r.id}/items">${esc(r.name)}</a></span>
      <span>${t('{n} added', { n: r.added })}${r.skipped ? ` · ${t('{n} already there', { n: r.skipped })}` : ''} · ${t('stock {n}', { n: r.stock })}</span></li>`).join('')}</ul></section>` : ''}
    <section class="card inv-card">
      ${errorList(errors)}
      <form method="post" action="/admin/inventory/upload">
        ${csrfInput(csrf)}
        <label for="items">${t('One item per line: product, code, and an optional expiry date')}</label>
        <textarea id="items" name="items" rows="10" required spellcheck="false" autocomplete="off" placeholder="Netflix Premium (1 month), user1@mail.com:pass123&#10;Steam Wallet Code $10, ABCD-EFGH-IJKL, 2026-12-31&#10;12, CODE-0001">${esc(raw)}</textarea>
        <div class="file-row"><label class="btn ghost small" for="items-file">${t('Choose a CSV or text file')}</label>
          <input id="items-file" type="file" accept=".csv,.txt,.tsv,text/csv,text/plain,text/tab-separated-values" data-load-into="#items" class="sr">
          <span class="muted-sm" id="items-file-name"></span></div>
        <ul class="muted-sm help-list">
          <li>${t('The product can be its name (as in the list below) or its number.')}</li>
          <li>${t('From Excel: select the columns and paste them here, or use File → Save As → CSV and choose the file.')}</li>
          <li>${t('A first line of column titles (product, code, expiry) is skipped. Duplicates are skipped.')}</li>
          <li>${t('Nothing is added if any line has a problem: fix it and send again.')}</li>
        </ul>
        <button class="btn mt-sm">${t('Upload codes')}</button>
      </form>
    </section>
    <section class="card inv-card">
      <h2>${t('Products that take codes')}</h2>
      ${products.length ? `<div class="table-wrap"><table><thead><tr><th>#</th><th>${t('Product')}</th><th>${t('Available')}</th></tr></thead>
        <tbody>${products.map((p) => `<tr><td>${p.id}</td><td>${esc(p.name)}</td><td>${p.stock}</td></tr>`).join('')}</tbody></table></div>`
        : `<p class="muted-sm">${t('No product is set to deliver from a list yet. Choose "Deliver from a list" on a digital product first.')}</p>`}
    </section>`,

  inventory: ({ rows, filter, counts, recent, soon }) => `
    <h1>${t('Digital Inventory')}</h1>
    <p class="page-sub">${t('All your digital products and how many links, codes or logins are left. Open one to add or manage its items.')}</p>
    <p><a class="btn small" href="/admin/inventory/upload">⬆ ${t('Bulk upload codes')}</a></p>
    <div class="stats">
      ${statCard(counts.products, t('Digital products'))}
      ${statCard(counts.available, t('Available'))}
      ${statCard(counts.reserved, t('Reserved'), t('held by unpaid orders'))}
      ${statCard(counts.sold, t('Sold'))}
      ${statCard(counts.expired, t('Expired'), soon ? t('{n} expire within 7 days', { n: soon }) : '')}
    </div>
    ${chips([['', t('All')], ['attention', t('Low or out')], ['expiring', t('Expiring or expired')]], filter, (k) => (k ? `/admin/inventory?show=${k}` : '/admin/inventory'))}
    ${rows.length ? `<div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Product')}</th><th>${t('Total')}</th><th>${t('Available')}</th><th>${t('Reserved')}</th><th>${t('Sold')}</th><th>${t('Expired')}</th><th>${t('Status')}</th><th></th></tr></thead>
      <tbody>${rows.map((r) => `<tr>
        <td>${esc(productNames(r).main)}${r.delivery_mode === 'items' ? ` <span class="tag auto">${t('Auto delivery')}</span>` : ` <span class="tag">${t('Stock number')}</span>`}${r.active ? '' : ` <span class="tag">${t('Hidden')}</span>`}</td>
        <td>${r.delivery_mode === 'items' ? r.total : '—'}</td>
        <td><strong class="${r.available < 1 ? 'zero-txt' : r.available <= LOW ? 'low-txt' : ''}">${r.available}</strong></td>
        <td>${r.delivery_mode === 'items' ? r.reserved : '—'}</td><td>${r.delivery_mode === 'items' ? r.sold : '—'}</td>
        <td>${r.delivery_mode === 'items' ? `${r.expired}${r.soon ? ` <span class="muted-sm">(+${r.soon} ${t('soon')})</span>` : ''}` : '—'}</td>
        <td>${stockBadge(r.available)}</td>
        <td class="nowrap"><a href="${r.delivery_mode === 'items' ? `/admin/products/${r.id}/items` : `/admin/products/${r.id}/add-stock`}">${t('Manage')}</a></td></tr>`).join('')}</tbody>
    </table></div></div>` : emptyCard(filter ? t('Nothing matches this filter.') : t('No digital products yet.'))}
    <section class="card inv-card">
      <h2>${t('Recent deliveries')}</h2>
      ${recent.length ? `<ul class="mini">${recent.map((it) => `<li><span>${esc(productNames(it).main)} · ${secret(it.value)}
        <div class="muted-sm"><a href="/orders/${it.order_id}">${orderNo(it.order_id)}</a> · ${esc(it.customer)} · ${badge(it.order_status)}</div></span>
        <span class="muted-sm">${esc(when(it.assigned_at))}</span></li>`).join('')}</ul>`
        : `<p class="muted-sm">${t('Nothing has been delivered yet.')}</p>`}
    </section>`,

  // A product's own list: add (paste or CSV), see each item's state, expire / remove, and who got what.
  items: ({ p, free, expired, given, counts, csrf }) => {
    const n = productNames(p);
    const shown = free.slice(0, 300);
    const expiryText = (it) => (it.expires_at ? t('Expires {date}', { date: esc(dateOnly(it.expires_at)) }) : t('No expiry'));
    return `
    ${crumb('/admin/products', t('← Products'), [{ href: '/admin/inventory', label: t('Digital Inventory') }])}
    <h1>${t('Stock for {name}', { name: esc(n.main) })}</h1>
    <div class="stats">
      ${statCard(counts.available, t('Available'))}
      ${statCard(counts.reserved, t('Reserved'), t('held by unpaid orders'))}
      ${statCard(counts.sold, t('Sold'))}
      ${statCard(counts.expired, t('Expired'))}
    </div>
    <section class="card inv-card">
      <h2>${t('Add stock')}</h2>
      <p class="muted-sm">${t('One item per line: a link, code or login. Each customer who buys gets their own item, and the stock number follows the list.')}</p>
      <form method="post" action="/admin/products/${p.id}/items">
        ${csrfInput(csrf)}
        <label class="sr" for="items">${t('Items')}</label>
        <textarea id="items" name="items" rows="6" required spellcheck="false" autocomplete="off" placeholder="www.example.com/link-1&#10;www.example.com/link-2, 2026-12-31"></textarea>
        <p class="muted-sm">${t('To make an item expire, end its line with a comma and a date: code-123, 2026-12-31. Duplicates are skipped.')}</p>
        <div class="file-row"><label class="btn ghost small" for="items-file">${t('Choose a CSV or text file')}</label>
          <input id="items-file" type="file" accept=".csv,.txt,text/csv,text/plain" data-load-into="#items" class="sr">
          <span class="muted-sm" id="items-file-name"></span></div>
        <button class="btn mt-sm">${t('Add to stock')}</button>
      </form>
    </section>
    <section class="card inv-card">
      <h2>${t('Available items')} (${counts.available})</h2>
      ${free.length ? `<ul class="item-rows">${shown.map((it) => `<li>
          <span>${secret(it.value)}<div class="muted-sm">${expiryText(it)}</div></span>
          <span class="item-actions">
            <form method="post" action="/admin/products/${p.id}/items/${it.id}/expire" class="inline">${csrfInput(csrf)}<button class="link">${t('Mark expired')}</button></form>
            <form method="post" action="/admin/products/${p.id}/items/${it.id}/delete" class="inline">${csrfInput(csrf)}<button class="link">${t('Remove')}</button></form>
          </span></li>`).join('')}</ul>${free.length > shown.length ? `<p class="muted-sm">${t('and {n} more', { n: free.length - shown.length })}</p>` : ''}`
        : `<p class="muted-sm">${t('No items left. Add some above, or customers will see this product as sold out.')}</p>`}
    </section>
    ${expired.length ? `<section class="card inv-card">
      <h2>${t('Expired items')} (${counts.expired})</h2>
      <p class="muted-sm">${t('These can no longer be bought. Remove them, or make one available again if it still works.')}</p>
      <ul class="item-rows">${expired.slice(0, 300).map((it) => `<li>
        <span>${secret(it.value)}<div class="muted-sm">${it.expires_at && it.expires_at <= it.expired_at ? t('Expired {date}', { date: esc(dateOnly(it.expired_at)) }) : t('Marked expired {date}', { date: esc(dateOnly(it.expired_at)) })}</div></span>
        <span class="item-actions">
          <form method="post" action="/admin/products/${p.id}/items/${it.id}/restore" class="inline">${csrfInput(csrf)}<button class="link">${t('Make available')}</button></form>
          <form method="post" action="/admin/products/${p.id}/items/${it.id}/delete" class="inline">${csrfInput(csrf)}<button class="link">${t('Remove')}</button></form>
        </span></li>`).join('')}</ul>
    </section>` : ''}
    ${given.length ? `<section class="card inv-card">
      <h2>${t('Delivery history')}</h2>
      <p class="muted-sm">${t('Reserved items are held by an unpaid order. Sold items were given to a paying customer.')}</p>
      <div class="table-wrap"><table>
        <thead><tr><th>${t('Item')}</th><th>${t('Order')}</th><th>${t('Customer')}</th><th>${t('Status')}</th><th>${t('Given')}</th></tr></thead>
        <tbody>${given.map((it) => `<tr><td>${secret(it.value)}</td><td><a href="/orders/${it.order_id}">${orderNo(it.order_id)}</a></td>
          <td>${esc(it.customer)}<div class="muted-sm">${esc(it.email)}</div></td>
          <td>${it.order_status === 'pending' ? `<span class="badge pending">${t('Reserved')}</span>` : `<span class="badge paid">${t('Sold')}</span>`} ${badge(it.order_status)}</td>
          <td>${esc(when(it.assigned_at))}</td></tr>`).join('')}</tbody>
      </table></div>
    </section>` : ''}`;
  },

  // ---------- Notifications (Telegram stock alerts) ----------
  notifications: ({ configured, chatId, cfg, values, errors = [], last, alerted = [], csrf }) => {
    const v = values || { enabled: cfg.enabled, threshold: String(cfg.threshold), orders: cfg.orders, topups: cfg.topups, restock: cfg.restock, price: cfg.price, shopUrl: cfg.shopUrl, daily: cfg.daily, dailyHour: String(cfg.dailyHour), health: cfg.health };
    const hourLabel = (h) => `${String(h % 12 || 12)}:00 ${h < 12 ? 'AM' : 'PM'}`;
    return `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Notifications')}</h1>
    <p class="page-sub">${t('Get a message in Telegram for new orders, top-up requests and products that are running low.')}</p>
    ${errorList(errors)}
    <section class="card inv-card">
      <div class="shop-head"><h2>${t('Telegram')}</h2>
        <span class="badge ${configured ? 'paid' : 'cancelled'}">${configured ? t('Connected') : t('Not set up')}</span></div>
      ${configured
        ? `<p>${t('Alerts go to the Telegram chat {chat}.', { chat: `<strong>${esc(chatId)}</strong>` })}</p>
           ${last ? `<p class="muted-sm">${last.ok ? t('Last message sent {when}.', { when: esc(when(last.at)) }) : t('The last message failed ({when}): {error}', { when: esc(when(last.at)), error: esc(last.error) })}</p>` : ''}
           <div class="row">
             <form method="post" action="/admin/notifications/test">${csrfInput(csrf)}<button class="btn ghost small">${t('Send a test message')}</button></form>
             <form method="post" action="/admin/notifications/report">${csrfInput(csrf)}<button class="btn ghost small">${t('Send a low-stock report now')}</button></form>
             <form method="post" action="/admin/notifications/summary">${csrfInput(csrf)}<button class="btn ghost small">${t("Send today's summary now")}</button></form>
           </div>`
        : `<p class="muted-sm">${t('Set up a Telegram bot once. It takes about five minutes:')}</p>
           <ol class="steps-list">
             <li>${esc(t('In Telegram, open @BotFather, send /newbot and follow the steps. It gives you a bot token.'))}</li>
             <li>${esc(t('Add your new bot to the group or channel where you want the alerts (or just send it a message).'))}</li>
             <li>${esc(t('Find the chat id: send a message there, then open https://api.telegram.org/bot<your token>/getUpdates and look for "chat":{"id":...}. A group id starts with a minus sign.'))}</li>
             <li>${esc(t('Put both in the .env file, then restart the shop:'))}<pre class="code">TELEGRAM_BOT_TOKEN=123456:your-token
TELEGRAM_CHAT_ID=-1001234567890</pre></li>
           </ol>
           <p class="muted-sm">${t('The token is a secret. It stays in .env and is never shown on any page.')}</p>`}
    </section>
    <form method="post" action="/admin/notifications" novalidate class="stack-form">
      ${csrfInput(csrf)}
      <section class="card inv-card">
        <h2>${t('Orders and top-ups')}</h2>
        <label class="check"><input type="checkbox" name="orders" value="1"${v.orders ? ' checked' : ''}> ${t('Send a message for each new order')}</label>
        <label class="check"><input type="checkbox" name="topups" value="1"${v.topups ? ' checked' : ''}> ${t('Send a message for each top-up request')}</label>
        <p class="muted-sm">${t('Messages show the order number, products and amounts, never customer details. You are also told when an unpaid order is cancelled.')}</p>
      </section>
      <section class="card inv-card">
        <h2>${t('Shop health')}</h2>
        <label class="check"><input type="checkbox" name="health" value="1"${v.health ? ' checked' : ''}> ${t('Tell me when the shop is back after being down, and when an error happens')}</label>
        <p class="muted-sm">${t('A shop that is completely off cannot send messages. Once it is online, add a free outside monitor too (see DEPLOY.md).')}</p>
      </section>
      <section class="card inv-card">
        <h2>${t('Daily summary')}</h2>
        <label class="check"><input type="checkbox" name="daily" value="1"${v.daily ? ' checked' : ''}> ${t("Send a summary of the day's orders, sales and top-ups every evening")}</label>
        <div class="field"><label for="daily_hour">${t('Send it at (Cambodia time)')}</label>
          <select id="daily_hour" name="daily_hour">${Array.from({ length: 24 }, (_, h) => `<option value="${h}"${String(h) === String(v.dailyHour) ? ' selected' : ''}>${hourLabel(h)}</option>`).join('')}</select></div>
        <p class="muted-sm">${t('Counts and totals only, never customer details. It covers the day so far, from midnight.')}</p>
      </section>
      <section class="card inv-card">
        <h2>${t('Stock alerts')}</h2>
        <label class="check"><input type="checkbox" name="enabled" value="1"${v.enabled ? ' checked' : ''}> ${t('Send a Telegram message when stock runs low')}</label>
        <label class="check"><input type="checkbox" name="restock" value="1"${v.restock ? ' checked' : ''}> ${t('Send a message when stock is added')}</label>
        <label class="check"><input type="checkbox" name="price" value="1"${v.price ? ' checked' : ''}> ${t('Send a message when a price changes')}</label>
        ${field('shop_url', 'Shop link for the BUY NOW button', 'url', v.shopUrl || '', 'placeholder="https://sellingkh.com" maxlength="200" inputmode="url" autocomplete="off"')}
        <p class="muted-sm">${t('Your shop\'s public web address. Telegram does not allow buttons to localhost, so messages go without the button until this is set (or BASE_URL is a public address).')}</p>
        ${field('threshold', 'Low when this many are left, or fewer', 'number', v.threshold, 'min="1" max="100" required inputmode="numeric"')}
        <p class="muted-sm">${t('You get one message when a product reaches this level and one more when it runs out. Nothing is repeated until you add stock and it drops again. Messages show product names and counts only, never customer details.')}</p>
      </section>
      <button class="btn">${t('Save')}</button>
    </form>
    <section class="card inv-card">
      <h2>${t('Recent alerts')}</h2>
      ${alerted.length ? `<ul class="mini">${alerted.map((p) => `<li><span><a href="/admin/products/${p.id}/items">${esc(productNames(p).main)}</a>
        <div class="muted-sm">${p.level === 'out' ? t('Out of stock') : t('Only {n} left', { n: p.stock })}</div></span><span class="muted-sm">${esc(when(p.notified_at))}</span></li>`).join('')}</ul>`
        : `<p class="muted-sm">${t('No alerts have been sent yet.')}</p>`}
    </section>`;
  },

  // ---------- Backups ----------
  backups: ({ s, csrf }) => `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Backups')}</h1>
    <p class="page-sub">${t('A copy of everything (products, orders, customers, balances) is made every night, so nothing is lost if the computer breaks.')}</p>
    ${s.error ? `<p class="callout warn">${esc(s.error)}</p>` : ''}
    <section class="card inv-card">
      <div class="shop-head"><h2>${t('On this computer')}</h2><span class="badge ${s.lastAt ? 'paid' : 'cancelled'}">${s.lastAt ? t('On') : t('No backup yet')}</span></div>
      <dl class="info-grid">
        <div><dt>${t('Last backup')}</dt><dd>${s.lastAt ? esc(when(s.lastAt)) : '—'}</dd></div>
        <div><dt>${t('Every night at')}</dt><dd>${s.hour}:00 (${t('Cambodia time')})</dd></div>
        <div><dt>${t('Copies kept')}</dt><dd>${t('{n} of the newest {keep}', { n: s.files, keep: s.keep })}</dd></div>
        <div><dt>${t('Folder')}</dt><dd><code class="code-txt path-txt">${esc(s.dir)}</code></dd></div>
      </dl>
    </section>
    <section class="card inv-card">
      <div class="shop-head"><h2>${t('Locked copy in Telegram')}</h2><span class="badge ${s.offsite ? 'paid' : 'cancelled'}">${s.offsite ? t('On') : t('Off')}</span></div>
      ${s.offsite
        ? `<p>${t('Each backup is locked with your backup passphrase and sent to the shop\'s Telegram chat, so a copy survives even if this computer is lost.')}</p>
           <p class="muted-sm">${s.offsiteAt ? t('Last sent {when}.', { when: esc(when(s.offsiteAt)) }) : t('Nothing sent yet.')}</p>`
        : `<p class="muted-sm">${!s.telegramReady ? t('Set up Telegram first (Notifications), then:') : s.passphraseShort ? t('Your BACKUP_PASSPHRASE is too short: use at least 12 characters.') : t('To turn it on:')}</p>
           <ol class="steps-list">
             <li>${t('Choose a long passphrase (12+ characters, like four random words) and write it on paper. Without it a locked backup cannot be opened, by anyone.')}</li>
             <li>${t('Put it in the .env file, then restart the shop:')}<pre class="code">BACKUP_PASSPHRASE=four random words here</pre></li>
           </ol>`}
      <p class="muted-sm">${t('To open a locked backup: download it from Telegram, then run')} <code class="code-txt">npm run restore-backup -- &lt;file&gt;</code></p>
    </section>
    <form method="post" action="/admin/backups/run" data-once>${csrfInput(csrf)}<button class="btn">${t('Back up now')}</button></form>`,

  // ---------- Promotions ----------
  promotions: ({ bonus, values, errors = [], csrf, coupons = [], couponValues = {}, couponErrors = [], more = '' }) => {
    const v = values || { enabled: bonus.enabled, pct: String(bonus.pct) };
    return `
    ${crumb('/admin/more', t('← More'))}
    <h1>${esc(t('Promotions & Coupons'))}</h1>
    <p class="page-sub">${t('Offers that bring customers back.')}</p>
    ${errorList(errors)}
    <form method="post" action="/admin/promotions" novalidate data-promo class="stack-form">
      ${csrfInput(csrf)}
      <section class="card inv-card">
        <h2>${t('Top-up bonus (lifetime)')}</h2>
        <p class="muted-sm">${t('Customers get extra balance on top of every top-up they make. There is no end date: it runs until you turn it off.')}</p>
        <label class="check"><input type="checkbox" name="enabled" value="1"${v.enabled ? ' checked' : ''}> ${t('Give a bonus on every top-up')}</label>
        ${field('pct', 'Bonus (% of the top-up)', 'text', v.pct, 'inputmode="decimal" maxlength="5" placeholder="5" autocomplete="off"')}
        <p class="numbering-example" data-promo-example data-text="${esc(t('Example: a {pay} top-up gives {get} in the balance.'))}"></p>
        <p class="muted-sm">${t('It applies to top-up requests made after you save. A request that is already waiting keeps the bonus the customer was shown.')}</p>
        <button class="btn">${t('Save promotions')}</button>
      </section>
    </form>
    <section class="card inv-card">
      <h2 id="coupons">${t('Coupons')}</h2>
      <p class="muted-sm">${t('A code customers type at checkout for money off the products (not delivery). Each customer can use a code once.')}</p>
      ${coupons.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Code')}</th><th>${t('Discount')}</th><th>${t('Used')}</th><th>${t('Last day')}</th><th>${t('Status')}</th><th></th></tr></thead>
        <tbody>${coupons.map((c) => {
          const expired = c.expires_at && c.expires_at < Date.now();
          const state = !c.active ? `<span class="badge cancelled">${t('Off')}</span>` : expired ? `<span class="badge cancelled">${t('Expired')}</span>`
            : c.max_uses && c.used >= c.max_uses ? `<span class="badge cancelled">${t('Used up')}</span>` : `<span class="badge paid">${t('On')}</span>`;
          return `<tr>
          <td><strong class="code-txt">${esc(c.code)}</strong>${c.min_cents ? `<div class="muted-sm">${t('Orders from {min}', { min: usd(c.min_cents) })}</div>` : ''}</td>
          <td>${c.kind === 'percent' ? t('{n}% off', { n: c.value }) : t('{amount} off', { amount: usd(c.value) })}${c.given ? `<div class="muted-sm">${t('{amount} given', { amount: usd(c.given) })}</div>` : ''}</td>
          <td class="nowrap">${c.used}${c.max_uses ? ` / ${c.max_uses}` : ''}</td>
          <td>${c.expires_at ? esc(dateOnly(c.expires_at)) : '<span class="muted-sm">—</span>'}</td>
          <td>${state}</td>
          <td class="nowrap"><form method="post" action="/admin/promotions/coupons/${c.id}/${c.active ? 'off' : 'on'}" class="inline">${csrfInput(csrf)}<button class="link-btn">${c.active ? t('Turn off') : t('Turn on')}</button></form>${c.used ? '' : ` · <form method="post" action="/admin/promotions/coupons/${c.id}/delete" class="inline">${csrfInput(csrf)}<button class="link-btn danger-txt">${t('Delete')}</button></form>`}</td></tr>`;
        }).join('')}</tbody></table></div>` : `<p class="muted-sm">${t('No coupons yet.')}</p>`}
    </section>
    <section class="card inv-card">
      <h2>${t('New coupon')}</h2>
      ${errorList(couponErrors)}
      <form method="post" action="/admin/promotions/coupons" novalidate>
        ${csrfInput(csrf)}
        <div class="settings-grid">
          ${field('code', 'Code', 'text', couponValues.code, 'required maxlength="20" placeholder="NEWYEAR10" autocomplete="off" autocapitalize="characters" spellcheck="false"')}
          <div class="field"><label for="kind">${t('Type of discount')}</label>
            <select id="kind" name="kind">
              <option value="percent"${couponValues.kind === 'amount' ? '' : ' selected'}>${t('Percent off (%)')}</option>
              <option value="amount"${couponValues.kind === 'amount' ? ' selected' : ''}>${t('Amount off (US dollars)')}</option>
            </select></div>
          ${field('value', 'Discount (10 = 10% or $10.00)', 'text', couponValues.value, 'required inputmode="decimal" maxlength="9" placeholder="10" autocomplete="off"')}
          ${field('min', 'Minimum order in US dollars (optional)', 'text', couponValues.min, 'inputmode="decimal" maxlength="9" placeholder="5.00" autocomplete="off"')}
          ${field('max_uses', 'How many times in total (optional)', 'number', couponValues.max_uses, 'min="1" max="999999" inputmode="numeric" placeholder="100"')}
          ${field('expires', 'Last day (optional)', 'date', couponValues.expires, '')}
        </div>
        <p class="muted-sm">${t('Leave a box empty for no limit. Something is always left to pay, so an order never becomes free.')}</p>
        <button class="btn">${t('Create coupon')}</button>
      </form>
    </section>
    ${more}`;
  },

  // ---------- Sequence ----------
  sequence: ({ values, errors = [], csrf }) => `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Sequence')}</h1>
    <p class="page-sub">${t('Choose how order numbers and top-up references look.')}</p>
    ${errorList(errors)}
    <form method="post" action="/admin/sequence" novalidate data-numbering>
      ${csrfInput(csrf)}
      <section class="card inv-card">
        <h2>${t('Numbering')}</h2>
        <p class="muted-sm">${t('The sequence decides how order numbers and top-up references look, everywhere at once: on orders, in payment notes, in the balance history and in the Activity Logs. The numbers themselves never change.')}</p>
        <div class="settings-grid">
          ${field('order_prefix', 'Order number starts with', 'text', values.orderPrefix, 'maxlength="8" autocomplete="off" placeholder="#"')}
          ${field('order_digits', 'Order number length (digits)', 'number', values.digits, 'min="1" max="8" inputmode="numeric" required')}
          ${field('topup_prefix', 'Top-up reference starts with', 'text', values.topup, 'maxlength="10" autocomplete="off" placeholder="TOPUP-" required')}
        </div>
        <p class="numbering-example">${t('Example')}:
          <strong id="ex-order">${esc(`${values.orderPrefix}${String(42).padStart(Number(values.digits) || 5, '0')}`)}</strong> ·
          <strong id="ex-topup">${esc(`${String(values.topup || '').toUpperCase()}7K3QX2`)}</strong></p>
      </section>
      <button class="btn">${t('Save sequence')}</button>
    </form>`,

  // ---------- Payments ----------
  payments: ({ qrs = {}, cfg, values, errors = [], monitor, csrf, saved = false, topups = [], expiry, expiryErrors = [], khqr = { enabled: false, accountId: '', accountInfo: '', bank: '', name: 'SELLING KH', city: 'Phnom Penh', currency: 'USD', auto: false, rate: 4100 }, khqrErrors = [] }) => {
    const v = values || Object.fromEntries(PAYMENT_ORDER.map((m) => [m, { ...cfg[m], feeText: String(cfg[m].fee || '') }]));
    const zero = { orders: 0, cents: 0, fees: 0, waiting: 0, waitingCents: 0 };
    return `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Payments')}</h1>
    <p class="page-sub">${t('Choose how customers can pay, and keep track of what each method has brought in.')}</p>
    <section class="card pay-summary" aria-label="${esc(t('What customers see at checkout'))}">
      <span class="pay-summary-l">${t('Customers can pay with')}</span>
      <span class="pay-chips">${[...(khqr.enabled ? [['khqr', t('Bakong KHQR')]] : []), ...PAYMENT_ORDER.filter((m) => cfg[m].enabled).map((m) => [m, t(PAYMENT_LABEL[m])]), ['wallet', t('Balance')]]
        .map(([m, label]) => `<span class="pay-chip pay-${m}">${esc(label)}</span>`).join('')}</span>
    </section>
    <section class="card inv-card" id="topups">
      <div class="shop-head"><h2>${t('Top-up requests')}</h2><span class="count-pill${topups.length ? ' hot' : ''}">${topups.length}</span></div>
      ${topups.length ? `<p class="muted-sm">${t('Check the money arrived in your account, then approve. Approving adds it to the customer\'s balance.')}</p>
        <div class="table-wrap"><table>
        <thead><tr><th>${t('Date')}</th><th>${t('Customer')}</th><th>${t('Amount')}</th><th>${t('Method')}</th><th>${t('Reference')}</th><th></th></tr></thead>
        <tbody>${topups.map((r) => `<tr><td class="nowrap">${esc(when(r.created_at))}</td>
          <td><a href="/admin/customers/${r.user_id}">${esc(r.name)}</a><div class="muted-sm">${esc(r.email)}</div></td>
          <td><strong>${usd(r.amount_cents)}</strong>${bonusOf(r) > 0 ? `<div class="muted-sm">${t('+{amount} bonus', { amount: usd(bonusOf(r)) })}</div>` : ''}</td><td>${esc(payText(r.method))}${r.khqr_problem ? `<div class="muted-sm warn-text">⚠️ ${esc(r.khqr_problem)}</div>` : r.method === 'khqr' ? `<div class="muted-sm">${t('Waiting for the QR to be paid')}</div>` : ''}</td><td>${esc(r.reference)}${r.proof ? `<div class="muted-sm">📎 <a href="/proofs/${r.proof.id}" target="_blank" rel="noopener">${t('Screenshot')}</a></div>` : ''}</td>
          <td><div class="topup-actions">
            <form method="post" action="/admin/topups/${r.id}/approve" class="inline">${csrfInput(csrf)}<button class="btn small">${t('Approve')}</button></form>
            <form method="post" action="/admin/topups/${r.id}/reject" class="inline reject-form">${csrfInput(csrf)}
              <input name="note" maxlength="200" placeholder="${esc(t('Reason (optional)'))}" aria-label="${esc(t('Reason (optional)'))}"><button class="btn ghost small">${t('Reject')}</button></form>
          </div></td></tr>`).join('')}</tbody></table></div>`
        : `<p class="muted-sm">${t('No top-up requests are waiting.')}</p>`}
    </section>
    <section class="card inv-card pay-sec" id="khqr">
      <div class="shop-head"><div><h2>${t('Bakong KHQR')}</h2>
        <p class="muted-sm">${t('Customers scan one QR code with any bank app (ABA, ACLEDA, Wing and others). The amount and order number are filled in for them.')}</p></div>
        <span class="badge ${khqr.tokenError ? 'cancelled' : khqr.auto ? 'paid' : 'pending'}">${khqr.tokenError ? t('Token refused') : khqr.auto ? t('Confirmed automatically') : t('Checked by hand')}</span></div>
      ${khqr.tokenError ? `<p class="callout warn">${esc(t('Bakong refused the token ({error}), so payments are not confirmed automatically. Get a new token at api-bakong.nbc.gov.kh, put it in .env as BAKONG_TOKEN and restart the shop.', { error: khqr.tokenError.error }))}</p>` : ''}
      ${errorList(khqrErrors)}
      <form method="post" action="/admin/payments/khqr" novalidate>
        ${csrfInput(csrf)}
        <label class="switch-row"><input type="checkbox" class="switch" name="enabled" value="1"${khqr.enabled ? ' checked' : ''}><span>${t('Offer KHQR at checkout')}</span></label>
        <div class="pay-grid">
          ${field('account', 'Bakong account ID (like yourname@aclb)', 'text', khqr.accountId, 'maxlength="64" autocomplete="off" spellcheck="false"')}
          <div class="field"><label for="currency">${t('QR asks for')}</label>
            <select id="currency" name="currency">
              <option value="USD"${khqr.currency !== 'KHR' ? ' selected' : ''}>${t('US dollars ($)')}</option>
              <option value="KHR"${khqr.currency === 'KHR' ? ' selected' : ''}>${esc(t('Riel (៛), at {rate}៛ for $1', { rate: Number(khqr.rate || 4100).toLocaleString('en-US') }))}</option>
            </select></div>
          <div class="field"><label for="name">${t('Name shown in the bank app')}</label>
            <input id="name" name="name" type="text" value="${esc(khqr.name)}" maxlength="25" aria-describedby="name-hint">
            <p class="muted-sm" id="name-hint">${t('Use the account holder name exactly as on your bank QR (like SOK DARA). Bank apps refuse a QR whose name does not match the account.')}</p></div>
          ${field('city', 'City', 'text', khqr.city, 'maxlength="15"')}
        </div>
        <details class="pay-more"${khqr.accountInfo || khqr.bank ? ' open' : ''}>
          <summary>${t('Bank that shares one Bakong ID (ACLEDA khqr@aclb)')}</summary>
          <p class="muted-sm">${t('ACLEDA gives every customer the Bakong ID khqr@aclb and tells them apart by account number. Copy both from the QR in your bank app (Receive money).')}</p>
          <div class="pay-grid">
            <div class="field"><label for="account_info">${t('Account number (only for a shared ID like khqr@aclb)')}</label>
              <input id="account_info" name="account_info" type="text" value="${esc(khqr.accountInfo || '')}" maxlength="32" autocomplete="off" spellcheck="false" inputmode="text"></div>
            <div class="field"><label for="bank">${t('Bank (only with an account number, like ACLEDA)')}</label>
              <input id="bank" name="bank" type="text" value="${esc(khqr.bank || '')}" maxlength="32" autocomplete="off"></div>
          </div>
        </details>
        <ul class="pay-notes">
          <li>${t('Prices stay in dollars. With riel, the QR asks for the riel amount, rounded to 100៛. Change the rate with KHR_RATE in the .env file.')}</li>
          <li>${khqr.auto
            ? t('Payments are confirmed by Bakong within seconds and the order is marked paid by itself.')
            : t('To confirm payments automatically, get a free token at api-bakong.nbc.gov.kh, put BAKONG_TOKEN=... in the .env file and restart the shop. Until then, check your bank app and mark orders paid yourself.')}</li>
          ${khqr.auto && khqr.expiresAt ? `<li class="${khqr.expiresAt - Date.now() < 7 * 24 * 3600 * 1000 ? 'warn-text' : ''}">${esc(t('The Bakong token works until {when}. Renew it at api-bakong.nbc.gov.kh before then.', { when: when(khqr.expiresAt) }))}</li>` : ''}
        </ul>
        <button class="btn">${t('Save KHQR')}</button>
      </form>
      ${khqr.accountId ? khqrTestBox(khqr, csrf) : ''}
    </section>
    ${errorList(errors)}
    <form method="post" action="/admin/payments" novalidate enctype="multipart/form-data" class="card inv-card pay-sec">
      ${csrfInput(csrf)}
      <div class="shop-head"><div><h2>${t('Bank transfer and cash')}</h2>
        <p class="muted-sm">${t('Customers pay you directly. You check the money arrived, then mark the order paid.')}</p></div></div>
      <div class="pay-list">
      ${PAYMENT_ORDER.map((m) => `<div class="pay-row">
        <label class="switch-row pay-row-head"><input type="checkbox" class="switch" name="${m}_enabled" value="1"${v[m].enabled ? ' checked' : ''}>
          <span class="pay-row-name">${esc(t(PAYMENT_LABEL[m]))}</span><span class="pay-state on">${t('Turned on')}</span><span class="pay-state off">${t('Off')}</span></label>
        <div class="pay-fields${m === 'cod' ? ' cod' : ''}">
          ${m === 'cod' ? `<p class="muted-sm">${t('The customer pays the courier in cash. Not offered for digital products.')}</p>`
            : `<div class="field"><label for="${m}_account">${t('Account details shown to customers')}</label>
              <input id="${m}_account" name="${m}_account" type="text" value="${esc(v[m].account)}" maxlength="200" placeholder="${esc(t('Account name and number'))}"></div>`}
          <div class="field fee"><label for="${m}_fee">${t('Payment fee (%)')}</label>
            <input id="${m}_fee" name="${m}_fee" type="text" inputmode="decimal" value="${esc(v[m].feeText ?? '')}" maxlength="5" placeholder="0"></div>
          ${m === 'cod' ? '' : `<div class="field pay-qr-field"><label for="${m}_qr">${t('Your QR from the bank app (optional)')}</label>
            <div class="pay-qr-row">${qrs[m] ? `<img class="pay-qr-thumb" src="${qrs[m]}" alt="" width="72" height="72">` : ''}
              <div class="pay-qr-pick"><input id="${m}_qr" name="${m}_qr" type="file" accept="image/jpeg,image/png,image/webp">
                ${qrs[m] ? `<label class="check small-check"><input type="checkbox" name="${m}_qr_remove" value="1"> ${t('Remove this QR')}</label>` : ''}
                <p class="muted-sm">${t('A screenshot of the QR under Receive money. Customers scan it, type the amount and upload proof; you mark the order paid.')}</p></div></div></div>`}
        </div>
      </div>`).join('')}
      </div>
      <p class="muted-sm">${t('The fee is what the bank or wallet takes from each payment. It is kept with each order and used to work out your net profit.')}</p>
      <button class="btn">${t('Save payment settings')}</button>
    </form>
    <section class="card inv-card" id="expiry">
      <h2>${t('Unpaid orders')}</h2>
      ${errorList(expiryErrors)}
      <form method="post" action="/admin/payments/expiry" novalidate>
        ${csrfInput(csrf)}
        <label class="switch-row"><input type="checkbox" class="switch" name="enabled" value="1"${expiry.enabled ? ' checked' : ''}><span>${t('Cancel orders automatically when they are not paid in time')}</span></label>
        ${field('hours', 'Time to pay, in hours', 'number', String(expiry.hours), 'min="1" max="168" required inputmode="numeric"')}
        <p class="muted-sm">${t('The stock goes back on sale. Cash on delivery and balance payments are never cancelled, and neither are orders placed before this was switched on. Mark orders as paid before the time runs out.')}</p>
        <button class="btn">${t('Save time limit')}</button>
      </form>
    </section>
    <section class="card inv-card">
      <h2>${t('Payment monitor')}</h2>
      <p class="muted-sm">${t('The last 30 days. Check these against your ABA, Wing and ACLEDA statements.')}</p>
      <div class="table-wrap"><table>
        <thead><tr><th>${t('Method')}</th><th>${t('Paid orders')}</th><th>${t('Received')}</th><th>${t('Fees')}</th><th>${t('After fees')}</th><th>${t('Waiting for payment')}</th></tr></thead>
        <tbody>${monitor.rows.map((r) => { const x = { ...zero, ...r }; return `<tr>
          <td class="method-cell">${esc(payText(r.method))}${cfg[r.method] && !cfg[r.method].enabled ? ` <span class="tag">${t('Off')}</span>` : ''}</td>
          <td>${x.orders}</td><td>${usd(x.cents)}</td><td>${usd(x.fees)}</td><td><strong>${usd(x.cents - x.fees)}</strong></td>
          <td>${x.waiting ? `${x.waiting} · ${usd(x.waitingCents)}` : '0'}</td></tr>`; }).join('')}
          <tr class="total-row"><td><strong>${t('Total')}</strong></td><td>${monitor.total.orders}</td><td>${usd(monitor.total.cents)}</td><td>${usd(monitor.total.fees)}</td>
            <td><strong>${usd(monitor.total.cents - monitor.total.fees)}</strong></td><td>${monitor.total.waiting ? `${monitor.total.waiting} · ${usd(monitor.total.waitingCents)}` : '0'}</td></tr>
        </tbody>
      </table></div>
      <p class="muted-sm"><a href="/admin/transactions">${t('See every payment')}</a></p>
    </section>`;
  },

  // ---------- Transactions: every payment received, read-only ----------
  transactions: ({ rows, totals, filters, methods, page = 1, pages = 1 }) => `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Transactions')}</h1>
    <p class="page-sub">${t('Every payment you have received (orders that are paid, shipped or delivered).')}</p>
    <form class="filter-bar" method="get" action="/admin/transactions" data-autosubmit>
      <label class="sr" for="t-range">${t('Period')}</label>
      <select id="t-range" name="range"${filters.range ? ' class="on"' : ''}>${[['', t('All time')], ...Object.entries(RANGE_LABEL).map(([k, label]) => [k, t(label)])]
        .map(([k, label]) => `<option value="${k}"${k === filters.range ? ' selected' : ''}>${esc(label)}</option>`).join('')}</select>
      <label class="sr" for="t-method">${t('Method')}</label>
      <select id="t-method" name="method"${filters.method ? ' class="on"' : ''}><option value="">${t('All methods')}</option>${methods.map((m) =>
        `<option value="${esc(m)}"${m === filters.method ? ' selected' : ''}>${esc(payText(m))}</option>`).join('')}</select>
      <div class="filter-actions"><button class="btn small">${t('Filter')}</button>
        ${filters.range || filters.method ? `<a class="btn ghost small" href="/admin/transactions">${t('Clear filters')}</a>` : ''}</div>
    </form>
    <div class="stats">
      ${statCard(totals.orders, t('Payments'))}
      ${statCard(usd(totals.cents), t('Received'))}
      ${statCard(usd(totals.fees), t('Fees'))}
      ${statCard(usd(totals.cents - totals.fees), t('After fees'))}
    </div>
    ${rows.length ? `<div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Order')}</th><th>${t('Paid')}</th><th>${t('Customer')}</th><th>${t('Method')}</th><th>${t('Amount')}</th><th>${t('Fee')}</th><th>${t('Net')}</th><th>${t('Checked by')}</th></tr></thead>
      <tbody>${rows.map((o) => `<tr><td><a href="/orders/${o.id}">${orderNo(o.id)}</a></td>
        <td>${esc(when(o.paid_at || o.created_at))}</td><td>${esc(o.ship_name)}</td><td>${esc(payText(o.payment_method))}</td>
        <td>${usd(o.total_cents)}</td><td>${usd(o.fee_cents)}</td><td><strong>${usd(o.total_cents - o.fee_cents)}</strong></td>
        <td>${o.checked_by ? esc(o.checked_by) : '<span class="muted-sm">—</span>'}</td></tr>`).join('')}</tbody>
    </table></div></div>${pager({ page, pages, href: (n) => `/admin/transactions?${new URLSearchParams({ ...(filters.range ? { range: filters.range } : {}), ...(filters.method ? { method: filters.method } : {}), page: String(n) })}` })}`
      : emptyCard(t('No payments match.'))}`,

  // ---------- Delivery ----------
  delivery: ({ d, kind, totals }) => `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Delivery')}</h1>
    <p class="page-sub">${t('Paid orders that are waiting for you to send a code or link, or ship a parcel. Orders filled automatically are already done.')}</p>
    ${chips([['', t('All')], ['send', t('Digital to send')], ['ship', t('Parcels to ship')]], kind, (k) => (k ? `/admin/delivery?kind=${k}` : '/admin/delivery'))}
    <div class="stats">
      ${statCard(totals.send, t('Digital to send'))}
      ${statCard(totals.ship, t('Parcels to ship'))}
      ${statCard(totals.auto, t('Delivered automatically'), t('last 30 days'))}
    </div>
    ${d.rows.length ? `<div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Order')}</th><th>${t('Customer')}</th><th>${t('What to do')}</th><th>${t('Items')}</th><th>${t('Waiting')}</th></tr></thead>
      <tbody>${d.rows.map((o) => `<tr>
        <td><a href="/orders/${o.id}">${orderNo(o.id)}</a></td>
        <td>${esc(o.ship_name)}<div class="muted-sm">${esc(o.ship_phone)}${o.contact ? ` · ${esc(o.contact)}` : ''}</div></td>
        <td>${o.action === 'send' ? t('Send the code or link') : t('Ship to {province}', { province: esc(t(o.ship_province)) })}${o.account_info ? `<div class="muted-sm">${t('Game / player ID: {id}', { id: esc(o.account_info) })}</div>` : ''}</td>
        <td>${o.lines.map((l) => `${esc(productNames(l).main)} ×${l.qty}`).join(', ')}</td>
        <td><span class="age ${waitClass(o.waited, 6, 24)}">${ageText(o.waited)}</span></td></tr>`).join('')}</tbody>
    </table></div></div>` : emptyCard(t('Nothing is waiting to be sent.'))}`,

  // ---------- Activity log ----------
  activity: ({ rows, group }) => {
    const sentence = (r) => {
      const d = r.detail || {};
      const params = {};
      for (const [k, val] of Object.entries(d)) params[k] = esc(String(val));
      if (d.id && r.action.startsWith('order.')) params.no = esc(orderNo(d.id)); // numbers show as they look today
      if (r.action === 'order.status') { params.old = esc(t(STATUS_LABEL[d.old] || d.old)); params.new = esc(t(STATUS_LABEL[d.new] || d.new)); }
      if (r.action === 'payment.settings') params.methods = esc((d.methods || []).map((m) => (m.endsWith(' QR') ? t('{method} QR picture', { method: t(PAYMENT_LABEL[m.slice(0, -3)] || m) }) : t(PAYMENT_LABEL[m] || m))).join(', '));
      return t(ACTION_LABEL[r.action] || r.action, params);
    };
    return `
    ${crumb('/admin/more', t('← More'))}
    <h1>${t('Activity Logs')}</h1>
    <p class="page-sub">${t('A record of the important changes made in the admin: who did what, and when. It cannot be edited.')}</p>
    ${chips([['', t('All')], ...Object.entries(GROUPS).map(([k, g]) => [k, t(g.label)])], group, (k) => (k ? `/admin/activity?group=${k}` : '/admin/activity'))}
    ${rows.length ? `<div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('When')}</th><th>${t('Who')}</th><th>${t('What happened')}</th></tr></thead>
      <tbody>${rows.map((r) => `<tr><td class="nowrap">${esc(when(r.created_at))}</td><td>${r.email ? esc(r.email) : '<span class="muted-sm">—</span>'}</td><td>${sentence(r)}</td></tr>`).join('')}</tbody>
    </table></div></div><p class="muted-sm">${t('Showing the newest {n}.', { n: rows.length })}</p>` : emptyCard(t('Nothing has been recorded yet.'))}`;
  },
};

module.exports = { adminViews, mask, localName };
