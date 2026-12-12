// Small HTML templates. Every value is escaped with esc() before it goes in the page.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function layout({ title, body, user, flash }) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${esc(title)} · Web Login</title>
  <link rel="icon" href="/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/style.css">
</head>
<body>
  <header class="top">
    <a class="brand" href="/">Web Login</a>
    <nav>${user
      ? `<span class="who">${esc(user.email)}</span>
         <form method="post" action="/logout" class="inline">
           <input type="hidden" name="_csrf" value="${esc(user.csrf)}">
           <button class="link">Log out</button>
         </form>`
      : `<a href="/login">Log in</a><a href="/register" class="btn small">Sign up</a>`}
    </nav>
  </header>
  <main>
    ${flash ? `<div class="flash ${esc(flash.type)}" role="status">${esc(flash.text)}</div>` : ''}
    ${body}
  </main>
</body>
</html>`;
}

const field = (name, label, type = 'text', value = '', extra = '') => `
  <label for="${name}">${esc(label)}</label>
  <input id="${name}" name="${name}" type="${type}" value="${esc(value)}" ${extra}>`;

const googleButton = (enabled) => enabled ? `
  <div class="or"><span>or</span></div>
  <a class="btn google" href="/auth/google">
    <svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-7.9l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>
    Continue with Google
  </a>` : '';

const views = {
  home: ({ user }) => `
    <section class="card">
      <h1>Welcome${user ? `, ${esc(user.name)}` : ''}</h1>
      ${user
        ? `<p>You are logged in as <strong>${esc(user.email)}</strong>.</p>
           <p>This is a private page only logged-in users can see.</p>`
        : `<p>Create an account or log in to continue.</p>
           <p class="row"><a class="btn" href="/register">Create account</a><a class="btn ghost" href="/login">Log in</a></p>`}
    </section>`,

  register: ({ csrf, values = {}, errors = [], google }) => `
    <section class="card">
      <h1>Create account</h1>
      ${errorList(errors)}
      <form method="post" action="/register" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('name', 'Name', 'text', values.name, 'autocomplete="name" required maxlength="80"')}
        ${field('email', 'Gmail address', 'email', values.email, 'autocomplete="email" required placeholder="you@gmail.com"')}
        ${field('password', 'Password (at least 8 characters)', 'password', '', 'autocomplete="new-password" required minlength="8"')}
        ${field('confirm', 'Confirm password', 'password', '', 'autocomplete="new-password" required')}
        <button class="btn full">Create account</button>
      </form>
      ${googleButton(google)}
      <p class="muted">Already have an account? <a href="/login">Log in</a></p>
    </section>`,

  login: ({ csrf, values = {}, errors = [], google }) => `
    <section class="card">
      <h1>Log in</h1>
      ${errorList(errors)}
      <form method="post" action="/login" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('email', 'Email', 'email', values.email, 'autocomplete="email" required')}
        ${field('password', 'Password', 'password', '', 'autocomplete="current-password" required')}
        <p class="right"><a href="/forgot">Forgot password?</a></p>
        <button class="btn full">Log in</button>
      </form>
      ${googleButton(google)}
      <p class="muted">New here? <a href="/register">Create an account</a></p>
    </section>`,

  forgot: ({ csrf, values = {}, errors = [], sent }) => `
    <section class="card">
      <h1>Reset password</h1>
      ${sent
        ? `<p>If an account exists for <strong>${esc(values.email)}</strong>, we've sent a link to reset the password. It works for 1 hour.</p>
           <p class="muted">Check your Gmail inbox and spam folder.</p>
           <p><a href="/login">Back to log in</a></p>`
        : `${errorList(errors)}
           <p class="muted">Enter your email and we'll send you a reset link.</p>
           <form method="post" action="/forgot" novalidate>
             <input type="hidden" name="_csrf" value="${esc(csrf)}">
             ${field('email', 'Email', 'email', values.email, 'autocomplete="email" required')}
             <button class="btn full">Send reset link</button>
           </form>
           <p class="muted"><a href="/login">Back to log in</a></p>`}
    </section>`,

  reset: ({ csrf, token, errors = [] }) => `
    <section class="card">
      <h1>Choose a new password</h1>
      ${errorList(errors)}
      <form method="post" action="/reset/${esc(token)}" novalidate>
        <input type="hidden" name="_csrf" value="${esc(csrf)}">
        ${field('password', 'New password (at least 8 characters)', 'password', '', 'autocomplete="new-password" required minlength="8"')}
        ${field('confirm', 'Confirm new password', 'password', '', 'autocomplete="new-password" required')}
        <button class="btn full">Save new password</button>
      </form>
    </section>`,

  resetInvalid: () => `
    <section class="card">
      <h1>Link expired</h1>
      <p>This reset link is invalid, already used, or older than 1 hour.</p>
      <p><a class="btn" href="/forgot">Send a new link</a></p>
    </section>`,

  message: ({ heading, text }) => `
    <section class="card"><h1>${esc(heading)}</h1><p>${esc(text)}</p><p><a href="/">Home</a></p></section>`,
};

function errorList(errors) {
  if (!errors.length) return '';
  return `<div class="flash error" role="alert"><ul>${errors.map((e) => `<li>${esc(e)}</li>`).join('')}</ul></div>`;
}

module.exports = { layout, views, esc };
