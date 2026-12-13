// Prices are stored as whole US-dollar cents. Riel amounts are only for display.
const usd = (cents) => `$${(cents / 100).toFixed(2)}`;

// Riel are shown rounded to the nearest 100៛, the way shops quote them.
const khr = (cents, rate) => `${(Math.round((cents * rate) / 10000) * 100).toLocaleString('en-US')}៛`;

// "12", "12.5", "$12.50" -> cents. Anything else -> null.
function parseUsd(input) {
  const m = /^\$?\s*(\d{1,6})(?:\.(\d{1,2}))?$/.exec(String(input ?? '').trim());
  return m ? Number(m[1]) * 100 + Number((m[2] || '').padEnd(2, '0')) : null;
}

module.exports = { usd, khr, parseUsd };
