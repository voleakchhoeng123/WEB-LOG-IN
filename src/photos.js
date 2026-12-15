// Product photos. The admin picks a picture on the product form; it is kept in the database (so backups include it)
// and shown to everyone at /photos/<product id>. The address carries the upload time, so a new photo is never hidden
// by an old copy in a browser cache.
const multer = require('multer');
const { detect, runWith } = require('./i18n');
const { sniff } = require('./proofs');

const MAX_PHOTO = 5 * 1024 * 1024;
const FORM_PATHS = /^\/admin\/products(\/\d+)?\/?$/; // the new-product form and the edit form
const QUICK_PATH = /^\/admin\/products\/quick-edit\/?$/; // every product on one page: one photo per row (photo_<id>)
const QUICK_MAX_FILES = 20;
const NOT_A_PICTURE = 'Please choose a picture (JPG, PNG or WebP).';

// Reads the product form when it carries a photo. Signed-in admins only, and only on the product form addresses.
// The form can also hold a long pasted list of links or codes, hence the large text limit.
function photoParser(onTooBig) {
  const parse = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO, files: 1, fields: 30, fieldSize: 2 * 1024 * 1024, parts: 32 } }).single('photo');
  // Quick edit: many short fields (price, cost, stock per product) and up to QUICK_MAX_FILES photos.
  const parseQuick = multer({ storage: multer.memoryStorage(), limits: { fileSize: MAX_PHOTO, files: QUICK_MAX_FILES, fields: 4000, fieldSize: 200, parts: 4100 } }).any();
  return (req, res, next) => {
    if (req.method !== 'POST' || !req.is('multipart/form-data')) return next();
    const quick = QUICK_PATH.test(req.path);
    if (!quick && !FORM_PATHS.test(req.path)) return next();
    if (!req.session.userId || !req.session.adminLogin) return next();
    (quick ? parseQuick : parse)(req, res, (err) => (err ? runWith(detect(req), () => onTooBig(req, res)) : next()));
  };
}

function createPhotos(db) {
  // Checks the picture without saving it, so a bad file never leaves a half-saved product behind.
  const check = (file) => (file && file.size > 0 && !sniff(file.buffer) ? NOT_A_PICTURE : null);
  function save(productId, file) {
    const mime = sniff(file?.buffer);
    if (!mime) return { error: NOT_A_PICTURE };
    const now = Date.now();
    db.prepare(`INSERT INTO product_photos (product_id, mime, data, updated_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(product_id) DO UPDATE SET mime = excluded.mime, data = excluded.data, updated_at = excluded.updated_at`).run(productId, mime, file.buffer, now);
    db.prepare('UPDATE products SET photo_at = ? WHERE id = ?').run(now, productId);
    return { ok: true };
  }
  function remove(productId) {
    db.prepare('DELETE FROM product_photos WHERE product_id = ?').run(productId);
    db.prepare('UPDATE products SET photo_at = NULL WHERE id = ?').run(productId);
  }
  const get = (productId) => db.prepare('SELECT * FROM product_photos WHERE product_id = ?').get(productId);
  return { check, save, remove, get };
}

function registerPhotos(app, { photos }) {
  app.get('/photos/:id', (req, res) => {
    const id = /^\d{1,9}$/.test(req.params.id) ? Number(req.params.id) : 0;
    const p = id && photos.get(id);
    if (!p) return res.status(404).type('text').send('Not found');
    // A changed photo gets a new address (?v=...), so this copy can be kept for a long time.
    res.set({ 'Content-Type': p.mime, 'Cache-Control': req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff' });
    res.send(Buffer.from(p.data));
  });
}

// The picture to show for a product: an uploaded photo first, else the https link typed on the form.
const imageOf = (p) => (p.photo_at ? `/photos/${p.id}?v=${p.photo_at}` : p.image_url || '');

module.exports = { photoParser, createPhotos, registerPhotos, imageOf, MAX_PHOTO, QUICK_MAX_FILES };
