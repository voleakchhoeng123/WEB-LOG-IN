// Shop health on Telegram: a message when the shop starts again after being down (and for how long), and when an
// error happens (at most one message every 15 minutes, with a count of the ones in between).
// While running, the shop writes "I am alive" every minute; a clean stop is remembered. So on start it can tell a
// normal restart from a crash or power cut, and roughly how long the shop was unreachable.
// A shop that is completely down cannot send anything itself: for that, use an outside monitor (see DEPLOY.md).
const KH = 7 * 3600 * 1000;
const ERROR_GAP = 15 * 60 * 1000;
const stamp = (ms) => { const d = new Date(ms + KH); const h = d.getUTCHours(); const p = (n) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(h % 12 || 12)}:${p(d.getUTCMinutes())} ${h < 12 ? 'AM' : 'PM'}`; };
const html = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const minutes = (ms) => { const m = Math.max(1, Math.round(ms / 60000)); return m < 120 ? `${m} min` : `${Math.round(m / 60)} hours`; };

function createHealth({ db, notifier, settings, log = () => {} }) {
  const get = (k) => db.prepare('SELECT value FROM settings WHERE key = ?').get(k)?.value;
  const put = (k, v) => db.prepare(`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`).run(k, String(v), Date.now());
  const wanted = () => notifier.configured && settings.notifications().health;
  let timer = null; let lastErrorAt = 0; let quiet = 0;

  const beat = () => { try { put('app.heartbeat', Date.now()); } catch { /* the next beat tries again */ } };

  // Called once when the shop starts. Returns the message it sent (or null), for tests.
  async function started(now = Date.now()) {
    const last = Number(get('app.heartbeat')) || 0;
    const clean = get('app.clean_stop') === '1';
    put('app.clean_stop', '0'); beat(); put('app.started_at', now);
    if (!last || !wanted()) return null;
    const text = clean
      ? `🟢 <b>SELLING KH is running again</b> (restarted).\nIt was stopped at ${stamp(last)}, for about ${minutes(now - last)}.`
      : `🔴➜🟢 <b>SELLING KH was down and is back</b>.\nIt stopped unexpectedly around ${stamp(last)} (a crash, power cut or the computer sleeping) and is running again at ${stamp(now)}: down about ${minutes(now - last)}.`;
    const r = await notifier.send(text, 'health');
    return r.ok ? text : null;
  }
  const start = () => { if (!timer) { timer = setInterval(beat, 60 * 1000); timer.unref(); } };
  // A normal stop (Ctrl+C, systemctl stop/restart): remembered, so the next start is not reported as a crash.
  const stopped = () => { if (timer) clearInterval(timer); timer = null; try { beat(); put('app.clean_stop', '1'); } catch { /* closing anyway */ } };

  // An error while answering a page, or one nobody caught. Only the error itself and the page address are sent,
  // never form data or customer details.
  async function error(err, where = '', now = Date.now()) {
    if (!wanted()) return null;
    if (now - lastErrorAt < ERROR_GAP) { quiet += 1; return null; }
    lastErrorAt = now;
    const more = quiet ? `\n(+${quiet} more errors since the last message)` : ''; quiet = 0;
    const what = `${err?.name || 'Error'}: ${String(err?.message || err).split('\n')[0].slice(0, 200)}`;
    const text = `⚠️ <b>Error on SELLING KH</b>${where ? ` (${html(where)})` : ''}\n<code>${html(what)}</code>\n⏰ ${stamp(now)}${more}\nThe shop keeps running. If this repeats, look at the shop's log.`;
    const r = await notifier.send(text, 'health');
    if (!r.ok) log(`Could not send the error alert: ${r.error}`);
    return r.ok ? text : null;
  }
  return { started, start, stopped, beat, error };
}

module.exports = { createHealth };
