// HTML for flash sales, bundles, invite-a-friend and member levels. Every value goes through esc().
const { esc, field, errorList } = require('./views');
const { t, productNames } = require('./i18n');
const { usd, khr } = require('./money');
const { liveSale } = require('./promos');

const csrfInput = (csrf) => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
const nameOf = (p) => esc(productNames(p).main);
// Cambodia time (UTC+7) for <input type="datetime-local">.
const toLocalInput = (ms) => new Date(ms + 7 * 3600000).toISOString().slice(0, 16);
const whenKh = (ms) => `${toLocalInput(ms).replace('T', ' ')}`;

// ---------- customer side ----------
// "Buy together and save": one card per deal.
const bundleCard = (b, csrf, rate) => `
  <article class="bundle-card">
    <div class="bundle-top"><span class="bundle-tag">🎁 ${t('Bundle deal')}</span><strong>${esc(productNames(b).main)}</strong></div>
    <ul class="bundle-items">${b.items.map((p) => `<li><a href="/shop/${p.id}">${nameOf(p)}</a>${p.qty > 1 ? ` × ${p.qty}` : ''}</li>`).join('')}</ul>
    <p class="bundle-price"><span class="price">${usd(b.price_cents)}</span> <s class="was">${usd(b.full)}</s> <span class="khr">≈ ${khr(b.price_cents, rate)}</span></p>
    <p class="save-note">${t('You save {amount}', { amount: usd(b.saving) })}</p>
    <form method="post" action="/bundles/${b.id}/add">${csrfInput(csrf)}<button class="btn small full-w">${t('Add bundle to cart')}</button></form>
  </article>`;
const bundleSection = (list, csrf, rate, title = 'Bundle deals') => (list.length ? `
  <div class="section-head home-head"><h2>${t(title)}</h2></div>
  <div class="bundle-grid">${list.map((b) => bundleCard(b, csrf, rate)).join('')}</div>` : '');

// Account page: member level and the invite link.
const memberCard = (m) => {
  if (!m || !m.enabled) return '';
  const pct = m.next ? Math.min(100, Math.round(((m.spent - (m.level?.min || 0)) * 100) / (m.next.min - (m.level?.min || 0)))) : 100;
  return `
  <section class="card member-card">
    <div class="member-top"><span class="member-badge">⭐ ${m.level ? esc(t(m.level.name)) : t('Member')}</span>
      <span class="muted-sm">${m.level ? t('{pct}% off everything', { pct: m.level.pct }) : t('Spend more to unlock member discounts')}</span></div>
    ${m.next ? `<div class="member-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}"><span style="width:${pct}%"></span></div>
    <p class="muted-sm">${t('Spend {amount} more to become {level} and get {pct}% off.', { amount: usd(m.next.need), level: esc(t(m.next.name)), pct: m.next.pct })}</p>`
    : `<p class="muted-sm">${t('You reached the top level. Thank you for shopping with us!')}</p>`}
  </section>`;
};
const inviteCard = (inv) => (!inv || !inv.enabled ? '' : `
  <section class="card invite-card" id="invite">
    <h2>🎁 ${t('Invite a friend, you both get {amount}', { amount: usd(inv.cents) })}</h2>
    <p class="muted-sm">${t('Send your link. When your friend signs up and their first order is paid, you both get {amount} in your balance.', { amount: usd(inv.cents) })}</p>
    <div class="copy-row"><input type="text" readonly value="${esc(inv.url)}" aria-label="${esc(t('Your invite link'))}" data-copy-src>
      <button type="button" class="btn small" data-copy data-done="${esc(t('Copied'))}">${t('Copy')}</button></div>
    <p class="muted-sm">${t('Friends invited: {n} · rewarded: {paid}', { n: inv.n, paid: inv.paid })}</p>
  </section>`);

// ---------- admin side (inside Promotions) ----------
function adminSections({ sales, products, bundles, loyalty, referral, csrf, saleErrors = [], saleValues = {}, bundleErrors = [], bundleValues = {}, levelErrors = [], refErrors = [] }) {
  const now = Date.now();
  const productOptions = (sel) => products.map((p) => `<option value="${p.id}"${String(sel) === String(p.id) ? ' selected' : ''}>${nameOf(p)} · ${usd(p.price_cents)}</option>`).join('');
  const lv = (i) => loyalty.levels[i] || { name: '', min: '', pct: '' };
  return `
  <section class="card inv-card" id="flash">
    <h2>⚡ ${t('Flash sales')}</h2>
    <p class="muted-sm">${t('A lower price for a short time, with a countdown on the product. It ends by itself.')}</p>
    ${sales.length ? `<div class="table-wrap"><table>
      <thead><tr><th>${t('Product')}</th><th>${t('Price')}</th><th>${t('Sale price')}</th><th>${t('Ends')}</th><th>${t('Status')}</th><th></th></tr></thead>
      <tbody>${sales.map((p) => `<tr><td>${nameOf(p)}</td><td>${usd(p.price_cents)}</td><td><strong>${usd(p.sale_price_cents)}</strong></td>
        <td class="nowrap">${esc(whenKh(p.sale_ends_at))}</td>
        <td>${liveSale(p, now) ? `<span class="badge paid">${t('On')}</span>` : `<span class="badge cancelled">${p.ended ? t('Ended') : t('Off')}</span>`}</td>
        <td><form method="post" action="/admin/promotions/sales/${p.id}/end" class="inline">${csrfInput(csrf)}<button class="link-btn">${p.ended ? t('Remove') : t('End now')}</button></form></td></tr>`).join('')}</tbody>
    </table></div>` : `<p class="muted-sm">${t('No flash sales yet.')}</p>`}
    <h3 class="mt">${t('New flash sale')}</h3>
    ${errorList(saleErrors)}
    <form method="post" action="/admin/promotions/sales" novalidate>
      ${csrfInput(csrf)}
      <div class="settings-grid">
        <div class="field"><label for="sale-product">${t('Product')}</label><select id="sale-product" name="product_id" required><option value="">${t('Choose…')}</option>${productOptions(saleValues.product_id)}</select></div>
        ${field('sale_price', 'Sale price in US dollars', 'text', saleValues.sale_price, 'required inputmode="decimal" maxlength="9" placeholder="3.99" autocomplete="off"')}
        ${field('ends', 'Ends (Cambodia time)', 'datetime-local', saleValues.ends || toLocalInput(now + 24 * 3600000), 'required')}
      </div>
      <button class="btn">${t('Start flash sale')}</button>
    </form>
  </section>

  <section class="card inv-card" id="bundles">
    <h2>🎁 ${t('Bundles')}</h2>
    <p class="muted-sm">${t('Products bought together for one lower price. The saving is taken off at checkout when all of them are in the cart.')}</p>
    ${bundles.length ? `<div class="table-wrap"><table>
      <thead><tr><th>${t('Bundle')}</th><th>${t('Products')}</th><th>${t('Price')}</th><th>${t('Status')}</th><th></th></tr></thead>
      <tbody>${bundles.map((b) => `<tr><td><strong>${esc(b.name)}</strong>${b.name_km ? `<div class="muted-sm" lang="km">${esc(b.name_km)}</div>` : ''}</td>
        <td>${b.items.map((p) => `${nameOf(p)}${p.qty > 1 ? ` × ${p.qty}` : ''}`).join('<br>')}</td>
        <td class="nowrap"><strong>${usd(b.price_cents)}</strong><div class="muted-sm">${t('Saves {amount}', { amount: usd(b.saving) })}</div></td>
        <td>${!b.active ? `<span class="badge cancelled">${t('Off')}</span>` : !b.ready ? `<span class="badge pending">${t('Out of stock')}</span>` : b.saving <= 0 ? `<span class="badge pending">${t('No saving')}</span>` : `<span class="badge paid">${t('On')}</span>`}</td>
        <td class="nowrap"><form method="post" action="/admin/promotions/bundles/${b.id}/${b.active ? 'off' : 'on'}" class="inline">${csrfInput(csrf)}<button class="link-btn">${b.active ? t('Turn off') : t('Turn on')}</button></form> ·
          <form method="post" action="/admin/promotions/bundles/${b.id}/delete" class="inline">${csrfInput(csrf)}<button class="link-btn danger-txt">${t('Delete')}</button></form></td></tr>`).join('')}</tbody>
    </table></div>` : `<p class="muted-sm">${t('No bundles yet.')}</p>`}
    <h3 class="mt">${t('New bundle')}</h3>
    ${errorList(bundleErrors)}
    <form method="post" action="/admin/promotions/bundles" novalidate>
      ${csrfInput(csrf)}
      <div class="settings-grid">
        ${field('name', 'Bundle name', 'text', bundleValues.name, 'required maxlength="80" placeholder="Netflix + Spotify"')}
        ${field('name_km', 'Khmer name (optional)', 'text', bundleValues.name_km, 'maxlength="80"')}
        ${field('price', 'Bundle price in US dollars', 'text', bundleValues.price, 'required inputmode="decimal" maxlength="9" placeholder="6.50" autocomplete="off"')}
      </div>
      <p class="bundle-pick-head"><span>${t('Products in the bundle')}</span><span>${t('Qty')}</span></p>
      <div class="bundle-pick">${[0, 1, 2, 3].map((i) => `<div class="bundle-pick-row">
        <select name="item_${i}" aria-label="${esc(t('Product {n}', { n: i + 1 }))}"><option value="">${i < 2 ? t('Choose…') : t('(optional)')}</option>${productOptions(bundleValues[`item_${i}`])}</select>
        <input type="number" name="qty_${i}" min="1" max="20" value="${esc(bundleValues[`qty_${i}`] || 1)}" aria-label="${esc(t('Quantity'))}"></div>`).join('')}</div>
      <p class="muted-sm">${t('Choose 2 to 4 products. The bundle price must be lower than buying them one by one.')}</p>
      <button class="btn">${t('Create bundle')}</button>
    </form>
  </section>

  <section class="card inv-card" id="members">
    <h2>⭐ ${t('Member levels')}</h2>
    <p class="muted-sm">${t('Customers who have spent more get a lasting discount on everything. Only paid orders count.')}</p>
    ${errorList(levelErrors)}
    <form method="post" action="/admin/promotions/members" novalidate>
      ${csrfInput(csrf)}
      <label class="check"><input type="checkbox" name="loyalty" value="1"${loyalty.enabled ? ' checked' : ''}> ${t('Give member discounts')}</label>
      <div class="level-grid">
        <span class="muted-sm">${t('Level name')}</span><span class="muted-sm">${t('From total spent ($)')}</span><span class="muted-sm">${t('Discount (%)')}</span>
        ${[0, 1, 2].map((i) => `
        <input type="text" name="lv_name_${i}" value="${esc(lv(i).name)}" maxlength="20" aria-label="${esc(t('Level name'))}">
        <input type="text" name="lv_min_${i}" value="${lv(i).min === '' ? '' : (lv(i).min / 100).toFixed(2)}" inputmode="decimal" maxlength="9" aria-label="${esc(t('From total spent ($)'))}">
        <input type="text" name="lv_pct_${i}" value="${esc(lv(i).pct)}" inputmode="decimal" maxlength="4" aria-label="${esc(t('Discount (%)'))}">`).join('')}
      </div>
      <p class="muted-sm">${t('Leave a row empty to remove that level. The discount is taken off the products, before any coupon.')}</p>
      <button class="btn">${t('Save member levels')}</button>
    </form>
  </section>

  <section class="card inv-card" id="invite">
    <h2>🤝 ${t('Invite a friend')}</h2>
    <p class="muted-sm">${t('Each customer gets an invite link on their account page. When a friend signs up with it and their first order is paid, both get the reward in their balance.')}</p>
    ${errorList(refErrors)}
    <form method="post" action="/admin/promotions/invite" novalidate>
      ${csrfInput(csrf)}
      <label class="check"><input type="checkbox" name="referral" value="1"${referral.enabled ? ' checked' : ''}> ${t('Give invite rewards')}</label>
      ${field('referral_amount', 'Reward for each side in US dollars', 'text', (referral.cents / 100).toFixed(2), 'inputmode="decimal" maxlength="5" autocomplete="off"')}
      <button class="btn">${t('Save invite rewards')}</button>
    </form>
  </section>`;
}

module.exports = { bundleCard, bundleSection, memberCard, inviteCard, adminSections, toLocalInput };
