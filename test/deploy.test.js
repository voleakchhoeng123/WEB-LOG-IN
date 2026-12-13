// Going-live pieces: health check, database backups, and that the deploy settings match the code.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createApp } = require('../src/app');
const { openDb } = require('../src/db');

const root = path.join(__dirname, '..');
let server, base;
before(async () => {
  const built = createApp({ sessionSecret: 'x'.repeat(40), db: openDb(':memory:'), rateLimit: false });
  await new Promise((r) => { server = built.app.listen(0, '127.0.0.1', r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => server.close());

test('/healthz answers "ok" without creating a session or being cached', async () => {
  const res = await fetch(`${base}/healthz`);
  assert.equal(res.status, 200);
  assert.equal(await res.text(), 'ok');
  assert.equal(res.headers.getSetCookie().length, 0);
  assert.match(res.headers.get('cache-control'), /no-store/);
});

test('backup makes a valid, private copy and keeps only the newest ones', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-test-'));
  const dbFile = path.join(dir, 'live.db');
  const backups = path.join(dir, 'backups');
  try {
    const db = openDb(dbFile);
    db.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('a@b.com', 'A', 'hash', 1)").run();
    db.close();
    const run = () => execFileSync(process.execPath, ['--no-warnings=ExperimentalWarning', path.join(root, 'scripts', 'backup.js')],
      { env: { ...process.env, DB_FILE: dbFile, BACKUP_DIR: backups, BACKUP_KEEP: '2', BACKUP_PASSPHRASE: '', TELEGRAM_BOT_TOKEN: '' }, encoding: 'utf8' }); // never send a test backup to the real Telegram

    assert.match(run(), /Backup saved: .*app-.*\.db \(1 users, 0 orders\)/);
    // changes made after the first backup must appear in the next one
    const live = openDb(dbFile);
    live.prepare("INSERT INTO users (email, name, password_hash, created_at) VALUES ('c@d.com', 'C', 'hash', 2)").run();
    live.close();
    run(); // two in the same second are fine
    assert.match(run(), /removed 1 old backup/);

    const files = fs.readdirSync(backups).filter((f) => f.endsWith('.db')).sort();
    assert.equal(files.length, 2);
    const newest = path.join(backups, files.at(-1));
    assert.equal(fs.statSync(newest).mode & 0o777, 0o600);
    assert.equal(fs.statSync(backups).mode & 0o777, 0o700);
    const copy = openDb(newest);
    assert.equal(copy.prepare('SELECT COUNT(*) AS n FROM users').get().n, 2);
    copy.close();
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('backup refuses to run when there is no database', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'backup-none-'));
  try {
    assert.throws(() => execFileSync(process.execPath, [path.join(root, 'scripts', 'backup.js')],
      { env: { ...process.env, DB_FILE: path.join(dir, 'missing.db'), BACKUP_DIR: dir }, stdio: 'pipe' }), /No database found/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('every setting in env.production.example is actually read by the code', () => {
  const example = fs.readFileSync(path.join(root, 'deploy', 'env.production.example'), 'utf8');
  const keys = [...example.matchAll(/^([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]);
  assert.ok(keys.length >= 15);
  const code = ['server.js', 'scripts/backup.js', 'scripts/seed.js', 'src/app.js', 'src/mailer.js']
    .map((f) => fs.readFileSync(path.join(root, f), 'utf8')).join('\n');
  const unused = keys.filter((k) => !code.includes(k));
  assert.deepEqual(unused, [], `not used anywhere in the code: ${unused.join(', ')}`);
});

test('deploy files agree with each other', () => {
  const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
  const caddy = read('deploy/Caddyfile');
  const env = read('deploy/env.production.example');
  const unit = read('deploy/selling-kh.service');
  const guide = read('DEPLOY.md');
  assert.match(caddy, /^milo-digital\.cv \{/m);
  assert.match(caddy, /reverse_proxy 127\.0\.0\.1:3000/);
  assert.match(env, /^BASE_URL=https:\/\/milo-digital\.cv$/m);
  assert.match(env, /^PORT=3000$/m);
  assert.match(env, /^DB_FILE=\/opt\/selling-kh\/data\/app\.db$/m);
  assert.match(unit, /WorkingDirectory=\/opt\/selling-kh/);
  assert.match(unit, /EnvironmentFile=\/opt\/selling-kh\/.env/);
  assert.match(unit, /ReadWritePaths=\/opt\/selling-kh\/data \/opt\/selling-kh\/backups/);
  assert.match(guide, /selling-kh\.service/);
  // the secrets in the template must be empty so nobody deploys with a placeholder password
  assert.match(env, /^SESSION_SECRET=$/m);
  assert.match(env, /^ADMIN_PASSWORD=$/m);
});

test('every test server listens on 127.0.0.1 only (a wildcard port can silently share a number with another local program)', () => {
  const dir = __dirname;
  const offenders = [];
  for (const f of fs.readdirSync(dir).filter((x) => x.endsWith('.test.js'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/\.listen\(([^)]*)\)/g)) {
      if (!/'127\.0\.0\.1'/.test(m[1])) offenders.push(`${f}: server started with (${m[1]})`);
    }
  }
  assert.deepEqual(offenders, [], 'start test servers on the 127.0.0.1 address only');
});
