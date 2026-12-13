// The Staff & Permissions pages. Only Owners may open /admin/staff (see staff.js); My account is for every staff member.
const bcrypt = require('bcryptjs');
const { t } = require('./i18n');
const { staffViews: sv } = require('./staffViews');
const { PERMISSIONS, ALL, ROLES, ROLE_ORDER, roleKey, isOwner, permissionsOf } = require('./staff');
const twofa = require('./twofa');
const { qrSvg } = require('./khqr');

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function registerStaff(app, { db, render, csrfToken, flash, requireAdmin, tx, toId, text, notFound, activity, limiter, bcryptRounds = 12 }) {
  const one = (sql, ...a) => db.prepare(sql).get(...a);
  const all = (sql, ...a) => db.prepare(sql).all(...a);

  const staffById = (id) => (id ? one('SELECT * FROM users WHERE id = ? AND is_admin = 1', id) : undefined);
  // How many Owners can still sign in. The last one can never be demoted or suspended.
  const activeOwners = () => one("SELECT COUNT(*) AS n FROM users WHERE is_admin = 1 AND suspended_at IS NULL AND (staff_role IS NULL OR staff_role = 'owner')").n;
  const isLastOwner = (u) => isOwner(u) && !u.suspended_at && activeOwners() <= 1;

  // What the form said about role and access -> what to store. Returns { role, permissions } or { error }.
  function readAccess(body) {
    const role = text(body.role);
    if (![...ROLE_ORDER, 'custom'].includes(role)) return { error: 'Please choose a role.' };
    if (role === 'owner') return { role, permissions: null };
    if (role !== 'custom') return { role, permissions: ROLES[role].perms.join(',') };
    const picked = ALL.filter((k) => body[`perm_${k}`] === '1');
    if (!picked.length) return { error: 'Pick at least one thing this person can open.' };
    return { role, permissions: picked.join(',') };
  }
  const permsForForm = (role, body) => (role === 'custom' ? ALL.filter((k) => body?.[`perm_${k}`] === '1') : (ROLES[role]?.perms || []).filter((k) => k !== 'staff'));

  // ---------- list ----------
  app.get('/admin/staff', requireAdmin, (req, res) => {
    const staff = all('SELECT * FROM users WHERE is_admin = 1 ORDER BY (staff_role IS NULL OR staff_role = \'owner\') DESC, id');
    const last = Object.fromEntries(all("SELECT admin_id, MAX(created_at) AS at FROM activity_log WHERE action = 'admin.login' GROUP BY admin_id").map((r) => [r.admin_id, r.at]));
    res.send(render(req, 'Staff & Permissions', sv.list({ staff, lastSignIn: last, meId: req.user.id })));
  });

  // ---------- add ----------
  app.get('/admin/staff/new', requireAdmin, (req, res) =>
    res.send(render(req, 'Add staff', sv.form({ values: { name: '', email: '', role: 'support', perms: permsForForm('support') }, csrf: csrfToken(req), meId: req.user.id }))));

  app.post('/admin/staff', limiter(20), requireAdmin, async (req, res) => {
    const v = { name: text(req.body.name), email: text(req.body.email).toLowerCase(), role: text(req.body.role), perms: [] };
    const password = String(req.body.password || '');
    const errors = [];
    if (!v.name || v.name.length > 80) errors.push('Please enter their full name (up to 80 characters).');
    if (!EMAIL_RE.test(v.email) || v.email.length > 254) errors.push('Please enter a valid email address.');
    else if (one('SELECT 1 FROM users WHERE email = ?', v.email)) errors.push('An account with this email already exists.');
    if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password.length > 72) errors.push('Password must be 72 characters or fewer.');
    const access = readAccess(req.body);
    if (access.error) errors.push(access.error);
    v.perms = permsForForm(v.role, req.body);
    if (errors.length) {
      return res.status(400).send(render(req, 'Add staff', sv.form({ values: v, errors, csrf: csrfToken(req), meId: req.user.id })));
    }
    const hash = await bcrypt.hash(password, bcryptRounds);
    const { lastInsertRowid } = db.prepare('INSERT INTO users (email, name, password_hash, created_at, is_admin, staff_role, permissions) VALUES (?, ?, ?, ?, 1, ?, ?)')
      .run(v.email, v.name, hash, Date.now(), access.role, access.permissions);
    activity.log(req.user.id, 'staff.created', { email: v.email, role: access.role === 'custom' ? 'Custom' : ROLES[access.role].label });
    flash(req, 'success', t('{email} can now sign in as staff.', { email: v.email }));
    res.redirect(`/admin/staff/${Number(lastInsertRowid)}`);
  });

  // ---------- one person ----------
  const pageOf = (req, res, u, extra = {}, status = 200) => {
    const role = roleKey(u);
    const values = extra.values || { name: u.name, role, perms: role === 'custom' || role === 'owner' ? permsOf(u) : (permissionsOf(u)).filter((k) => k !== 'staff') };
    res.status(status).send(render(req, u.name, sv.form({ u, values, csrf: csrfToken(req), meId: req.user.id, ...extra })));
  };
  const permsOf = (u) => permissionsOf(u).filter((k) => k !== 'staff');

  app.get('/admin/staff/:id', requireAdmin, (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    pageOf(req, res, u);
  });

  app.post('/admin/staff/:id', requireAdmin, (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    const me = u.id === req.user.id;
    const name = text(req.body.name);
    const errors = [];
    if (!name || name.length > 80) errors.push('Please enter their full name (up to 80 characters).');
    let access = { role: roleKey(u) === 'custom' ? 'custom' : roleKey(u), permissions: u.permissions ?? null };
    if (!me) { // nobody can change their own role: no accidental lock-out
      access = readAccess(req.body);
      if (access.error) errors.push(access.error);
      else if (isLastOwner(u) && access.role !== 'owner') errors.push('There must always be at least one active Owner.');
    }
    if (errors.length) {
      const role = text(req.body.role) || roleKey(u);
      return pageOf(req, res, u, { values: { name, role, perms: permsForForm(role, req.body) }, errors }, 400);
    }
    db.prepare('UPDATE users SET name = ?, staff_role = ?, permissions = ? WHERE id = ?').run(name, access.role === 'owner' && !u.staff_role ? null : access.role, access.permissions, u.id);
    activity.log(req.user.id, 'staff.updated', { email: u.email, role: access.role === 'custom' ? 'Custom' : ROLES[access.role].label });
    flash(req, 'success', t('Saved.'));
    res.redirect(`/admin/staff/${u.id}`);
  });

  // ---------- suspend / reactivate / password ----------
  app.post('/admin/staff/:id/suspend', requireAdmin, (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    if (u.id === req.user.id) { flash(req, 'error', t('You cannot suspend your own account.')); return res.redirect(`/admin/staff/${u.id}`); }
    if (isLastOwner(u)) { flash(req, 'error', t('There must always be at least one active Owner.')); return res.redirect(`/admin/staff/${u.id}`); }
    if (!u.suspended_at) {
      tx(() => {
        db.prepare('UPDATE users SET suspended_at = ? WHERE id = ? AND is_admin = 1').run(Date.now(), u.id);
        db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(u.id);
      });
      activity.log(req.user.id, 'staff.suspended', { email: u.email });
      flash(req, 'success', t('{email} is suspended and signed out.', { email: u.email }));
    }
    res.redirect(`/admin/staff/${u.id}`);
  });

  app.post('/admin/staff/:id/reactivate', requireAdmin, (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    if (u.suspended_at) {
      db.prepare('UPDATE users SET suspended_at = NULL WHERE id = ? AND is_admin = 1').run(u.id);
      activity.log(req.user.id, 'staff.reactivated', { email: u.email });
      flash(req, 'success', t('{email} can sign in again.', { email: u.email }));
    }
    res.redirect(`/admin/staff/${u.id}`);
  });

  app.post('/admin/staff/:id/password', limiter(20), requireAdmin, async (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    if (u.id === req.user.id) return res.redirect('/admin/my-account'); // your own password goes through My account (it asks for the current one)
    const password = String(req.body.password || '');
    const errors = [];
    if (password.length < 8) errors.push('Password must be at least 8 characters.');
    if (password.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (errors.length) return pageOf(req, res, u, { passwordErrors: errors }, 400);
    const hash = await bcrypt.hash(password, bcryptRounds);
    tx(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, u.id);
      db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ?").run(u.id);
    });
    activity.log(req.user.id, 'staff.password', { email: u.email });
    flash(req, 'success', t('A new password is set for {email}.', { email: u.email }));
    res.redirect(`/admin/staff/${u.id}`);
  });

  // ---------- My account: every staff member ----------
  const minePage = (req, res, twofaState = {}, status = 200) => res.status(status).send(render(req, 'My account',
    sv.mine({ u: one('SELECT * FROM users WHERE id = ?', req.user.id), csrf: csrfToken(req), twofa: twofaState })));
  app.get('/admin/my-account', requireAdmin, (req, res) => minePage(req, res));

  // ---------- Two-step login for your own account ----------
  const passwordOk = async (req) => {
    const u = one('SELECT * FROM users WHERE id = ?', req.user.id);
    return !!u.password_hash && bcrypt.compare(String(req.body.current || ''), u.password_hash);
  };
  // The QR code and key for the secret waiting in this session (it is only saved once the first code is right).
  const setupState = async (req, errors = []) => {
    const secret = req.session.totpSetup;
    return { setup: { svg: await qrSvg(twofa.otpauthUrl(secret, req.user.email)), key: twofa.groupSecret(secret) }, errors };
  };
  app.post('/admin/my-account/2fa/start', limiter(20), requireAdmin, async (req, res) => {
    if (req.user.totp_on_at) return res.redirect('/admin/my-account#two-step');
    req.session.totpSetup = twofa.newSecret();
    minePage(req, res, await setupState(req));
  });
  app.post('/admin/my-account/2fa/confirm', limiter(20), requireAdmin, async (req, res) => {
    if (req.user.totp_on_at || !req.session.totpSetup) return res.redirect('/admin/my-account#two-step');
    const errors = [];
    if (!(await passwordOk(req))) errors.push('Your current password is not correct.');
    const step = twofa.verify(req.session.totpSetup, req.body.code);
    if (step === null) errors.push('That code is not right. Check the time on your phone and try the newest code.');
    if (errors.length) return minePage(req, res, await setupState(req, errors), 400);
    const codes = twofa.newRecoveryCodes();
    db.prepare('UPDATE users SET totp_secret = ?, totp_on_at = ?, totp_last_step = ?, totp_recovery = ? WHERE id = ?')
      .run(req.session.totpSetup, Date.now(), step, JSON.stringify(codes.map(twofa.hashCode)), req.user.id);
    delete req.session.totpSetup;
    activity.log(req.user.id, 'staff.2fa_on', { email: req.user.email });
    flash(req, 'success', t('Two-step login is on. From now on you also type the code from your phone.'));
    minePage(req, res, { codes });
  });
  app.post('/admin/my-account/2fa/codes', limiter(20), requireAdmin, async (req, res) => {
    if (!req.user.totp_on_at) return res.redirect('/admin/my-account#two-step');
    if (!(await passwordOk(req))) return minePage(req, res, { errors: ['Your current password is not correct.'] }, 400);
    const codes = twofa.newRecoveryCodes();
    db.prepare('UPDATE users SET totp_recovery = ? WHERE id = ?').run(JSON.stringify(codes.map(twofa.hashCode)), req.user.id);
    activity.log(req.user.id, 'staff.2fa_codes', { email: req.user.email });
    flash(req, 'success', t('New recovery codes made. The old ones no longer work.'));
    minePage(req, res, { codes });
  });
  app.post('/admin/my-account/2fa/off', limiter(20), requireAdmin, async (req, res) => {
    if (!req.user.totp_on_at) return res.redirect('/admin/my-account#two-step');
    if (!(await passwordOk(req))) return minePage(req, res, { errors: ['Your current password is not correct.'] }, 400);
    db.prepare("UPDATE users SET totp_secret = NULL, totp_on_at = NULL, totp_last_step = 0, totp_recovery = '[]' WHERE id = ?").run(req.user.id);
    activity.log(req.user.id, 'staff.2fa_off', { email: req.user.email });
    flash(req, 'success', t('Two-step login is off. Only your password is asked now.'));
    res.redirect('/admin/my-account#two-step');
  });
  // An Owner helps a staff member who lost their phone (and their recovery codes).
  app.post('/admin/staff/:id/2fa-off', requireAdmin, (req, res) => {
    const u = staffById(toId(req.params.id));
    if (!u) return notFound(req, res);
    if (u.id === req.user.id) return res.redirect('/admin/my-account#two-step');
    if (u.totp_on_at) {
      db.prepare("UPDATE users SET totp_secret = NULL, totp_on_at = NULL, totp_last_step = 0, totp_recovery = '[]' WHERE id = ?").run(u.id);
      activity.log(req.user.id, 'staff.2fa_off', { email: u.email });
      flash(req, 'success', t('Two-step login is off for {email}. They can sign in with their password and turn it on again.', { email: u.email }));
    }
    res.redirect(`/admin/staff/${u.id}`);
  });

  app.post('/admin/my-account/password', limiter(10), requireAdmin, async (req, res) => {
    const u = one('SELECT * FROM users WHERE id = ?', req.user.id);
    const current = String(req.body.current || '');
    const next = String(req.body.password || '');
    const errors = [];
    if (!u.password_hash || !(await bcrypt.compare(current, u.password_hash))) errors.push('Your current password is not correct.');
    if (next.length < 8) errors.push('Password must be at least 8 characters.');
    if (next.length > 72) errors.push('Password must be 72 characters or fewer.');
    if (next !== String(req.body.confirm || '')) errors.push('Passwords do not match.');
    if (errors.length) return res.status(400).send(render(req, 'My account', sv.mine({ u: req.user, errors, csrf: csrfToken(req) }))); // password form errors
    const hash = await bcrypt.hash(next, bcryptRounds);
    tx(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(hash, u.id);
      db.prepare("DELETE FROM sessions WHERE json_extract(data, '$.userId') = ? AND sid != ?").run(u.id, req.sessionID);
    });
    activity.log(req.user.id, 'staff.password', { email: u.email });
    flash(req, 'success', t('Your password was changed.'));
    res.redirect('/admin/my-account');
  });
}

module.exports = { registerStaff };
