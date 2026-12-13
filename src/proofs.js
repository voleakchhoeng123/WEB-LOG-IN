// Payment screenshots. A customer can attach one to an unpaid order or a waiting top-up request. The picture is kept in
// the database (so backups include it) and only that customer and permitted staff can open it.
const multer = require('multer');
const { t, detect, runWith } = require('./i18n');
const { can } = require('./staff');

const MAX_PROOF = 5 * 1024 * 1024;
const UPLOAD_PATHS = /^\/(orders\/\d+\/proof|wallet\/topup|wallet\/requests\/\d+\/proof)\/?$/;
const EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };
const NOT_A_PICTURE = 'Please choose a picture (JPG, PNG or WebP).';

// The type is read from the file's first bytes; what the browser claims is ignored.
function sniff(b) {
  if (!b || b.length < 12) return null;
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

// Reads an uploaded form, for signed-in customers on the upload addresses only. Must run before the CSRF check
// (which needs the form fields) and before the language is set (the parser answers from a callback).
function uploadParser(onTooBig) {
  const parse = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PROOF, files: 1, fields: 10, fieldSize: 2000, parts: 12 } }).single('proof');
  return (req, res, next) => {
    if (req.method !== 'POST' || !UPLOAD_PATHS.test(req.path) || !req.is('multipart/form-data')) return next();
    if (!req.session.userId || req.session.adminLogin) return next();
    parse(req, res, (err) => (err ? runWith(detect(req), () => onTooBig(req, res)) : next()));
  };
}

function createProofs(db) {
  const meta = 'SELECT id, user_id, order_id, topup_id, mime, created_at FROM payment_proofs';
  const ofOrder = (id) => db.prepare(`${meta} WHERE order_id = ?`).get(id);
  const ofTopup = (id) => db.prepare(`${meta} WHERE topup_id = ?`).get(id);
  // One picture per order or request: a new one replaces the old. `first` says there was none before.
  function save({ userId, orderId = null, topupId = null, file }) {
    const mime = sniff(file?.buffer);
    if (!mime) return { error: NOT_A_PICTURE };
    const first = !(orderId ? ofOrder(orderId) : ofTopup(topupId));
    db.prepare(`DELETE FROM payment_proofs WHERE ${orderId ? 'order_id' : 'topup_id'} = ?`).run(orderId || topupId);
    db.prepare('INSERT INTO payment_proofs (user_id, order_id, topup_id, mime, data, created_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(userId, orderId, topupId, mime, file.buffer, Date.now());
    return { first };
  }
  const full = (id) => db.prepare('SELECT * FROM payment_proofs WHERE id = ?').get(id);
  return { ofOrder, ofTopup, save, full };
}

function registerProofs(app, { db, proofs, notifier, flash, limiter, requireUser, notAdmin, notFound, toId }) {
  const upload = (req, res, target, back, kind) => {
    if (!req.file) { flash(req, 'error', t(NOT_A_PICTURE)); return res.redirect(back); }
    const saved = proofs.save({ userId: req.user.id, file: req.file, ...target });
    if (saved.error) flash(req, 'error', t(saved.error));
    else {
      if (saved.first) notifier.queue(kind, target.orderId || target.topupId);
      flash(req, 'success', t('Thank you! We got your screenshot. The shop will check it.'));
    }
    res.redirect(back);
  };

  app.post('/orders/:id/proof', limiter(20), requireUser, notAdmin, (req, res) => {
    const o = toId(req.params.id) && db.prepare('SELECT * FROM orders WHERE id = ? AND user_id = ?').get(toId(req.params.id), req.user.id);
    if (!o) return notFound(req, res);
    if (o.status !== 'pending' || ['cod', 'wallet'].includes(o.payment_method)) {
      flash(req, 'error', t('This order is not waiting for a payment.'));
      return res.redirect(`/orders/${o.id}`);
    }
    upload(req, res, { orderId: o.id }, `/orders/${o.id}`, 'proof');
  });

  app.post('/wallet/requests/:id/proof', limiter(20), requireUser, notAdmin, (req, res) => {
    const r = toId(req.params.id) && db.prepare("SELECT * FROM topup_requests WHERE id = ? AND user_id = ? AND status = 'pending'").get(toId(req.params.id), req.user.id);
    if (!r) return notFound(req, res);
    upload(req, res, { topupId: r.id }, '/wallet', 'topupproof');
  });

  app.get('/proofs/:id', requireUser, (req, res) => {
    const p = toId(req.params.id) && proofs.full(toId(req.params.id));
    const allowed = p && (p.user_id === req.user.id
      || (req.user.is_admin && (can(req.user, 'payments') || (p.order_id && can(req.user, 'orders')))));
    if (!allowed) return notFound(req, res);
    res.set({ 'Content-Type': p.mime, 'Cache-Control': 'private, no-store',
      'Content-Disposition': `inline; filename="payment-${p.id}.${EXT[p.mime] || 'img'}"` });
    res.send(Buffer.from(p.data));
  });
}

module.exports = { createProofs, registerProofs, uploadParser, sniff, MAX_PROOF };
