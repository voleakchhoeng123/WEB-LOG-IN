// Checks the Bakong token in .env without starting the shop: npm run check-bakong
// It says whether a token is set, when it stops working, and whether Bakong accepts it (by asking about a payment
// that does not exist). The token itself is never printed.
require('dotenv').config({ quiet: true });
const crypto = require('node:crypto');
const { createBakong, tokenExpiry } = require('../src/khqr');

const token = String(process.env.BAKONG_TOKEN || '').trim();
const apiBase = process.env.BAKONG_API || 'https://api-bakong.nbc.gov.kh';
const day = (ms) => new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 16).replace('T', ' ');

(async () => {
  if (!token) {
    console.log('No Bakong token yet: BAKONG_TOKEN in .env is empty.');
    console.log('Get one at https://api-bakong.nbc.gov.kh (register with the email of your Bakong account), put it in .env and run this again.');
    process.exit(1);
  }
  console.log(`Token found (${token.length} characters).`);
  const exp = tokenExpiry(token);
  if (exp) {
    const days = Math.floor((exp - Date.now()) / 86400000);
    console.log(exp < Date.now() ? `It stopped working on ${day(exp)} (Cambodia time). Renew it at api-bakong.nbc.gov.kh.`
      : `It works until ${day(exp)} (Cambodia time), ${days} day${days === 1 ? '' : 's'} from now.`);
  } else {
    console.log('Its end date cannot be read from it (that is fine if Bakong accepts it below).');
  }
  const answer = await createBakong({ token, apiBase }).check(crypto.randomBytes(16).toString('hex'));
  if (answer.auth) { console.log(`Bakong REFUSED the token: ${answer.error}`); process.exit(1); }
  if (answer.error) { console.log(`Could not ask Bakong: ${answer.error}. Try again in a minute.`); process.exit(1); }
  console.log('Bakong accepted the token. Restart the shop, then use Payments → Bakong KHQR → Test payment to try one real payment.');
})();
