// HTML for Refunds, Reports & Analytics and Customer chat. Every value goes through esc().
const { esc, backButton } = require('./views');
const { t, getLang, localName } = require('./i18n');
const { usd } = require('./money');
const { helpers: h } = require('./shopViews');
const { TZ } = require('./dashboard');

const { when, csrfInput, payText, orderNo, meters } = h;
const stat = (n, label, note = '') => `<div class="stat"><span class="stat-n">${n}</span><span class="stat-l">${esc(label)}</span>${note ? `<span class="stat-s">${note}</span>` : ''}</div>`;
const monthName = (ms) => new Date(ms + TZ).toLocaleDateString(getLang() === 'km' ? 'km-KH-u-nu-latn' : 'en-GB', { month: 'short', year: 'numeric', timeZone: 'UTC' });
const ordersText = (n) => (n === 1 ? t('1 order') : t('{n} orders', { n }));
const money = (c) => `<span class="${c < 0 ? 'zero-txt' : ''}">${usd(c)}</span>`;

// The paper-plane mark used on the chat button.
const PLANE = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path fill="currentColor" d="M21.4 3.6 2.9 10.8c-1 .4-1 1.8.1 2.1l4.6 1.4 1.8 5.6c.3.9 1.4 1.1 2 .4l2.6-2.7 4.7 3.5c.8.6 1.9.1 2.1-.9l3-15.1c.2-1.1-.9-2-1.9-1.5zM9.8 14.1l8.6-7.6-6.9 8.9-.3 3-1.4-4.3z"/></svg>';
const chatButton = (username) => (username ? `<a class="chat-fab" href="https://t.me/${esc(username)}" target="_blank" rel="noopener noreferrer"
  aria-label="${esc(t('Chat with us on Telegram'))}">${PLANE}<span>${t('Chat with us')}</span></a>` : '');

module.exports = {
  chatButton,

  refunds: ({ rows, thisMonth, allTime }) => `
    ${backButton('/admin/more', t('← More'))}
    <h1>${t('Refunds')}</h1>
    <p class="page-sub">${t('Paid orders that were cancelled, and the money given back.')}</p>
    <div class="stats">
      ${stat(usd(thisMonth.cents), t('Given back this month'), esc(ordersText(thisMonth.n)))}
      ${stat(usd(allTime.cents), t('Given back in total'), esc(ordersText(allTime.n)))}
    </div>
    <section class="card inv-card">
      <h2>${t('How to give a refund')}</h2>
      <ol class="help-list">
        <li>${t('Open the order and change its status to Cancelled.')}</li>
        <li>${t('Orders paid from the balance go back to the balance by themselves. For other payments, tick the box to give the money back to the customer\'s balance, or leave it unticked if you return the money another way (bank transfer, cash).')}</li>
        <li>${t('The customer is told, and the codes or stock go back on sale.')}</li>
      </ol>
    </section>
    ${rows.length ? `<section class="card inv-card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Order')}</th><th>${t('Date')}</th><th>${t('Customer')}</th><th>${t('Paid by')}</th><th>${t('Total')}</th><th>${t('Given back')}</th></tr></thead>
      <tbody>${rows.map((o) => `<tr>
        <td><a href="/orders/${o.id}">${orderNo(o.id)}</a></td><td>${esc(when(o.created_at))}</td>
        <td>${esc(o.ship_name || '')}${o.email ? `<div class="muted-sm">${esc(o.email)}</div>` : ''}</td>
        <td>${esc(payText(o.payment_method))}</td><td>${usd(o.total_cents)}</td>
        <td>${o.refund_cents > 0 ? `<strong class="ok-text">${usd(o.refund_cents)}</strong><div class="muted-sm">${t('to their balance')}</div>`
          : `<span class="muted-sm">${t('Not through the balance (returned another way, or not returned)')}</span>`}</td></tr>`).join('')}</tbody>
    </table></div></section>` : `<section class="card inv-card"><p>${t('No refunds yet. Paid orders that you cancel appear here.')}</p></section>`}`,

  reports: ({ report }) => {
    const { months, total, products, methods } = report;
    const nocost = products.some((p) => p.nocost);
    return `
    ${backButton('/admin/more', t('← More'))}
    <div class="shop-head"><h1>${t('Reports & Analytics')}</h1>
      <div class="head-actions"><a class="btn ghost small" href="/admin/reports.csv" download>${t('Download CSV')}</a></div></div>
    <p class="page-sub">${t('The last 12 months, month by month (Cambodia time). For a single day or week, use the Dashboard.')}</p>
    <div class="stats">
      ${stat(usd(total.sales), t('Sales'), esc(total.orders === 1 ? t('1 paid order') : t('{n} paid orders', { n: total.orders })))}
      ${stat(money(total.profit), t('Net profit'))}
      ${stat(usd(total.refunds), t('Refunds'), esc(ordersText(total.refundCount)))}
      ${stat(String(total.customers), t('New customers'))}
    </div>
    <section class="card inv-card"><h2>${t('Month by month')}</h2>
      <div class="table-wrap"><table class="report-table">
        <thead><tr><th>${t('Month')}</th><th>${t('Paid orders')}</th><th>${t('Sales')}</th><th>${t('Discounts')}</th><th>${t('Payment fees')}</th><th>${t('Net profit')}</th><th>${t('Refunds')}</th><th>${t('New customers')}</th></tr></thead>
        <tbody>${months.map((m) => `<tr${m.orders || m.customers || m.refunds ? '' : ' class="quiet"'}><td>${esc(monthName(m.from))}</td><td>${m.orders}</td><td>${usd(m.sales)}</td>
          <td>${usd(m.discounts)}</td><td>${usd(m.fees)}</td><td><strong>${money(m.profit)}</strong></td><td>${usd(m.refunds)}</td><td>${m.customers}</td></tr>`).join('')}</tbody>
        <tfoot><tr><th>${t('Total')}</th><th>${total.orders}</th><th>${usd(total.sales)}</th><th>${usd(total.discounts)}</th><th>${usd(total.fees)}</th><th>${money(total.profit)}</th><th>${usd(total.refunds)}</th><th>${total.customers}</th></tr></tfoot>
      </table></div>
      <p class="muted-sm">${t('Net profit is what products sold for, minus what they cost you, payment fees and discounts.')}</p>
    </section>
    <section class="card inv-card"><h2>${t('Best products (12 months)')}</h2>
      ${products.length ? `<div class="table-wrap"><table>
        <thead><tr><th>${t('Product')}</th><th>${t('Sold')}</th><th>${t('Sales')}</th><th>${t('Profit')}</th></tr></thead>
        <tbody>${products.map((p) => `<tr><td>${esc(localName(p))}</td><td>${p.units}</td><td>${usd(p.cents)}</td>
          <td>${p.nocost ? `<span class="muted-sm">${t('No cost set')}</span>` : money(p.gross)}</td></tr>`).join('')}</tbody>
      </table></div>
      ${nocost ? `<p class="muted-sm">${t('Set your cost in Products → Quick edit to see the profit of every product.')}</p>` : ''}`
      : `<p class="muted-sm">${t('No sales in the last 12 months yet.')}</p>`}
    </section>
    <section class="card inv-card"><h2>${t('How customers paid (12 months)')}</h2>
      ${methods.length ? meters(methods.map((m) => [esc(payText(m.method)), m.cents, esc(ordersText(m.orders))]))
      : `<p class="muted-sm">${t('No sales in the last 12 months yet.')}</p>`}
    </section>`;
  },

  support: ({ username, csrf, value, error }) => `
    ${backButton('/admin/more', t('← More'))}
    <h1>${t('Customer chat')}</h1>
    <p class="page-sub">${t('A Telegram button on every shop page, so customers can message you with questions.')}</p>
    <section class="card inv-card">
      <h2>${t('Your Telegram username')}</h2>
      ${error ? `<div class="flash error" role="alert"><p>${esc(error)}</p></div>` : ''}
      <form method="post" action="/admin/support" class="stack">
        ${csrfInput(csrf)}
        <div class="field"><label for="tg-user">${t('Telegram username')}</label>
          <input id="tg-user" name="username" value="${esc(value ?? (username ? `@${username}` : ''))}" placeholder="@sellingkh" maxlength="80" autocomplete="off" spellcheck="false">
          <p class="muted-sm">${t('Use the account you reply from. Leave it empty to hide the button.')}</p></div>
        <p class="row"><button class="btn">${t('Save')}</button></p>
      </form>
    </section>
    <section class="card inv-card">
      <h2>${t('What customers see')}</h2>
      ${username ? `<p>${t('A round button at the bottom right of every shop page:')}</p>
        <p class="chat-preview">${chatButton(username)}</p>
        <p class="muted-sm">${t('It opens a Telegram chat with @{name}.', { name: esc(username) })}</p>`
      : `<p class="muted-sm">${t('Nothing yet: the button is off until you add your username.')}</p>`}
      <p class="muted-sm">${t('Tip: in Telegram, Settings → Username shows your username, or lets you make one.')}</p>
    </section>`,
};
