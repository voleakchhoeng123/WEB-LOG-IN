// HTML for the customer's own pages: Account (profile) and Balance (top-up). Every value goes through esc().
const { memberCard, inviteCard } = require('./promosViews');
const { esc, field, errorList, backButton, fileField, proofForm, qrBox } = require('./views');
const { t, getLang } = require('./i18n');
const { usd, khr } = require('./money');
const { PAYMENT_LABEL } = require('./shopData');
const { helpers: h } = require('./shopViews');

const { when, dateOnly, csrfInput, textarea, provinceSelect, firstChar, orderNo } = h;

const payName = (m) => t(PAYMENT_LABEL[m] || m);
const REQUEST_STATUS = { pending: 'Waiting for the shop', approved: 'Approved', rejected: 'Rejected', cancelled: 'Cancelled' };
const LEDGER_KIND = { topup: 'Top-up', bonus: 'Top-up bonus', spend: 'Order payment', refund: 'Refund', adjust: 'Change by the shop', referral: 'Invite reward' };
// The bonus a top-up request carries: what was credited if approved, what was promised while it waits (rejected or cancelled: none).
const bonusOf = (r) => (r.status === 'approved' ? r.bonus_cents : r.status === 'pending' ? Math.round((r.amount_cents * (r.bonus_bp || 0)) / 10000) : 0);
// A KHQR top-up that is still pending is waiting for the customer's payment, not for the shop.
const badgeFor = (status, method = '') => `<span class="badge ${status === 'approved' ? 'paid' : status === 'pending' ? 'pending' : 'cancelled'}">${esc(t(status === 'pending' && method === 'khqr' ? 'Waiting for payment' : REQUEST_STATUS[status] || status))}</span>`;
// A ledger line about an order is stored as order:ID and shown with the order number as it looks today.
const refText = (ref) => {
  const o = /^order:(\d+)$/.exec(ref || '');
  if (o) return t('Order {no}', { no: esc(orderNo(Number(o[1]))) });
  if (ref === 'invite') return t('You invited a friend');
  if (ref === 'invited') return t('A friend invited you');
  const b = /^bonus:(\d+)$/.exec(ref || '');
  return b ? t('{pct}% lifetime top-up bonus', { pct: Number((Number(b[1]) / 100).toFixed(2)) }) : esc(ref);
};
const money = (cents) => `${cents < 0 ? '−' : cents > 0 ? '+' : ''}${usd(Math.abs(cents))}`;

// The ledger as a table (used by the customer and by the admin looking at a customer).
function ledgerTable(rows) {
  if (!rows.length) return `<p class="muted-sm">${t('No movements yet.')}</p>`;
  return `<div class="table-wrap"><table class="ledger">
    <thead><tr><th>${t('Date')}</th><th>${t('What')}</th><th>${t('Amount')}</th><th>${t('Balance after')}</th></tr></thead>
    <tbody>${rows.map((r) => `<tr><td class="nowrap">${esc(when(r.created_at))}</td>
      <td>${esc(t(LEDGER_KIND[r.kind] || r.kind))}${r.ref ? `<div class="muted-sm">${refText(r.ref)}</div>` : ''}</td>
      <td class="${r.amount_cents < 0 ? 'neg' : 'pos'}"><strong>${money(r.amount_cents)}</strong></td><td>${usd(r.balance_after)}</td></tr>`).join('')}</tbody>
  </table></div>`;
}

const accountViews = {
  // ---------- Account (profile) ----------
  account: ({ u, stats, values, updates = [], errors = [], pwErrors = [], csrf, rate, telegramOn = false, member = null, invite = null }) => `
    <section class="card profile-head">
      <span class="avatar big" aria-hidden="true">${esc(firstChar(u.name || u.email).toUpperCase())}</span>
      <div class="profile-id">
        <h1>${esc(u.name)}</h1>
        <p class="muted-sm">${esc(u.email)} · ${t('Member since {date}', { date: esc(dateOnly(u.created_at)) })}</p>
      </div>
      <form method="post" action="/logout" class="logout-form">${csrfInput(csrf)}<button class="btn ghost small">${t('Log out')}</button></form>
    </section>
    <div class="stats acct-stats">
      <div class="stat stat-main"><span class="stat-n">${usd(u.balance_cents)}</span><span class="stat-l">${t('Account balance')}</span>
        <span class="stat-s">≈ ${khr(u.balance_cents, rate)}</span><a class="btn small stat-btn" href="/wallet">${t('Top up')}</a></div>
      <div class="stat"><span class="stat-n">${stats.orders}</span><span class="stat-l">${t('Orders')}</span>
        <span class="stat-s">&nbsp;</span><a class="btn ghost small stat-btn" href="/orders">${t('View orders')}</a></div>
      <div class="stat"><span class="stat-n">${usd(stats.spent)}</span><span class="stat-l">${t('Total spent')}</span>
        <span class="stat-s">${stats.last ? t('Last order {date}', { date: esc(dateOnly(stats.last)) }) : '&nbsp;'}</span></div>
    </div>
    ${memberCard(member)}
    ${inviteCard(invite)}
    ${telegramOn ? `<section class="card tg-card" id="telegram">
      <span class="tg-ico" aria-hidden="true">✈️</span>
      <div class="tg-text">${u.tg_chat_id
        ? `<h2>${t('Telegram updates are on')}</h2><p class="muted-sm">${t('Linked to {name}. Order and top-up updates are sent there.', { name: `<strong>${esc(u.tg_name || 'Telegram')}</strong>` })}</p>`
        : `<h2>${t('Get your updates on Telegram')}</h2><p class="muted-sm">${t('Payment received, code ready, top-up added: we message you on Telegram right away.')}</p>`}</div>
      <form method="post" action="/account/telegram/${u.tg_chat_id ? 'unlink' : 'link'}" class="tg-form">${csrfInput(csrf)}
        <button class="btn small${u.tg_chat_id ? ' ghost' : ''}">${u.tg_chat_id ? t('Turn off') : t('Link Telegram')}</button></form>
    </section>` : ''}
    <section class="card tg-card install-card" data-install-card hidden>
      <img class="install-ico" src="/icon-192.png" width="48" height="48" alt="">
      <div class="tg-text"><h2>${t('Get the SELLING KH app')}</h2>
        <p class="muted-sm" data-install-any hidden>${t('Add the shop to your home screen. It opens like an app, with no app store needed.')}</p>
        <p class="muted-sm" data-install-ios hidden>${t('On iPhone: tap the Share button in Safari, then "Add to Home Screen".')}</p></div>
      <button type="button" class="btn small" data-install hidden>${t('Install')}</button>
    </section>
    ${updates.length ? `<section class="card inv-card" id="updates">
      <h2>${t('Updates')}</h2>
      <ul class="notice-list">${updates.map((n) => `<li${n.fresh ? ' class="fresh"' : ''}><a href="${n.href}">
        <span>${esc(n.text)}${n.fresh ? ` <span class="tag auto">${t('New')}</span>` : ''}</span><span class="muted-sm">${esc(when(n.at))}</span></a></li>`).join('')}</ul>
    </section>` : ''}
    <div class="split even">
      <section class="card">
        <h2>${t('Your details')}</h2>
        <p class="muted-sm">${t('We fill these in for you at checkout.')}</p>
        ${errorList(errors)}
        <form method="post" action="/account" novalidate>
          ${csrfInput(csrf)}
          ${field('name', 'Full name', 'text', values.name, 'autocomplete="name" required maxlength="80"')}
          <div class="field"><label for="email-ro">${t('Email')}</label>
            <input id="email-ro" type="email" value="${esc(u.email)}" readonly aria-readonly="true">
            <p class="muted-sm">${t('Your email is your login and cannot be changed here.')}</p></div>
          ${field('phone', 'Phone number', 'tel', values.phone, 'autocomplete="tel" placeholder="012 345 678" inputmode="tel" maxlength="20"')}
          ${field('contact', 'Telegram username or other contact', 'text', values.contact, 'maxlength="100" placeholder="@username" autocomplete="off"')}
          ${provinceSelect(values.province).replace(' required', '')}
          ${textarea('address', 'Address (house, street, commune, district)', values.address, 'maxlength="300" autocomplete="street-address"')}
          <button class="btn full">${t('Save details')}</button>
        </form>
      </section>
      <section class="card">
        <h2>${t('Password')}</h2>
        ${u.password_hash ? `
          ${errorList(pwErrors)}
          <form method="post" action="/account/password" novalidate>
            ${csrfInput(csrf)}
            ${field('current', 'Current password', 'password', '', 'autocomplete="current-password" required')}
            ${field('password', 'New password (at least 8 characters)', 'password', '', 'autocomplete="new-password" required minlength="8" data-strength')}
            ${field('confirm', 'Confirm new password', 'password', '', 'autocomplete="new-password" required')}
            <button class="btn full">${t('Change password')}</button>
          </form>
          <p class="muted-sm">${t('Changing it logs you out of your other devices.')}</p>`
          : `<p>${t('You sign in with Google, so there is no password to change.')}</p>
             <p class="muted-sm">${t('To also log in with an email and password, use "Forgot password?" on the Log in page.')}</p>`}
        ${u.google_id && u.password_hash ? `<p class="muted-sm">${t('You can also log in with "Continue with Google".')}</p>` : ''}
      </section>
    </div>`,

  // ---------- Balance ----------
  wallet: ({ u, methods, accounts, manualOnly = false, requests, ledger, values = {}, errors = [], csrf, rate, waiting, limits, presets = [], recommended = 1000, forCart = false, suggested = 0, cartReady = false, khqrAuto = false, refCode = '', bonus = { enabled: false, pct: 0, bp: 0 } }) => {
    const pending = requests.filter((r) => r.status === 'pending');
    const khqrWaiting = pending.filter((r) => r.method === 'khqr');
    const shopWaiting = pending.filter((r) => r.method !== 'khqr');
    const unpaidQr = khqrWaiting.find((r) => !r.khqr_problem); // only one at a time: the form points to it instead of making another
    const accountOf = (m) => (accounts.find((a) => a.method === m) || {}).account || '';
    // Where the customer is: choosing an amount, or waiting for the shop to confirm (the money is already sent).
    const at = shopWaiting.length ? 2 : 0;
    const steps = ['Choose an amount', 'Send the money', methods.includes('khqr') && khqrAuto && !shopWaiting.length ? 'Added to your balance' : 'The shop confirms'];
    const stepper = `<ol class="tracker" aria-label="${esc(t('Top-up steps'))}">${steps.map((label, i) =>
      `<li class="${i < at ? 'done' : i === at ? 'now' : ''}"><span class="dot-n">${i < at ? '✓' : i + 1}</span><span>${t(label)}</span></li>`).join('')}</ol>`;
    // Quick amounts: the usual ones, the one worked out from the cart (if they came from checkout), and the recommended one.
    const chips = [...new Set([...(suggested && !presets.includes(suggested) ? [suggested] : []), ...presets])].sort((x, y) => x - y);
    const best = suggested || recommended;
    const chosen = Math.round(parseFloat(values.amount || '0') * 100);
    const bankAccounts = accounts.filter((a) => a.method !== 'khqr');
    const methodSub = (m) => (m === 'khqr' ? (khqrAuto ? `<em class="ok-text">⚡ ${t('Instant: added to your balance by itself')}</em>` : t('Scan a QR with the exact amount'))
      : t('Bank transfer, then the shop confirms it'));
    const quick = `<div class="quick-amounts" role="group" aria-label="${esc(t('Quick amounts'))}">${chips.map((c) =>
      `<button type="button" class="chip-btn${c === chosen ? ' on' : ''}" data-amount="${(c / 100).toFixed(2)}">${usd(c).replace('.00', '')}${c === best
        ? `<small>${suggested ? t('For your cart') : t('Recommended')}</small>` : ''}</button>`).join('')}</div>`;
    // A KHQR top-up waiting to be paid: the QR on one side, what to do on the other.
    const payNow = (r) => {
      const bonusLine = bonusOf(r) > 0 ? `<p class="pay-now-bonus">🎁 ${t('You also get {bonus} extra when you pay.', { bonus: usd(bonusOf(r)) })}</p>` : '';
      const cancel = `<form method="post" action="/wallet/requests/${r.id}/cancel" class="inline">${csrfInput(csrf)}<button class="link">${t('Cancel this top-up')}</button></form>`;
      if (r.khqr_problem || !r.qr) {
        return `<section class="card pay-now" id="pay-${r.id}"><div class="pay-now-info">
          <span class="pay-now-tag">${t('Top-up')} · ${usd(r.amount_cents)}</span>
          ${r.khqr_problem ? `<p class="callout warn">${t('We received your payment, but it needs a quick check by the shop. Your balance is updated once it is confirmed.')}</p>`
            : `<p>${t('Your QR code is being prepared. Please refresh the page.')}</p>`}${bonusLine}</div></section>`;
      }
      const amount = r.qr.riel ? `${r.qr.riel.toLocaleString('en-US')}៛` : usd(r.amount_cents);
      return `<section class="card pay-now" id="pay-${r.id}"${r.qr.auto ? ` data-pay-poll="/wallet/requests/${r.id}/payment-status"` : ''}>
        <div class="pay-now-qr">${qrBox({ cents: r.amount_cents, riel: r.qr.riel, svg: r.qr.svg, bare: true })}</div>
        <div class="pay-now-info">
          <span class="pay-now-tag">${t('Top-up')} · Bakong KHQR</span>
          <h2 class="pay-now-amount">${t('Pay {amount}', { amount })}</h2>
          ${r.qr.riel ? `<p class="muted-sm pay-now-usd">= ${usd(r.amount_cents)}</p>` : ''}
          ${bonusLine}
          <ol class="pay-steps">
            <li>${t('Open your bank app (ABA, ACLEDA, Wing ...) and choose Scan.')}</li>
            <li>${t('Scan this QR. The amount is filled in: just confirm.')}</li>
            <li>${r.qr.auto ? t('Your balance is updated by itself within seconds.') : t('The shop adds it to your balance once they see the payment.')}</li>
          </ol>
          ${r.qr.auto ? `<p class="khqr-wait" data-pay-wait><span class="spin" aria-hidden="true"></span>${t('Waiting for your payment. This page updates by itself.')}</p>` : ''}
          <p class="muted-sm">${t('This code works until {when}. After that, open this page again for a new one.', { when: esc(when(r.qr.expires)) })}</p>
          ${cancel}
        </div>
      </section>`;
    };
    return `
    ${backButton('/account', t('← Account'))}
    <h1>${t('Account balance')}</h1>
    ${cartReady ? `<div class="callout ok-text cart-ready"><span>✅ ${t('Your top-up is in. Your cart is waiting: finish your order with your balance.')}</span>
      <a class="btn small" href="/checkout">${t('Finish my order')}</a></div>` : ''}
    <section class="card balance-hero">
      <div class="bh-main"><span class="stat-n">${usd(u.balance_cents)}</span><span class="stat-l">${t('Available to spend')}</span>
        <span class="stat-s">≈ ${khr(u.balance_cents, rate)}</span></div>
      ${waiting ? `<a class="bh-wait" href="#${pending.length ? `pay-${pending[0].id}` : 'topup'}"><span class="stat-n">${waiting}</span><span class="stat-l">${t('Top-ups waiting')}</span></a>` : ''}
      <div class="bh-actions"><a class="btn small" href="#topup">${t('Top up')}</a><a class="btn ghost small" href="/shop">${t('Go shopping')}</a></div>
    </section>
    ${khqrWaiting.map(payNow).join('')}
    ${shopWaiting.length ? `<section class="card inv-card">${stepper}
      <h2>${t('Next step')}</h2><ul class="next-steps">${shopWaiting.slice(0, 3).map((r) => `<li id="pay-${r.id}">
        <p><strong>${t('Your request for {amount} is waiting for the shop to confirm it ({method}, reference {ref}).', { amount: usd(r.amount_cents), method: esc(payName(r.method)), ref: esc(r.reference) })}</strong></p>
        ${bonusOf(r) > 0 ? `<p class="muted-sm">${t('You will get {bonus} extra when it is approved.', { bonus: usd(bonusOf(r)) })}</p>` : ''}
        ${r.method === 'manual' ? `<p class="muted-sm">${t('The shop will message you with the payment details.')}</p>`
          : accountOf(r.method) ? `<p class="muted-sm">${t('If you have not sent the money yet, send {amount} to:', { amount: usd(r.amount_cents) })} <span class="acct">${esc(accountOf(r.method))}</span></p>` : ''}
        ${r.proof ? `<p class="muted-sm">📎 <a href="/proofs/${r.proof.id}" target="_blank" rel="noopener">${t('Your screenshot')}</a></p>` : ''}
        ${proofForm(`/wallet/requests/${r.id}/proof`, csrf, `proof-${r.id}`, !!r.proof)}
      </li>`).join('')}</ul>
    </section>` : ''}
    <section class="card topup-card" id="topup">
      <h2>${t('Top up your balance')}</h2>
      ${shopWaiting.length ? '' : stepper}
      ${methods.length ? `
        ${manualOnly ? `<p class="muted-sm">${t('1. Choose an amount and send this form. 2. The shop messages you the payment details and you send the money. 3. The shop checks the payment and adds it to your balance.')}</p>` : ''}
        ${bonus.bp ? `<p class="promo-banner"><span class="promo-badge">+${bonus.pct}%</span> ${t('Lifetime promotion: get {pct}% extra on every top-up.', { pct: bonus.pct })}</p>` : ''}
        ${forCart && suggested ? `<p class="callout">${t('Your cart needs {amount} more to pay with your balance. We filled it in for you.', { amount: usd(suggested) })}</p>` : ''}
        ${errorList(errors)}
        <form method="post" action="/wallet/topup" enctype="multipart/form-data" novalidate>
          ${csrfInput(csrf)}${forCart ? '<input type="hidden" name="for" value="cart">' : ''}
          ${quick}
          ${field('amount', 'Amount in US dollars', 'text', values.amount, `required inputmode="decimal" placeholder="10.00" maxlength="9"`)}
          <p class="muted-sm">${t('From {min} to {max} each time.', { min: usd(limits.min), max: usd(limits.max) })}</p>
          ${bonus.bp ? `<p class="bonus-line" data-bonus-bp="${bonus.bp}" data-text="${esc(t('You pay {pay} and get {get} in your balance, including {bonus} bonus.'))}" hidden></p>` : ''}
          ${manualOnly ? '<input type="hidden" name="method" value="manual">'
            : methods.length === 1
              ? `<input type="radio" name="method" value="${esc(methods[0])}" checked hidden>
                <p class="pay-with"><span class="pay-with-name">${esc(payName(methods[0]))}</span> <span class="muted-sm">${methodSub(methods[0])}</span></p>`
              : `<fieldset class="field method-pick"><legend>${t('How will you pay?')}</legend>
            <div class="choices">${methods.map((m, i) => `<label class="choice"><input type="radio" name="method" value="${esc(m)}"${(values.method ? values.method === m : i === 0) ? ' checked' : ''}>
              <span class="choice-main"><span class="choice-name">${esc(payName(m))}</span>
              <span class="choice-sub">${methodSub(m)}</span></span></label>`).join('')}</div></fieldset>`}
          ${manualOnly
            ? field('reference', 'Your Telegram or phone number (the shop sends you the payment details there)', 'text', values.reference, 'required maxlength="100" autocomplete="off" placeholder="@username or 012 345 678"')
            : `<div class="manual-only">
              ${bankAccounts.length ? `<ul class="send-to">${bankAccounts.map((a) => `<li><span class="send-to-text"><strong>${esc(payName(a.method))}</strong><span class="acct">${esc(a.account)}</span></span>${a.qr ? `<img class="acct-qr" src="${a.qr}" alt="${esc(t('QR code of the shop\'s account'))}" loading="lazy">` : ''}</li>`).join('')}</ul>` : ''}
              <p class="callout">${t('Send the money to this account first, then fill in the reference and send this form.')}</p>
              ${field('reference', 'Payment reference (filled in for you)', 'text', values.reference, `maxlength="100" autocomplete="off" data-auto-ref data-code="${esc(refCode)}" placeholder="${esc(refCode)}"`)}
              <p class="muted-sm">${t('Write this reference in the note of your payment, so the shop can find it. Already have a transaction ID? Type it here instead.')}</p>
              ${fileField('proof', 'Payment screenshot (optional)')}</div>`}
          ${manualOnly ? fileField('proof', 'Payment screenshot (optional)') : ''}
          ${!methods.includes('khqr') ? '' : unpaidQr
            ? `<p class="callout khqr-only">${t('You already have a QR code waiting. Pay it, or cancel it to make a new one.')}</p>
              <a class="btn full khqr-only" href="#pay-${unpaidQr.id}">${t('Go to my QR code')}</a>`
            : `<button class="btn full khqr-only">${t('Get my QR code')}</button>`}
          <button class="btn full${methods.includes('khqr') ? ' manual-only' : ''}">${t('Send top-up request')}</button>
        </form>
        ${manualOnly ? `<p class="muted-sm">${t('No payment account is set up yet. Send your request and the shop will message you the payment details.')}</p>` : ''}
        <p class="topup-foot muted-sm">${t('Choose "Account balance" when you pay. Your order is paid straight away.')} <a href="/shop">${t('Go shopping')} →</a></p>`
        : `<p>${t('Top-up is not available right now. Please contact the shop.')}</p>`}
    </section>
    ${requests.length ? `<section class="card inv-card">
      <h2>${t('Your top-up requests')}</h2>
      <div class="table-wrap"><table>
        <thead><tr><th>${t('Date')}</th><th>${t('Amount')}</th><th>${t('Method')}</th><th>${t('Reference')}</th><th>${t('Status')}</th><th></th></tr></thead>
        <tbody>${requests.map((r) => `<tr><td class="nowrap">${esc(when(r.created_at))}</td><td><strong>${usd(r.amount_cents)}</strong>${bonusOf(r) > 0 ? `<div class="muted-sm">${t('+{amount} bonus', { amount: usd(bonusOf(r)) })}</div>` : ''}</td>
          <td>${esc(payName(r.method))}</td><td>${esc(r.reference)}${r.proof ? `<div class="muted-sm"><a href="/proofs/${r.proof.id}" target="_blank" rel="noopener">${t('Screenshot')}</a></div>` : ''}</td>
          <td>${badgeFor(r.status, r.method)}${r.status === 'rejected' && r.note ? `<div class="muted-sm">${esc(r.note)}</div>` : ''}</td>
          <td>${r.status === 'pending' ? `<form method="post" action="/wallet/requests/${r.id}/cancel" class="inline">${csrfInput(csrf)}<button class="link">${t('Cancel')}</button></form>` : ''}</td></tr>`).join('')}</tbody>
      </table></div>
    </section>` : ''}
    <section class="card inv-card">
      <h2>${t('Balance history')}</h2>
      ${ledgerTable(ledger)}
    </section>`;
  },
};

module.exports = { accountViews, ledgerTable, badgeFor, bonusOf, orderNo, getLang };
