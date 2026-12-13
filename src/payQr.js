// The shop's own KHQR pictures, one per bank-transfer method (ACLEDA, ABA, Wing): the QR the bank app shows under
// "Receive money". Customers scan it, type the amount the shop shows, pay and upload a screenshot; the shop checks it.
// Kept in the database (so backups include it) and shown at /pay-qr/<method>.
const multer = require('multer');
const { detect, runWith } = require('./i18n');
const { sniff } = require('./proofs');

const MAX_QR = 5 * 1024 * 1024;
const METHODS = ['aba', 'wing', 'acleda'];
const NOT_A_PICTURE = 'Please choose a picture (JPG, PNG or WebP).';

// Reads the Payments form when it carries QR pictures. Signed-in admins only, only on that address.
function payQrParser(onTooBig) {
  const parse = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_QR, files: METHODS.length, fields: 40, fieldSize: 4096, parts: 48 } })
    .fields(METHODS.map((m) => ({ name: `${m}_qr`, maxCount: 1 })));
  return (req, res, next) => {
    if (req.method !== 'POST' || req.path !== '/admin/payments' || !req.is('multipart/form-data')) return next();
    if (!req.session.userId || !req.session.adminLogin) return next();
    parse(req, res, (err) => (err ? runWith(detect(req), () => onTooBig(req, res)) : next()));
  };
}

function createPayQr(db) {
  const fileOf = (req, m) => req.files?.[`${m}_qr`]?.[0];
  // Checks every picture first, so a bad file never leaves the settings half saved.
  const check = (req) => (METHODS.some((m) => { const f = fileOf(req, m); return f && f.size > 0 && !sniff(f.buffer); }) ? NOT_A_PICTURE : null);
  // Saves new pictures and removes the ones ticked for removal. Returns the methods that changed.
  function apply(req) {
    const changed = [];
    for (const m of METHODS) {
      const f = fileOf(req, m);
      if (f && f.size > 0) {
        db.prepare(`INSERT INTO pay_qr (method, mime, data, updated_at) VALUES (?, ?, ?, ?)
          ON CONFLICT(method) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`).run(m, sniff(f.buffer), f.buffer, Date.now());
        changed.push(m);
      } else if (req.body?.[`${m}_qr_remove`] === '1' && db.prepare('DELETE FROM pay_qr WHERE method = ?').run(m).changes) {
        changed.push(m);
      }
    }
    return changed;
  }
  const get = (m) => db.prepare('SELECT * FROM pay_qr WHERE method = ?').get(m);
  // { acleda: '/pay-qr/acleda?v=...' } for the methods that have a picture.
  const urls = () => Object.fromEntries(db.prepare('SELECT method, updated_at FROM pay_qr').all().map((r) => [r.method, `/pay-qr/${r.method}?v=${r.updated_at}`]));
  return { check, apply, get, urls };
}

function registerPayQr(app, { payQr }) {
  app.get('/pay-qr/:method', (req, res) => {
    const q = METHODS.includes(req.params.method) && payQr.get(req.params.method);
    if (!q) return res.status(404).type('text').send('Not found');
    res.set({ 'Content-Type': q.mime, 'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(q.data));
  });
}

module.exports = { payQrParser, createPayQr, registerPayQr, MAX_QR, METHODS };
