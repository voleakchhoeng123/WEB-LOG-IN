// SQLite database (built into Node.js 22+, no native install needed).
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

function openDb(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;

    CREATE TABLE IF NOT EXISTS users (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name          TEXT NOT NULL,
      password_hash TEXT,              -- NULL for Google-only accounts
      google_id     TEXT UNIQUE,
      created_at    INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS password_resets (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      token_hash TEXT NOT NULL UNIQUE,  -- only the SHA-256 of the token is stored
      expires_at INTEGER NOT NULL,
      used_at    INTEGER
    );

    -- Categories are for browsing (Games, Streaming, AI tools...). The product TYPE decides how it is sold; this does not.
    CREATE TABLE IF NOT EXISTS categories (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      name       TEXT NOT NULL UNIQUE COLLATE NOCASE,
      name_km    TEXT,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS products (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      name_km     TEXT,                 -- optional Khmer name
      description TEXT NOT NULL DEFAULT '',
      price_cents INTEGER NOT NULL CHECK (price_cents >= 0),  -- USD cents
      image_url   TEXT,                 -- optional https:// image
      stock       INTEGER NOT NULL DEFAULT 0 CHECK (stock >= 0),
      active      INTEGER NOT NULL DEFAULT 1,
      is_digital  INTEGER NOT NULL DEFAULT 0,  -- 1 = nothing to ship (codes, accounts, downloads)
      product_type TEXT,                       -- digital kind: topup, subscription, license, giftcard, link, course, other
      delivery_mode TEXT NOT NULL DEFAULT 'manual',  -- 'items': stock is the list of stock_items below
      category_id INTEGER REFERENCES categories(id),  -- optional
      created_at  INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS orders (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id        INTEGER NOT NULL REFERENCES users(id),
      status         TEXT NOT NULL DEFAULT 'pending',
      payment_method TEXT NOT NULL,
      subtotal_cents INTEGER NOT NULL,
      delivery_cents INTEGER NOT NULL,
      total_cents    INTEGER NOT NULL,
      khr_rate       INTEGER NOT NULL,  -- riel per USD when the order was placed
      ship_name      TEXT NOT NULL,
      ship_phone     TEXT NOT NULL,
      ship_province  TEXT NOT NULL,
      ship_address   TEXT NOT NULL,
      note           TEXT NOT NULL DEFAULT '',
      is_digital     INTEGER NOT NULL DEFAULT 0,
      contact        TEXT NOT NULL DEFAULT '',  -- Telegram / email for digital orders
      account_info   TEXT NOT NULL DEFAULT '',  -- game / player ID for top-ups
      paid_at        INTEGER,                   -- when it first became paid (NULL for older orders)
      delivery_info  TEXT NOT NULL DEFAULT '',  -- the code or link the seller sends
      created_at     INTEGER NOT NULL
    );

    -- Name and price are copied here so old orders never change when a product is edited.
    CREATE TABLE IF NOT EXISTS order_items (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      order_id         INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
      product_id       INTEGER REFERENCES products(id),
      name             TEXT NOT NULL,
      name_km          TEXT,
      unit_price_cents INTEGER NOT NULL,
      qty              INTEGER NOT NULL CHECK (qty > 0)
    );

    CREATE INDEX IF NOT EXISTS orders_user ON orders(user_id, id DESC);

    -- One row per sellable unit of an "items" product: a link, code or login. order_id is NULL while it is
    -- still for sale. It is set when an order takes it, and the customer sees it once the order is paid.
    CREATE TABLE IF NOT EXISTS stock_items (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id  INTEGER NOT NULL REFERENCES products(id),
      value       TEXT NOT NULL,
      order_id    INTEGER REFERENCES orders(id),
      created_at  INTEGER NOT NULL,
      assigned_at INTEGER
    );
    CREATE UNIQUE INDEX IF NOT EXISTS stock_items_unique ON stock_items(product_id, value);
    CREATE INDEX IF NOT EXISTS stock_items_free ON stock_items(product_id, order_id);

    -- Who changed a product's stock by hand on the dashboard, and from what to what.
    CREATE TABLE IF NOT EXISTS stock_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL REFERENCES products(id),
      admin_id   INTEGER NOT NULL REFERENCES users(id),
      old_stock  INTEGER NOT NULL,
      new_stock  INTEGER NOT NULL,
      created_at INTEGER NOT NULL
    );

    CREATE TABLE IF NOT EXISTS sessions (
      sid     TEXT PRIMARY KEY,
      data    TEXT NOT NULL,
      expires INTEGER NOT NULL
    );
  `);
  // Databases created before the shop existed have no admin flag yet.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'is_admin')) {
    db.exec('ALTER TABLE users ADD COLUMN is_admin INTEGER NOT NULL DEFAULT 0');
  }
  for (const [table, col, ddl] of [
    ['products', 'is_digital', 'INTEGER NOT NULL DEFAULT 0'],
    ['orders', 'is_digital', 'INTEGER NOT NULL DEFAULT 0'],
    ['orders', 'contact', "TEXT NOT NULL DEFAULT ''"],
    ['orders', 'delivery_info', "TEXT NOT NULL DEFAULT ''"],
    ['orders', 'account_info', "TEXT NOT NULL DEFAULT ''"],
    ['orders', 'paid_at', 'INTEGER'],
    ['products', 'product_type', 'TEXT'],
    ['products', 'delivery_mode', "TEXT NOT NULL DEFAULT 'manual'"],
    ['products', 'category_id', 'INTEGER REFERENCES categories(id)'],
    ['users', 'staff_role', 'TEXT'],                               // NULL on an admin = Owner (full access, as before)
    ['users', 'permissions', 'TEXT'],                              // comma-separated list for staff who are not Owners
    ['users', 'suspended_at', 'INTEGER'],                         // set = the customer cannot sign in
    ['users', 'phone', 'TEXT'],                                   // national form, like 012345678 (optional)
    ['users', 'contact', 'TEXT'],                                 // Telegram username or other contact (optional)
    ['users', 'province', 'TEXT'],                                // saved delivery details, used to fill checkout
    ['users', 'address', 'TEXT'],
    ['users', 'balance_cents', 'INTEGER NOT NULL DEFAULT 0 CHECK (balance_cents >= 0)'], // account balance, USD cents, never below 0
    ['products', 'cost_cents', 'INTEGER'],                        // what the product costs the shop (NULL = not entered)
    ['order_items', 'cost_cents', 'INTEGER'],                     // copy of the cost when the order was placed
    ['orders', 'fee_cents', 'INTEGER NOT NULL DEFAULT 0'],        // payment fee worked out when the order was placed
    ['orders', 'paid_by', 'INTEGER REFERENCES users(id)'],        // the admin who first marked it paid
    ['stock_items', 'expires_at', 'INTEGER'],                     // last moment the item can be sold (NULL = never expires)
    ['stock_items', 'expired_at', 'INTEGER'],                     // set when it expired or was marked expired: no longer for sale
  ]) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  }
  // Email confirmation. Accounts that existed before this came in count as confirmed, so nobody is locked out.
  if (!db.prepare('PRAGMA table_info(users)').all().some((c) => c.name === 'email_verified_at')) {
    db.exec('ALTER TABLE users ADD COLUMN email_verified_at INTEGER');
    db.exec('UPDATE users SET email_verified_at = COALESCE(created_at, 0)');
  }
  db.exec(`CREATE TABLE IF NOT EXISTS email_checks (
    user_id    INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL,                -- sha256 of the link's token; the token itself is only in the email
    expires_at INTEGER NOT NULL,
    sent_at    INTEGER NOT NULL
  )`);
  if (!db.prepare('PRAGMA table_info(order_items)').all().some((c) => c.name === 'name_km')) {
    db.exec('ALTER TABLE order_items ADD COLUMN name_km TEXT');
  }
  db.exec(`
    -- Only items that can still expire are in this index, so checking for expiry is cheap.
    CREATE INDEX IF NOT EXISTS stock_items_expiry ON stock_items(expires_at)
      WHERE expires_at IS NOT NULL AND expired_at IS NULL AND order_id IS NULL;

    -- Shop settings the admin can change on the Payments page (they override what is in .env).
    CREATE TABLE IF NOT EXISTS settings (
      key        TEXT PRIMARY KEY,
      value      TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    );

    -- Every movement of a customer's balance: top-ups, spending, refunds and admin adjustments.
    -- amount_cents is signed (+ in, - out); balance_after is what the balance was right after.
    CREATE TABLE IF NOT EXISTS wallet_log (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id       INTEGER NOT NULL REFERENCES users(id),
      kind          TEXT NOT NULL,
      amount_cents  INTEGER NOT NULL,
      balance_after INTEGER NOT NULL,
      ref           TEXT NOT NULL DEFAULT '',
      admin_id      INTEGER REFERENCES users(id),
      created_at    INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS wallet_log_user ON wallet_log(user_id, id DESC);

    -- A customer says "I sent you this money"; the shop checks it arrived and approves (or rejects) the request.
    CREATE TABLE IF NOT EXISTS topup_requests (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id      INTEGER NOT NULL REFERENCES users(id),
      amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
      method       TEXT NOT NULL,
      reference    TEXT NOT NULL,
      status       TEXT NOT NULL DEFAULT 'pending',
      note         TEXT NOT NULL DEFAULT '',
      created_at   INTEGER NOT NULL,
      decided_at   INTEGER,
      decided_by   INTEGER REFERENCES users(id)
    );
    CREATE INDEX IF NOT EXISTS topup_status ON topup_requests(status, id);

    -- Updates shown to a customer in their account (order paid, top-up approved ...).
    CREATE TABLE IF NOT EXISTS notices (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL,
      kind        TEXT NOT NULL,
      ref_id      INTEGER NOT NULL,           -- the order or top-up request
      detail      TEXT NOT NULL DEFAULT '{}',
      created_at  INTEGER NOT NULL,
      read_at     INTEGER
    );
    CREATE INDEX IF NOT EXISTS notices_user ON notices(user_id, created_at);

    -- Payment screenshots sent by customers. One per order or top-up request.
    CREATE TABLE IF NOT EXISTS payment_proofs (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id     INTEGER NOT NULL,
      order_id    INTEGER UNIQUE,
      topup_id    INTEGER UNIQUE,
      mime        TEXT NOT NULL,
      data        BLOB NOT NULL,
      created_at  INTEGER NOT NULL
    );

    -- Telegram messages about new orders and top-ups wait here until Telegram has accepted them.
    CREATE TABLE IF NOT EXISTS telegram_queue (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      kind        TEXT NOT NULL,     -- 'order', 'topup' or 'expired'
      ref_id      INTEGER NOT NULL,  -- the order or top-up request
      created_at  INTEGER NOT NULL
    );

    -- Which products have already been announced on Telegram as low or out, so one message is sent per drop, not per sale.
    CREATE TABLE IF NOT EXISTS stock_alerts (
      product_id  INTEGER PRIMARY KEY REFERENCES products(id),
      level       TEXT NOT NULL,
      notified_at INTEGER NOT NULL
    );

    -- Product photos uploaded on the product form. Kept in the database, so backups include them.
    CREATE TABLE IF NOT EXISTS pay_qr (
      method      TEXT PRIMARY KEY,                -- aba / wing / acleda: the shop's own QR from its bank app
      mime        TEXT NOT NULL,
      data        BLOB NOT NULL,
      updated_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS product_photos (
      product_id  INTEGER PRIMARY KEY REFERENCES products(id) ON DELETE CASCADE,
      mime        TEXT NOT NULL,
      data        BLOB NOT NULL,
      updated_at  INTEGER NOT NULL
    );

    -- Discount codes. kind 'percent' (value = whole percent) or 'amount' (value = USD cents). Each customer can use a code once.
    CREATE TABLE IF NOT EXISTS coupons (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      code        TEXT NOT NULL UNIQUE COLLATE NOCASE,
      kind        TEXT NOT NULL,
      value       INTEGER NOT NULL CHECK (value > 0),
      min_cents   INTEGER NOT NULL DEFAULT 0,
      max_uses    INTEGER,                      -- NULL = no limit
      expires_at  INTEGER,                      -- NULL = never
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER NOT NULL
    );

    -- A record of important changes made by admins: who did what, and when.
    -- "action" is a fixed code (see activity.js); "detail" is JSON with the values to show.
    CREATE TABLE IF NOT EXISTS activity_log (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      admin_id   INTEGER REFERENCES users(id),
      action     TEXT NOT NULL,
      detail     TEXT NOT NULL DEFAULT '{}',
      created_at INTEGER NOT NULL
    );

    -- Stars and a short comment from a customer who bought the product. One per customer per product (they can edit it).
    CREATE TABLE IF NOT EXISTS reviews (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      user_id     INTEGER NOT NULL REFERENCES users(id),
      rating      INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      body        TEXT NOT NULL DEFAULT '',
      hidden_at   INTEGER,                      -- hidden by the shop: not shown and not counted
      created_at  INTEGER NOT NULL,
      updated_at  INTEGER NOT NULL,
      UNIQUE (product_id, user_id)
    );
    CREATE INDEX IF NOT EXISTS reviews_product ON reviews(product_id, hidden_at, updated_at);

    -- "Tell me when it's back": customers waiting for a sold-out product. Removed once they are told.
    CREATE TABLE IF NOT EXISTS stock_watch (
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      created_at  INTEGER NOT NULL,
      PRIMARY KEY (user_id, product_id)
    );

    -- Bundle deals: several products bought together for one lower price. The saving is taken off at checkout.
    CREATE TABLE IF NOT EXISTS bundles (
      id          INTEGER PRIMARY KEY AUTOINCREMENT,
      name        TEXT NOT NULL,
      name_km     TEXT,
      price_cents INTEGER NOT NULL CHECK (price_cents > 0),
      active      INTEGER NOT NULL DEFAULT 1,
      created_at  INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS bundle_items (
      bundle_id   INTEGER NOT NULL REFERENCES bundles(id) ON DELETE CASCADE,
      product_id  INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
      qty         INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
      PRIMARY KEY (bundle_id, product_id)
    );

    -- A one-time link from the account page to the shop's Telegram bot, to link the customer's Telegram.
    CREATE TABLE IF NOT EXISTS tg_links (
      token_hash  TEXT PRIMARY KEY,             -- sha256 of the token in the t.me link
      user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at  INTEGER NOT NULL
    );
  `);
  // Columns of tables created in the block above.
  for (const [table, col, ddl] of [
    ['telegram_queue', 'detail', "TEXT NOT NULL DEFAULT '{}'"],     // extra values for the message (how much stock was added)
    ['users', 'lang', 'TEXT'],                                        // the language to email a customer in
    ['orders', 'auto_cancelled_at', 'INTEGER'],
    ['orders', 'khqr', 'TEXT'],                                       // the KHQR text of the current QR code
    ['orders', 'khqr_md5', 'TEXT'],                                   // how Bakong finds the payment
    ['orders', 'khqr_expires', 'INTEGER'],
    ['orders', 'khqr_checked_at', 'INTEGER'],
    ['orders', 'bakong_hash', 'TEXT'],                                // the Bakong transaction that paid it
    ['orders', 'khqr_problem', 'TEXT'],                               // a KHQR payment that did not add up: the shop checks it
    ['topup_requests', 'khqr', 'TEXT'],
    ['topup_requests', 'khqr_md5', 'TEXT'],
    ['topup_requests', 'khqr_expires', 'INTEGER'],
    ['topup_requests', 'khqr_checked_at', 'INTEGER'],
    ['topup_requests', 'bakong_hash', 'TEXT'],
    ['topup_requests', 'khqr_problem', 'TEXT'],                      // set when an unpaid order was cancelled by the clock
    ['topup_requests', 'bonus_bp', 'INTEGER NOT NULL DEFAULT 0'],     // lifetime top-up bonus promised when the request was made (500 = 5%)
    ['topup_requests', 'bonus_cents', 'INTEGER NOT NULL DEFAULT 0'],  // the bonus actually credited when it was approved
    ['topup_requests', 'khqr', 'TEXT'],
    ['topup_requests', 'khqr_md5', 'TEXT'],
    ['topup_requests', 'khqr_expires', 'INTEGER'],
    ['topup_requests', 'khqr_checked_at', 'INTEGER'],
    ['topup_requests', 'bakong_hash', 'TEXT'],
    ['topup_requests', 'khqr_problem', 'TEXT'],
    ['products', 'photo_at', 'INTEGER'],                              // set when a photo was uploaded (it also makes the photo address change)
    ['orders', 'refund_cents', 'INTEGER'],                            // money given back to the customer's balance when it was cancelled
    ['orders', 'khqr_riel', 'INTEGER'],                               // riel asked for by the current QR (empty: it asks for dollars)
    ['topup_requests', 'khqr_riel', 'INTEGER'],
    ['topup_requests', 'for_cart', 'INTEGER NOT NULL DEFAULT 0'],    // asked for from checkout ("Not enough · Top up"): back to checkout once credited
    ['orders', 'coupon_code', 'TEXT'],                                // the discount code used, as typed in the coupon list
    ['orders', 'discount_cents', 'INTEGER NOT NULL DEFAULT 0'],       // taken off the subtotal; total_cents is already after it
    ['users', 'totp_secret', 'TEXT'],                                 // two-step login: the phone app's secret (admins only)
    ['users', 'totp_on_at', 'INTEGER'],                               // when two-step login was turned on (NULL = off)
    ['users', 'totp_last_step', 'INTEGER NOT NULL DEFAULT 0'],        // the last code used, so a code cannot be used twice
    ['users', 'totp_recovery', "TEXT NOT NULL DEFAULT '[]'"],          // SHA-256 of the unused recovery codes (JSON list)
    ['users', 'tg_chat_id', 'TEXT'],                                  // the customer's own Telegram chat, for order updates (NULL = not linked)
    ['users', 'tg_name', 'TEXT'],                                     // their Telegram name, shown on the account page
    ['products', 'sale_price_cents', 'INTEGER'],                      // flash sale price (NULL = no sale)
    ['products', 'sale_ends_at', 'INTEGER'],                          // the sale stops by itself at this time
    ['orders', 'bundle_cents', 'INTEGER NOT NULL DEFAULT 0'],         // bundle deals taken off the subtotal
    ['orders', 'loyalty_cents', 'INTEGER NOT NULL DEFAULT 0'],        // member (loyalty level) discount taken off the subtotal
    ['orders', 'loyalty_level', 'TEXT'],                              // the level the customer had when ordering
    ['users', 'referral_code', 'TEXT'],                               // their own invite code (made the first time it is shown)
    ['users', 'referred_by', 'INTEGER'],                              // who invited them
    ['users', 'referral_paid_at', 'INTEGER'],                         // when the invite reward was given (once, after their first paid order)
    ['products', 'description_km', 'TEXT'],                           // optional Khmer description (Khmer pages show it instead)
  ]) {
    if (!db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === col)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
    }
  }
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS users_referral ON users(referral_code) WHERE referral_code IS NOT NULL');
  return db;
}

module.exports = { openDb };
