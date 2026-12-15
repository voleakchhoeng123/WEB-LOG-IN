// Small HTML templates. Every value is escaped with esc() before it goes in the page.
// Fixed text goes through t() so it can appear in English or Khmer.
const { t, getLang } = require('./i18n');

const BRAND = 'SELLING KH';
// A link to a file in public/ with a short fingerprint of its content, so an updated file gets a new address
// (browsers can keep each version for a long time and still see changes at once). Worked out once per file.
const fs = require('node:fs');
const nodePath = require('node:path');
const assetVersions = new Map();
const asset = (p) => {
  if (!assetVersions.has(p)) {
    let v = '';
    try { v = require('node:crypto').createHash('sha1').update(fs.readFileSync(nodePath.join(__dirname, '..', 'public', p))).digest('hex').slice(0, 10); } catch { /* missing file: plain link */ }
    assetVersions.set(p, v ? `${p}?v=${v}` : p);
  }
  return assetVersions.get(p);
};
const { usd: usdText } = require('./money');
const whenText = (ms) => new Date(ms).toLocaleString(getLang() === 'km' ? 'km-KH-u-nu-latn' : 'en-GB',
  { timeZone: 'Asia/Phnom_Penh', dateStyle: 'medium', timeStyle: 'short' });

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// A clear "back" button for the top of every page you reach from a menu or a button. `label` is already translated.
// `more` adds extra buttons beside it: [{ href, label }].
const backButton = (href, label, more = []) => `<p class="back-row"><a class="btn ghost small" href="${esc(href)}">${esc(label)}</a>${
  more.map((m) => `<a class="btn ghost small" href="${esc(m.href)}">${esc(m.label)}</a>`).join('')}</p>`;

// Only same-site paths may be used as a "go back to" address.
const safeNext = (p) => (/^\/(?!\/)[^\s\\]*$/.test(p || '') && !String(p).startsWith('/lang/') ? p : '/');

function langSwitch(path) {
  const lang = getLang();
  const next = encodeURIComponent(safeNext(path));
  const link = (code, label, name) => `<a href="/lang/${code}?next=${next}" lang="${code}" title="${esc(name)}"${lang === code ? ' aria-current="true"' : ''}>${label}</a>`;
  return `<span class="lang" role="group" aria-label="Language">${link('en', 'EN', 'English')}${link('km', 'KH', 'ភាសាខ្មែរ')}</span>`;
}

// Line icons for the bottom menu and the theme button (inline, so no extra requests).
const svg = (inner) => `<svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${inner}</svg>`;
const ICONS = {
  home: svg('<path d="M3 11 12 3l9 8"/><path d="M5 10v10h5v-6h4v6h5V10"/>'),
  shop: svg('<path d="M6 7h12l1 13H5z"/><path d="M9 7a3 3 0 0 1 6 0"/>'),
  cart: svg('<circle cx="9" cy="20" r="1.5"/><circle cx="18" cy="20" r="1.5"/><path d="M2 3h3l2.5 12h11L21 7H6"/>'),
  orders: svg('<path d="M6 3h12v18l-3-2-3 2-3-2-3 2z"/><path d="M9 8h6M9 12h6"/>'),
  admin: svg('<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>'),
  login: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4 4-6 8-6s8 2 8 6"/>'),
  sun: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
  box: svg('<path d="M3 7l9-4 9 4-9 4z"/><path d="M3 7v10l9 4 9-4V7"/><path d="M12 11v10"/>'),
  inventory: svg('<path d="M4 7h16v4H4z"/><path d="M5 11v9h14v-9"/><path d="M10 15h4"/>'),
  customers: svg('<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.5 3-5.5 6.5-5.5s6.5 2 6.5 5.5"/><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.8c2 .7 3.5 2.3 3.5 5.2"/>'),
  more: svg('<circle cx="5" cy="12" r="1.5"/><circle cx="12" cy="12" r="1.5"/><circle cx="19" cy="12" r="1.5"/>'),
  moon: svg('<path d="M21 13A9 9 0 1 1 11 3a7 7 0 0 0 10 10z"/>'),
};

// The menu fixed to the bottom of every page. `on` says which entry is the current page.
function bottomMenu({ user, cartCount, path }) {
  const p = String(path || '/').split('?')[0];
  const starts = (...prefixes) => prefixes.some((x) => p === x || p.startsWith(`${x}/`));
  // Admins see only the management menu (Dashboard, Orders, Products, Inventory, Customers, More): no Shop, Cart or account entries.
  // Everyone else sees the customer menu. They never mix.
  // Staff only see the entries their role allows (More is always there); Owners see all six.
  const perms = (user && user.perms) || [];
  const items = user && user.is_admin ? [
    { href: '/admin', icon: 'admin', label: 'Dashboard', on: p === '/admin', perm: 'dashboard' },
    { href: '/admin/orders', icon: 'orders', label: 'Orders', on: starts('/admin/orders', '/orders'), perm: 'orders' },
    { href: '/admin/products', icon: 'box', label: 'Products', on: starts('/admin/products', '/admin/categories'), perm: 'products' },
    { href: '/admin/inventory', icon: 'inventory', label: 'Inventory', on: starts('/admin/inventory'), perm: 'products' },
    { href: '/admin/customers', icon: 'customers', label: 'Customers', on: starts('/admin/customers'), perm: 'customers' },
    { href: '/admin/more', icon: 'more', label: 'More', on: starts('/admin/more', '/admin/payments', '/admin/transactions', '/admin/delivery', '/admin/activity', '/admin/sequence', '/admin/settings', '/admin/promotions', '/admin/notifications', '/admin/staff', '/admin/my-account') },
  ].filter((i) => !i.perm || perms.includes(i.perm)) : [
    { href: '/', icon: 'home', label: 'Home', on: p === '/' },
    { href: '/shop', icon: 'shop', label: 'Shop', on: starts('/shop') },
    { href: '/cart', icon: 'cart', label: 'Cart', on: starts('/cart', '/checkout'), count: cartCount },
    ...(user ? [
      { href: '/orders', icon: 'orders', label: 'Orders', on: starts('/orders') },
      { href: '/account', icon: 'login', label: 'Account', on: starts('/account', '/wallet'), count: user.unread, countLabel: '{n} new updates' },
    ] : [{ href: '/login', icon: 'login', label: 'Log in', on: starts('/login', '/register', '/forgot', '/reset') }]),
  ];
  return `<nav class="bottom" aria-label="${esc(t('Main menu'))}">${items.map((i) => `
    <a href="${i.href}"${i.on ? ' aria-current="page"' : ''}>
      <span class="ico-wrap">${ICONS[i.icon]}${i.count ? `<span class="count" aria-label="${esc(t(i.countLabel || '{n} items', { n: i.count }))}">${i.count}</span>` : ''}</span>
      <span>${t(i.label)}</span>
    </a>`).join('')}
  </nav>`;
}

// Link previews: what Facebook, Messenger, Telegram and others show when a shop link is shared.
// `m` = { title, description, url, image, imageWidth, imageHeight, type, price } (all absolute links).
function shareTags(m, lang) {
  if (!m) return '';
  const tag = (prop, content) => (content === undefined || content === null || content === '' ? ''
    : `\n  <meta property="${prop}" content="${esc(String(content))}">`);
  return `\n  <meta name="description" content="${esc(m.description)}">` +
    tag('og:site_name', BRAND) + tag('og:type', m.type || 'website') + tag('og:title', m.title) +
    tag('og:description', m.description) + tag('og:url', m.url) + tag('og:image', m.image) +
    tag('og:image:width', m.imageWidth) + tag('og:image:height', m.imageHeight) +
    tag('og:locale', lang === 'km' ? 'km_KH' : 'en_US') +
    (m.price ? tag('product:price:amount', m.price) + tag('product:price:currency', 'USD') : '') +
    `\n  <meta name="twitter:card" content="${m.imageWidth ? 'summary_large_image' : 'summary'}">`;
}

function layout({ title, body, user, flash, cartCount = 0, path = '/', meta = null, chat = '' }) {
  const lang = getLang();
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(t(title))} · ${BRAND}</title>
  <link rel="icon" href="/favicon.png" type="image/png">
  <link rel="apple-touch-icon" href="/apple-touch-icon.png">
  <link rel="manifest" href="/manifest.webmanifest">
  <meta name="theme-color" content="#f6f4f1" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#0a0a0c" media="(prefers-color-scheme: dark)">
  <meta name="apple-mobile-web-app-title" content="SELLING KH">
  <meta name="color-scheme" content="light dark">${shareTags(meta, lang)}
  <link rel="stylesheet" href="${asset('/style.css')}">
  <script src="${asset('/theme.js')}"></script>
  <script src="${asset('/app.js')}" defer></script>
</head>
<body>
  <header class="top">
    <a class="brand" href="/"><img class="brand-logo" src="/logo-sm.png" width="420" height="140" alt="${BRAND}"></a>
    <div class="top-actions">
      ${user ? '' : `<a href="/register" class="btn small">${t('Sign up')}</a>`}
      ${langSwitch(path)}
      <button type="button" class="theme-toggle" aria-label="${esc(t('Switch between light and dark mode'))}" title="${esc(t('Switch between light and dark mode'))}"><span class="sun">${ICONS.sun}</span><span class="moon">${ICONS.moon}</span></button>
    </div>
  </header>
  <main>
    ${flash ? `<div class="flash ${esc(flash.type)}" role="status">${icon(flash.type)}<div>${esc(flash.text)}</div></div>` : ''}
    ${body}
  </main>
  ${chat}
  ${bottomMenu({ user, cartCount, path })}
</body>
</html>`;
}

// Small inline icons for alerts (no external requests, CSP friendly).
const icon = (type) => type === 'error'
  ? '<svg class="ico" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M10 5.5v5.5M10 13.6v.9" stroke="#fff" stroke-width="2" stroke-linecap="round"/></svg>'
  : '<svg class="ico" viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="9" fill="currentColor"/><path d="M6 10.3l2.6 2.6L14 7.5" fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';

const initial = (str) => (String(str || '?').trim()[0] || '?').toUpperCase();

// `label` is an English key; it is translated here.
const csrfInput = (csrf) => `<input type="hidden" name="_csrf" value="${esc(csrf)}">`;
const field = (name, label, type = 'text', value = '', extra = '') => `
  <div class="field">
    <label for="${name}">${esc(t(label))}</label>
    ${type === 'password'
      ? `<div class="pw"><input id="${name}" name="${name}" type="password" value="${esc(value)}" ${extra}></div>`
      : `<input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${extra}>`}
  </div>`;

// A picture chooser for payment screenshots (public/app.js shrinks large photos before they are sent).
const fileField = (id, label) => `
  <div class="field"><label for="${id}">${esc(t(label))}</label>
    <input id="${id}" name="proof" type="file" accept="image/jpeg,image/png,image/webp" data-shrink>
    <p class="muted-sm">${t('JPG, PNG or WebP, up to 5 MB.')}</p></div>`;
const proofForm = (action, csrf, id, again) => `
  <form method="post" action="${action}" enctype="multipart/form-data" class="proof-form">
    <input type="hidden" name="_csrf" value="${esc(csrf)}">
    ${fileField(id, again ? 'Send a different screenshot' : 'Payment screenshot')}
    <button class="btn${again ? ' ghost small' : ''}">${t('Upload screenshot')}</button>
  </form>`;
const proofShot = (proof, mine) => (proof ? `
  <figure class="proof"><a href="/proofs/${proof.id}" target="_blank" rel="noopener"><img src="/proofs/${proof.id}" alt="${esc(t('Payment screenshot'))}"></a>
    <figcaption class="muted-sm">${mine ? t('We got your screenshot. The shop will check it.') : t('Payment screenshot from the customer')}</figcaption></figure>` : '');

// A KHQR code to scan. While `poll` is set, public/app.js asks it every few seconds and reloads once paid.
// `riel` set: the QR asks for riel, and the dollar amount is shown under it.
const qrBox = ({ cents, riel = null, svg, expires, auto, poll, scanText, showUsd = true, bare = false }) => {
  const amount = riel ? `${riel.toLocaleString('en-US')}៛` : usdText(cents);
  // `bare`: only the red KHQR card, for pages that lay out the text around it themselves.
  if (bare) {
    return `<div class="khqr-card"><div class="khqr-head">KHQR</div>
      <div class="khqr-amount">${amount}</div>${riel && showUsd ? `<div class="khqr-usd">= ${usdText(cents)}</div>` : ''}
      <div class="khqr-code" role="img" aria-label="${esc(t('QR code to pay {amount}', { amount }))}">${svg}</div></div>`;
  }
  return `
  <div class="khqr"${poll && auto ? ` data-pay-poll="${esc(poll)}"` : ''}>
    <div class="khqr-card"><div class="khqr-head">KHQR</div>
      <div class="khqr-amount">${amount}</div>${riel && showUsd ? `<div class="khqr-usd">= ${usdText(cents)}</div>` : ''}
      <div class="khqr-code" role="img" aria-label="${esc(t('QR code to pay {amount}', { amount }))}">${svg}</div></div>
    <p>${scanText}</p>
    <p class="muted-sm">${t('This code works until {when}. After that, open this page again for a new one.', { when: esc(whenText(expires)) })}</p>
    ${auto && poll ? `<p class="khqr-wait" data-pay-wait><span class="spin" aria-hidden="true"></span>${t('Waiting for your payment. This page updates by itself.')}</p>` : ''}
  </div>`;
};

// Two-column auth layout: brand panel on the left, form card on the right.
const auth = (card) => `
    <div class="auth">
      <aside class="auth-brand" aria-hidden="true">
        <div class="auth-brand-inner">
          <img class="auth-logo" src="/logo.png" width="960" height="394" alt="">
          <p class="auth-tag">${t('Your digital products, delivered fast.')}</p>
          <ul class="auth-points">
            <li>${t('Codes and links arrive as soon as your order is paid')}</li>
            <li>${t('Pay with KHQR from any bank app')}</li>
            <li>${t('Shop in English or Khmer')}</li>
          </ul>
        </div>
      </aside>
      ${card}
    </div>`;

const googleButton = (enabled) => enabled ? `
  <div class="or"><span>${t('or')}</span></div>
  <a class="btn google" href="/auth/google">
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
    ${t('Continue with Google')}
  </a>` : '';

const views = {
  home: ({ user }) => user
    ? `
    <section class="card dash">
      <div class="dash-head">
        <span class="avatar" aria-hidden="true">${esc(initial(user.name || user.email))}</span>
        <div>
          <h1>${t('Welcome, {name}', { name: esc(user.name) })}</h1>
          <p class="status"><span class="dot" aria-hidden="true"></span>${t('You are logged in')}</p>
        </div>
      </div>
      <dl class="details">
        <div><dt>${t('Name')}</dt><dd>${esc(user.name)}</dd></div>
        <div><dt>${t('Email')}</dt><dd>${esc(user.email)}</dd></div>
      </dl>
      <p class="row">${user.is_admin
        ? `<a class="btn" href="/admin">${t('Open dashboard')}</a><a class="btn ghost" href="/shop">${t('View the shop')}</a>`
        : `<a class="btn" href="/shop">${t('Browse the shop')}</a><a class="btn ghost" href="/orders">${t('My orders')}</a>`}</p>
      <p class="muted">${t('This is a private page only logged-in users can see.')}</p>
    </section>`
    : `
    <section class="card hero">
      <div class="hero-logo"><img src="/logo.png" width="960" height="394" alt="${BRAND}"></div>
      <h1>${t('Welcome')}</h1>
      <p class="lead">${t('Create an account or log in to continue.')}</p>
      <p class="row center"><a class="btn" href="/shop">${t('Browse the shop')}</a><a class="btn ghost" href="/register">${t('Create account')}</a><a class="btn ghost" href="/login">${t('Log in')}</a></p>
    </section>`,

  register: ({ csrf, values = {}, errors = [], google }) => auth(`
    <section class="card">
      <h1>${t('Create account')}</h1>
      <p class="auth-sub">${t('Create an account to order and track your digital products.')}</p>
      ${errorList(errors)}
      <form method="post" action="/register" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('name', 'Name', 'text', values.name, 'autocomplete="name" required maxlength="80"')}
        ${field('email', 'Gmail address', 'email', values.email, 'autocomplete="email" required placeholder="you@gmail.com"')}
        ${field('phone', 'Phone number (optional)', 'tel', values.phone, 'autocomplete="tel" placeholder="012 345 678" inputmode="tel" maxlength="20"')}
        ${field('contact', 'Telegram username (optional)', 'text', values.contact, 'placeholder="@username" maxlength="100" autocomplete="off"')}
        ${field('password', 'Password (at least 8 characters)', 'password', '', 'autocomplete="new-password" required minlength="8" data-strength')}
        ${field('confirm', 'Confirm password', 'password', '', 'autocomplete="new-password" required')}
        <button class="btn full">${t('Create account')}</button>
      </form>
      ${googleButton(google)}
      <p class="muted">${t('Already have an account?')} <a href="/login">${t('Log in')}</a></p>
    </section>`),

  login: ({ csrf, values = {}, errors = [], google }) => auth(`
    <section class="card">
      <h1>${t('Log in')}</h1>
      <p class="auth-sub">${t('Welcome back. Log in to see your orders and shop faster.')}</p>
      ${errorList(errors)}
      <form method="post" action="/login" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('email', 'Email', 'email', values.email, 'autocomplete="email" required autofocus placeholder="you@gmail.com"')}
        ${field('password', 'Password', 'password', '', 'autocomplete="current-password" required')}
        <p class="right"><a href="/forgot">${t('Forgot password?')}</a></p>
        <button class="btn full">${t('Log in')}</button>
      </form>
      ${googleButton(google)}
      <p class="muted">${t('New here?')} <a href="/register">${t('Create an account')}</a></p>
    </section>`),

  // The second step of an admin login, after the password was right.
  loginCode: ({ csrf, errors = [] }) => auth(`
    <section class="card">
      <h1>${t('Enter your login code')}</h1>
      <p class="auth-sub">${t('Open your authenticator app (Google Authenticator, Microsoft Authenticator ...) and type the 6-digit code for SELLING KH.')}</p>
      ${errorList(errors)}
      <form method="post" action="/login/code" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('code', 'Login code', 'text', '', 'required autofocus autocomplete="one-time-code" maxlength="20" spellcheck="false" autocapitalize="off" placeholder="123456" class="code-input"')}
        <button class="btn full">${t('Log in')}</button>
      </form>
      <p class="muted-sm">${t('Lost your phone? Type one of your recovery codes (like k7m2-x9qp-4hcw) instead. Each works once.')}</p>
      <p class="muted"><a href="/login">${t('← Back to log in')}</a></p>
    </section>`),

  forgot: ({ csrf, values = {}, errors = [], sent }) => auth(`
    <section class="card">
      <h1>${t('Reset password')}</h1>
      ${sent
        ? `<p>${t("If an account exists for {email}, we've sent a link to reset the password. It works for 1 hour.", { email: `<strong>${esc(values.email)}</strong>` })}</p>
           <p class="muted">${t('Check your Gmail inbox and spam folder.')}</p>
           <p><a href="/login">${t('Back to log in')}</a></p>`
        : `${errorList(errors)}
           <p class="muted">${t("Enter your email and we'll send you a reset link.")}</p>
           <form method="post" action="/forgot" novalidate>
             <input type="hidden" name="_csrf" value="${esc(csrf)}">
             ${field('email', 'Email', 'email', values.email, 'autocomplete="email" required')}
             <button class="btn full">${t('Send reset link')}</button>
           </form>
           <p class="muted"><a href="/login">${t('Back to log in')}</a></p>`}
    </section>`),

  reset: ({ csrf, token, errors = [] }) => auth(`
    <section class="card">
      <h1>${t('Choose a new password')}</h1>
      ${errorList(errors)}
      <form method="post" action="/reset/${esc(token)}" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('password', 'New password (at least 8 characters)', 'password', '', 'autocomplete="new-password" required minlength="8" data-strength')}
        ${field('confirm', 'Confirm new password', 'password', '', 'autocomplete="new-password" required')}
        <button class="btn full">${t('Save new password')}</button>
      </form>
    </section>`),

  resetInvalid: () => `
    <section class="card solo">
      <h1>${t('Link expired')}</h1>
      <p>${t('This reset link is invalid, already used, or older than 1 hour.')}</p>
      <p><a class="btn" href="/forgot">${t('Send a new link')}</a></p>
    </section>`,

  // `heading` and `text` are English keys, translated here.
  // Waiting for a new customer to open the link in their email.
  verifyEmail: ({ u, csrf, next = '', errors = [], email = '' }) => `
    <section class="card solo verify-card">
      <div class="verify-icon" aria-hidden="true">✉️</div>
      <h1>${t('Confirm your email')}</h1>
      <p>${t('We sent a link to {email}. Open it to confirm your email, then you can check out and top up.', { email: `<strong>${esc(u.email)}</strong>` })}</p>
      <p class="muted-sm">${t('Not there? Check your spam or promotions folder. The link works for 48 hours.')}</p>
      ${errorList(errors)}
      <form method="post" action="/verify/resend">${csrfInput(csrf)}${next ? `<input type="hidden" name="next" value="${esc(next)}">` : ''}
        <button class="btn full">${t('Send the link again')}</button></form>
      <details class="verify-fix"${errors.length ? ' open' : ''}><summary>${t('Wrong email address? Fix it')}</summary>
        <form method="post" action="/verify/email" novalidate>${csrfInput(csrf)}
          ${field('email', 'Your correct email', 'email', email || u.email, 'required maxlength="254" autocomplete="email"')}
          <button class="btn ghost full">${t('Save and send the link')}</button></form>
      </details>
      ${next ? `<p class="muted-sm center">${t('Already confirmed it?')} <a href="${esc(next)}">${t('Continue')}</a></p>` : ''}
    </section>`,

  message: ({ heading, text }) => `
    <section class="card solo message-card"><h1>${esc(t(heading))}</h1><p>${esc(t(text))}</p>
      <p class="row"><a class="btn" href="/shop">${t('Browse the shop')}</a><a class="btn ghost" href="/">${t('Home')}</a></p></section>`,
};

// Errors arrive as English keys (or already-translated text) and are translated here.
function errorList(errors) {
  if (!errors.length) return '';
  return `<div class="flash error" role="alert">${icon('error')}<ul>${errors.map((e) => `<li>${esc(t(e))}</li>`).join('')}</ul></div>`;
}

// "← Newer · Page 2 of 5 · Older →" under a long list. `href(n)` gives the address of page n.
const pager = ({ page, pages, href }) => (pages > 1 ? `<nav class="pager" aria-label="${esc(t('Pages'))}">
  ${page > 1 ? `<a class="btn ghost small" href="${esc(href(page - 1))}">${t('← Newer')}</a>` : '<span></span>'}
  <span class="muted-sm">${t('Page {n} of {total}', { n: page, total: pages })}</span>
  ${page < pages ? `<a class="btn ghost small" href="${esc(href(page + 1))}">${t('Older →')}</a>` : '<span></span>'}
</nav>` : '');
// The page number asked for in ?page=, kept between 1 and the last page.
const pageOf = (raw, pages) => Math.min(Math.max(1, Number.parseInt(raw, 10) || 1), Math.max(1, pages));

module.exports = { pager, pageOf, layout, views, esc, field, errorList, safeNext, ICONS, backButton, fileField, proofForm, proofShot, qrBox };
