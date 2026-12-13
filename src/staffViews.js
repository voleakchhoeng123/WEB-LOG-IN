// HTML for Staff & Permissions: the staff list, the add / edit form, and "My account" for any staff member. Values go through esc().
const { esc, errorList, field, backButton } = require('./views');
const { t } = require('./i18n');
const { PERMISSIONS, ROLES, ROLE_ORDER, roleKey, roleLabel, permissionsOf } = require('./staff');
const { helpers: h } = require('./shopViews');

const { when, csrfInput } = h;
const permLabel = (key) => t((PERMISSIONS.find((p) => p.key === key) || { label: key }).label);

// My account: two-step login (a 6-digit code from a phone app after the password).
// States: off; setting up (QR on screen, waiting for the first code); just turned on or new codes (codes shown once); on.
function twoStep({ u, csrf, setup = null, codes = null, errors = [] }) {
  const left = (() => { try { return JSON.parse(u.totp_recovery || '[]').length; } catch { return 0; } })();
  const pw = field('current', 'Your password', 'password', '', 'required autocomplete="current-password"');
  let body;
  if (codes) {
    body = `<p><strong>${t('Save these recovery codes now.')}</strong> ${t('Each one lets you log in once if you lose your phone. They are shown only this time.')}</p>
      <ul class="recovery-codes">${codes.map((c) => `<li><code>${esc(c)}</code></li>`).join('')}</ul>
      <p class="row"><button type="button" class="btn ghost small" data-copy="${esc(codes.join('\n'))}" data-done="${esc(t('Copied'))}">${t('Copy all')}</button></p>
      <p class="muted-sm">${t('Write them on paper or keep them in a password manager. Not in an email or chat.')}</p>`;
  } else if (setup) {
    body = `${errorList(errors)}
      <ol class="steps-list">
        <li>${t('Install an authenticator app on your phone: Google Authenticator or Microsoft Authenticator (free).')}</li>
        <li>${t('In the app, add an account and scan this QR code:')}
          <div class="totp-qr" role="img" aria-label="${esc(t('QR code for your authenticator app'))}">${setup.svg}</div>
          <p class="muted-sm">${t('Cannot scan? Type this key instead:')} <code class="code-txt">${esc(setup.key)}</code></p></li>
        <li>${t('Type the 6-digit code the app shows, and your password, to finish.')}</li>
      </ol>
      <form method="post" action="/admin/my-account/2fa/confirm" novalidate>
        ${csrfInput(csrf)}
        ${field('code', 'Code from the app', 'text', '', 'required inputmode="numeric" autocomplete="one-time-code" maxlength="7" placeholder="123456" class="code-input"')}
        ${pw}
        <button class="btn">${t('Turn on two-step login')}</button>
      </form>`;
  } else if (u.totp_on_at) {
    body = `${errorList(errors)}
      <p>${t('On since {when}. After your password, you also type the code from your phone.', { when: esc(when(u.totp_on_at)) })}</p>
      <p class="muted-sm">${t('Recovery codes left: {n} of 8.', { n: left })}${left <= 2 ? ` <strong class="warn-text">${t('Make new ones soon.')}</strong>` : ''}</p>
      <form method="post" action="/admin/my-account/2fa/codes" novalidate class="stack-form">
        ${csrfInput(csrf)}${pw}
        <div class="row"><button class="btn ghost">${t('Make new recovery codes')}</button>
          <button class="btn ghost danger-txt" formaction="/admin/my-account/2fa/off">${t('Turn off two-step login')}</button></div>
      </form>`;
  } else {
    body = `${errorList(errors)}
      <p>${t('Protect the admin with a second step: after your password, you type a 6-digit code from an app on your phone. Someone who steals your password still cannot get in.')}</p>
      <form method="post" action="/admin/my-account/2fa/start">${csrfInput(csrf)}<button class="btn">${t('Set up two-step login')}</button></form>`;
  }
  return `<section class="card inv-card" id="two-step">
      <div class="shop-head"><h2>${t('Two-step login')}</h2>
        <span class="badge ${u.totp_on_at ? 'paid' : 'cancelled'}">${u.totp_on_at ? t('On') : t('Off')}</span></div>
      ${body}
    </section>`;
}

// A short sentence about what someone can open.
const accessSummary = (u) => {
  const perms = permissionsOf(u).filter((k) => k !== 'staff');
  if (roleKey(u) === 'owner') return t('Everything, including staff');
  return perms.length ? perms.map(permLabel).join(' · ') : t('Nothing yet');
};

const staffViews = {
  // ---------- the list ----------
  list: ({ staff, lastSignIn, meId }) => `
    ${backButton('/admin/more', t('← More'))}
    <div class="shop-head"><h1>${t('Staff & Permissions')}</h1>
      <div class="head-actions"><a class="btn small" href="/admin/staff/new">${t('Add staff')}</a></div></div>
    <p class="page-sub">${t('Choose who can sign in to the admin, and what each person may open and change.')}</p>
    <div class="card"><div class="table-wrap"><table>
      <thead><tr><th>${t('Name')}</th><th>${t('Role')}</th><th>${t('Can open')}</th><th>${t('Last sign-in')}</th><th>${t('Status')}</th></tr></thead>
      <tbody>${staff.map((u) => `<tr>
        <td><a href="/admin/staff/${u.id}">${esc(u.name)}</a>${u.id === meId ? ` <span class="tag">${t('You')}</span>` : ''}${u.totp_on_at ? ` <span class="tag auto" title="${esc(t('Two-step login is on'))}">🔒 ${t('Login code')}</span>` : ''}<div class="muted-sm">${esc(u.email)}</div></td>
        <td>${esc(t(roleLabel(u)))}</td>
        <td class="muted-sm">${esc(accessSummary(u))}</td>
        <td class="nowrap">${lastSignIn[u.id] ? esc(when(lastSignIn[u.id])) : '<span class="muted-sm">—</span>'}</td>
        <td>${u.suspended_at ? `<span class="badge cancelled">${t('Suspended')}</span>` : `<span class="badge paid">${t('Active')}</span>`}</td></tr>`).join('')}</tbody>
    </table></div></div>
    <section class="card inv-card">
      <h2>${t('Roles')}</h2>
      <ul class="role-help">${ROLE_ORDER.map((k) => `<li><strong>${esc(t(ROLES[k].label))}</strong> <span class="muted-sm">${esc(t(ROLES[k].blurb))}</span></li>`).join('')}</ul>
      <p class="muted-sm">${t('Only Owners can manage staff. There is always at least one active Owner.')}</p>
    </section>`,

  // ---------- add / edit ----------
  form: ({ u = null, values, errors = [], csrf, meId, passwordErrors = [] }) => {
    const editing = !!u;
    const isMe = editing && u.id === meId;
    const chosen = values.role;
    const presets = Object.fromEntries(Object.entries(ROLES).map(([k, r]) => [k, r.perms]));
    const roleOptions = [...ROLE_ORDER, 'custom'].map((k) => `<option value="${k}"${k === chosen ? ' selected' : ''}>${esc(t(k === 'custom' ? 'Custom' : ROLES[k].label))}</option>`).join('');
    return `
    ${backButton('/admin/staff', t('← Staff'))}
    <div class="narrow-col">
    <section class="card inv-card">
      <h1>${editing ? esc(u.name) : t('Add staff')}</h1>
      ${editing ? `<p class="page-sub">${esc(u.email)}${u.suspended_at ? ` · <span class="badge cancelled">${t('Suspended')}</span>` : ''}</p>` : ''}
      ${errorList(errors)}
      <form method="post" action="${editing ? `/admin/staff/${u.id}` : '/admin/staff'}" novalidate data-staff data-presets="${esc(JSON.stringify(presets))}">
        ${csrfInput(csrf)}
        ${field('name', 'Full name', 'text', values.name, 'required maxlength="80" autocomplete="off"')}
        ${editing ? '' : field('email', 'Email (they sign in with it)', 'email', values.email, 'required autocomplete="off"')}
        ${editing ? '' : `${field('password', 'First password (at least 8 characters)', 'password', '', 'required minlength="8" autocomplete="new-password"')}
        <p class="muted-sm">${t('Tell them this password in person. They can change it in My account.')}</p>`}
        ${isMe ? `<p class="muted-sm">${t('This is your own account. You cannot change your own role or access here, so you can never lock yourself out.')}</p>
          <input type="hidden" name="role" value="${esc(chosen)}">`
          : `<div class="field"><label for="role">${t('Role')}</label><select id="role" name="role">${roleOptions}</select></div>
        <fieldset class="perm-box"><legend>${t('What this person can open')}</legend>
          ${PERMISSIONS.map((p) => `<label class="check"><input type="checkbox" name="perm_${p.key}" value="1"${(values.perms || []).includes(p.key) ? ' checked' : ''}${chosen === 'custom' ? '' : ' disabled'}> ${esc(t(p.label))}</label>`).join('')}
          <p class="muted-sm">${t('Pick a role to use its usual access, or choose Custom to tick exactly what you want.')}</p>
        </fieldset>`}
        <button class="btn full">${editing ? t('Save changes') : t('Create staff account')}</button>
      </form>
    </section>
    ${editing ? `
    <section class="card inv-card">
      <h2>${t('Set a new password')}</h2>
      ${errorList(passwordErrors)}
      <form method="post" action="/admin/staff/${u.id}/password" novalidate>
        ${csrfInput(csrf)}
        ${field('password', 'New password (at least 8 characters)', 'password', '', 'required minlength="8" autocomplete="new-password"')}
        <button class="btn ghost mt-sm">${t('Set password')}</button>
      </form>
      <p class="muted-sm">${t('They are signed out everywhere and use this password next time.')}</p>
    </section>
    ${!isMe && u.totp_on_at ? `<section class="card inv-card">
      <h2>${t('Two-step login')}</h2>
      <p class="muted-sm">${t('On since {when}. If they lost their phone and their recovery codes, turn it off here; they can sign in with their password and turn it on again with a new phone.', { when: esc(when(u.totp_on_at)) })}</p>
      <form method="post" action="/admin/staff/${u.id}/2fa-off">${csrfInput(csrf)}<button class="btn ghost">${t('Turn off their login code')}</button></form>
    </section>` : ''}
    ${isMe ? '' : `<section class="card inv-card">
      <h2>${u.suspended_at ? t('Let this person sign in again') : t('Stop this person signing in')}</h2>
      ${u.suspended_at
        ? `<form method="post" action="/admin/staff/${u.id}/reactivate">${csrfInput(csrf)}<button class="btn">${t('Reactivate')}</button></form>`
        : `<p class="muted-sm">${t('They are signed out at once and cannot sign in until you reactivate them. Their past work stays in the Activity Logs.')}</p>
           <form method="post" action="/admin/staff/${u.id}/suspend">${csrfInput(csrf)}<button class="btn danger">${t('Suspend')}</button></form>`}
    </section>`}` : ''}
    </div>`;
  },

  // ---------- My account (any staff member) ----------
  mine: ({ u, errors = [], csrf, twofa = {} }) => `
    ${backButton('/admin/more', t('← More'))}
    <h1>${t('My account')}</h1>
    <section class="card inv-card">
      <dl class="info-grid">
        <div><dt>${t('Name')}</dt><dd>${esc(u.name)}</dd></div>
        <div><dt>${t('Email')}</dt><dd>${esc(u.email)}</dd></div>
        <div><dt>${t('Role')}</dt><dd>${esc(t(roleLabel(u)))}</dd></div>
        <div><dt>${t('Can open')}</dt><dd>${esc(accessSummary(u))}</dd></div>
      </dl>
    </section>
    <section class="card inv-card">
      <h2>${t('Change my password')}</h2>
      ${errorList(errors)}
      <form method="post" action="/admin/my-account/password" novalidate>
        ${csrfInput(csrf)}
        ${field('current', 'Current password', 'password', '', 'required autocomplete="current-password"')}
        ${field('password', 'New password (at least 8 characters)', 'password', '', 'required minlength="8" autocomplete="new-password" data-strength')}
        ${field('confirm', 'Confirm new password', 'password', '', 'required autocomplete="new-password"')}
        <button class="btn">${t('Change password')}</button>
      </form>
      <p class="muted-sm">${t('Changing it logs you out of your other devices.')}</p>
    </section>
    ${twoStep({ u, csrf, ...twofa })}`,
};

module.exports = { staffViews };
